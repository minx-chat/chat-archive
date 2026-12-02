import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { unzipSync } from 'fflate'

const store = 'https://chromewebstore.googleapis.com'
const liveStates = new Set(['PUBLISHED', 'PUBLISHED_TO_TESTERS'])

function versionParts(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){0,3}$/.test(value)) {
    throw new Error('Invalid Chrome manifest version.')
  }
  const parts = value.split('.').map(Number)
  if (!parts.some(Boolean) || parts.some(part => part > 65535)) throw new Error('Invalid Chrome manifest version.')
  while (parts.length < 4) parts.push(0)
  return parts
}

function compareVersions(left, right) {
  const a = versionParts(left), b = versionParts(right)
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]
  return 0
}

function verifiedPackage(zip, version, sha256) {
  versionParts(version)
  if (!(zip instanceof Uint8Array) || !zip.length || zip.length > 2_000_000_000) throw new Error('Invalid Chrome Web Store package size.')
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(sha256)) throw new Error('Expected a SHA-256 digest.')
  const bytes = Buffer.from(zip)
  if (createHash('sha256').update(bytes).digest('hex') !== sha256.toLowerCase()) throw new Error('Package SHA-256 does not match the release.')
  let manifest
  try {
    let count = 0
    const files = unzipSync(bytes, { filter(entry) {
      if (entry.name !== 'manifest.json') return false
      if (++count > 1 || entry.originalSize > 1024 * 1024) throw new Error()
      return true
    } })
    if (count !== 1) throw new Error()
    manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files['manifest.json']))
  } catch {
    throw new Error('The ZIP must contain one readable root manifest.json.')
  }
  if (manifest?.version !== version) throw new Error('The packaged manifest version does not match the release.')
  return bytes
}

function verifyItem(value, name, id) {
  if (!value || typeof value !== 'object' || (!value.name && !value.itemId) ||
      (value.name !== undefined && value.name !== name) || (value.itemId !== undefined && value.itemId !== id)) {
    throw new Error('Chrome Web Store returned an unrecognized item identity.')
  }
}

function channelVersions(revision) {
  if (!Array.isArray(revision.distributionChannels) || !revision.distributionChannels.length) {
    throw new Error('Chrome Web Store did not identify the revision version.')
  }
  return revision.distributionChannels.map(channel => {
    versionParts(channel?.crxVersion)
    return channel.crxVersion
  })
}

function revisionSnapshot(status) {
  return JSON.stringify([status.publishedItemRevisionStatus, status.submittedItemRevisionStatus]
    .map(revision => revision ? [revision.state, channelVersions(revision).sort()] : null))
}

// A submitted revision and the installed revision can coexist during review.
// The status endpoint never identifies an unpublished draft package.
function releaseState(status, version, { waitForFirstPublication = false } = {}) {
  if (status.takenDown || status.warned) throw new Error('Resolve the item policy notice in the Chrome Web Store Dashboard.')
  const published = status.publishedItemRevisionStatus
  const submitted = status.submittedItemRevisionStatus
  if (waitForFirstPublication && !published && ['PENDING_REVIEW', 'STAGED'].includes(submitted?.state)) {
    return 'awaiting-first-publication'
  }
  if (!published || !liveStates.has(published.state)) throw new Error('This update workflow requires an already published Chrome Web Store item.')
  const installed = channelVersions(published)
  const pending = submitted ? channelVersions(submitted) : []
  const pendingMatch = pending.some(value => compareVersions(value, version) === 0)
  if (pendingMatch && ['REJECTED', 'CANCELLED'].includes(submitted.state)) {
    throw new Error('The requested version was rejected or cancelled. Inspect the Developer Dashboard.')
  }
  const newer = installed.some(value => compareVersions(value, version) > 0)
  if (newer) return 'stale'
  if (installed.some(value => compareVersions(value, version) === 0)) return published.state === 'PUBLISHED_TO_TESTERS' ? 'testers' : 'published'
  if (submitted) {
    if (['PENDING_REVIEW', 'STAGED'].includes(submitted.state)) {
      if (!pendingMatch) throw new Error('A different submission is pending or staged. Leave that submission intact.')
      return submitted.state === 'STAGED' ? 'staged' : 'submitted'
    }
    // The two status fields can be observed between updates. Only the published
    // field confirms availability, but a matching accepted submission needs no write.
    if (pendingMatch && liveStates.has(submitted.state)) return 'submitted'
    if (!['CANCELLED', 'REJECTED'].includes(submitted.state) && !liveStates.has(submitted.state)) throw new Error('Unexpected Chrome Web Store submission state.')
    if (pending.some(value => compareVersions(value, version) > 0)) return 'stale'
  }
  return null
}

class HttpFailure extends Error {
  constructor(method, status, waitMs = 0) {
    super(status ? `Chrome Web Store ${method} returned HTTP ${status}.` : `Chrome Web Store ${method} returned no usable response.`)
    this.status = status
    this.waitMs = waitMs
  }
}

function retryDelay(response) {
  const value = response.headers.get('Retry-After')
  if (!value) return 0
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isFinite(ms) ? Math.max(0, ms) : 0
}

/** The caller must serialize all writes for this publisher/item, including Dashboard updates. */
export async function releaseChromeStore({
  zip, version, sha256, publisherId, itemId, accessToken, fetchImpl = fetch, sleep = delay, pollAttempts = 24,
}) {
  const bytes = verifiedPackage(zip, version, sha256)
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(publisherId ?? '') || !/^[a-p]{32}$/.test(itemId ?? '')) throw new Error('Set valid Chrome Web Store publisher and item IDs.')
  if (typeof accessToken !== 'string' || !accessToken || /\s|[\x00-\x1f\x7f]/.test(accessToken)) throw new Error('A scoped Chrome Web Store access token is required.')
  if (!Number.isInteger(pollAttempts) || pollAttempts < 1 || pollAttempts > 120) throw new Error('Invalid status polling limit.')
  const name = `publishers/${publisherId}/items/${itemId}`
  const url = `${store}/v2/${name}`
  async function call(method, endpoint, body, contentType) {
    const headers = { Authorization: 'Bearer ' + accessToken }
    if (contentType) headers['Content-Type'] = contentType
    let response
    try { response = await fetchImpl(endpoint, { method, body, headers, redirect: 'error', signal: AbortSignal.timeout(30_000) }) }
    catch { throw new HttpFailure(method, 0) }
    if (!response.ok) throw new HttpFailure(method, response.status, retryDelay(response))
    try { return await response.json() } catch { throw new HttpFailure(method, 0) }
  }
  async function readStatus() {
    for (let attempt = 0; ; attempt++) {
      try {
        const status = await call('GET', url + ':fetchStatus')
        verifyItem(status, name, itemId)
        return status
      } catch (error) {
        if (!(error instanceof HttpFailure) || attempt === 2 ||
            (error.status && error.status !== 429 && error.status < 500) || error.waitMs > 60_000) throw error
        await sleep(Math.max(error.waitMs, 1_000 * 2 ** attempt))
      }
    }
  }
  function stateAfterWrite(status) {
    const state = releaseState(status, version)
    if (state && state !== 'stale') return state
    if (revisionSnapshot(status) !== revisionSnapshot(initial)) {
      throw new Error('A different store revision changed during the upload. Inspect the Developer Dashboard before resuming.')
    }
    return null
  }
  async function observe(asyncUpload = false) {
    let sawProgress = false
    for (let i = 0; i < pollAttempts; i++) {
      if (i) await sleep(Math.min(10_000, 1000 * 2 ** i))
      const status = await readStatus()
      const state = stateAfterWrite(status)
      if (state) return state
      if (!asyncUpload) continue
      const uploadState = status.lastAsyncUploadState
      if (uploadState === 'FAILED' || uploadState === 'NOT_FOUND') {
        throw new Error(`Asynchronous upload status is ${uploadState}. Inspect the Package tab in the Developer Dashboard.`)
      }
      // Only this run's acknowledged POST and exclusive writer lock let us
      // correlate an item-level transition. An unchanged old success is ambiguous.
      if (uploadState === 'SUCCEEDED' && (initial.lastAsyncUploadState !== 'SUCCEEDED' || sawProgress)) return null
      sawProgress = uploadState === 'IN_PROGRESS'
    }
    if (asyncUpload) throw new Error(`Open the Developer Dashboard’s Package tab, verify that the draft is version ${version}, and submit it there if correct. A fresh successful upload could not be confirmed.`)
    throw new Error('The release outcome is unconfirmed. Inspect the item in the Developer Dashboard before resuming.')
  }
  // A timed-out mutation might already have happened. Only positive evidence
  // about this submitted/published version can settle it; never replay the POST.
  async function mutate(endpoint, body, type) {
    try {
      const value = await call('POST', endpoint, body, type)
      verifyItem(value, name, itemId)
      return { value }
    } catch (error) {
      if (!(error instanceof HttpFailure) || (error.status && error.status < 500 && error.status !== 409)) throw error
      return { reconciled: await observe() }
    }
  }

  const initial = await readStatus()
  const existing = releaseState(initial, version, { waitForFirstPublication: true })
  if (existing) return { state: existing, version }
  if (initial.lastAsyncUploadState === 'IN_PROGRESS') throw new Error('Another asynchronous package upload is in progress.')
  if (![undefined, 'SUCCEEDED', 'FAILED', 'NOT_FOUND', 'UPLOAD_STATE_UNSPECIFIED'].includes(initial.lastAsyncUploadState)) {
    throw new Error('Unexpected previous Chrome Web Store upload status.')
  }
  const uploaded = await mutate(`${store}/upload/v2/${name}:upload`, bytes, 'application/zip')
  if (uploaded.reconciled) return { state: uploaded.reconciled, version }
  const ack = uploaded.value
  if (ack.crxVersion !== undefined && ack.crxVersion !== version) throw new Error('The store acknowledged a different uploaded package version.')
  const asyncUpload = ack.uploadState === 'IN_PROGRESS'
  if (asyncUpload) {
    const finished = await observe(true)
    if (finished) return { state: finished, version }
  } else if (ack.uploadState !== 'SUCCEEDED' || ack.crxVersion !== version) {
    throw new Error('The store did not confirm a successful upload of the expected version.')
  }
  const fresh = await readStatus()
  const concurrent = stateAfterWrite(fresh)
  if (concurrent) return { state: concurrent, version }
  if (asyncUpload && fresh.lastAsyncUploadState !== 'SUCCEEDED') {
    throw new Error('The confirmed asynchronous upload state changed before publication. Inspect the Developer Dashboard.')
  }
  if (fresh.lastAsyncUploadState === 'IN_PROGRESS') throw new Error('A competing package upload is in progress.')

  const submitted = await mutate(url + ':publish', JSON.stringify({ publishType: 'DEFAULT_PUBLISH' }), 'application/json')
  if (submitted.reconciled) return { state: submitted.reconciled, version }
  if (!['PENDING_REVIEW', 'STAGED', ...liveStates].includes(submitted.value.state)) throw new Error('Chrome Web Store did not accept the publication request.')
  return { state: await observe(), version }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [path, version, sha256] = process.argv.slice(2)
    if (process.argv.length !== 5) throw new Error('Usage: node scripts/chrome-store-release.mjs <zip> <version> <sha256>')
    let zip
    try { zip = await readFile(path) } catch { throw new Error('Could not read the extension ZIP.') }
    const result = await releaseChromeStore({
      zip, version, sha256, publisherId: process.env.CWS_PUBLISHER_ID, itemId: process.env.CWS_ITEM_ID, accessToken: process.env.CWS_ACCESS_TOKEN,
    })
    const descriptions = {
      published: 'published',
      submitted: 'submitted for review',
      staged: 'approved and staged',
      testers: 'published to trusted testers',
      stale: 'superseded by a newer store version',
      'awaiting-first-publication': 'Store access verified. Updates wait for the first release to go live',
    }
    console.log(`Chrome Web Store version ${result.version}: ${descriptions[result.state]}.`)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
