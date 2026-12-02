import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { strToU8, zipSync } from 'fflate'
import { releaseChromeStore } from '../../scripts/chrome-store-release.mjs'

const publisherId = '188f7470-8033-4ef3-a5db-24d3e9de084b'
const itemId = 'abcdefghijklmnopabcdefghijklmnop'
const name = `publishers/${publisherId}/items/${itemId}`
const version = '1.2.10'
const token = 'fixture-only-sensitive-value'
const api = 'https://chromewebstore.googleapis.com'

function artifact(manifestVersion = version) {
  const zip = zipSync({ 'manifest.json': strToU8(JSON.stringify({
    manifest_version: 3, name: 'Fixture', version: manifestVersion,
  })) }, { mtime: new Date('2020-01-01T00:00:00Z') })
  return { zip, sha256: createHash('sha256').update(zip).digest('hex') }
}

function revision(state, crxVersion) {
  return { state, distributionChannels: [{ crxVersion, deployPercentage: 100 }] }
}

function status(extra = {}) {
  return { name, itemId, publishedItemRevisionStatus: revision('PUBLISHED', '1.2.9'), ...extra }
}

function response(payload, code = 200) {
  return Response.json(payload, { status: code })
}

function store({ read = () => status(), upload, publish } = {}) {
  const requests = [], writes = []
  const routes = {
    [api + '/v2/' + name + ':fetchStatus']: 'read',
    [api + '/upload/v2/' + name + ':upload']: 'upload',
    [api + '/v2/' + name + ':publish']: 'publish',
  }
  const fetchImpl = async (url, init) => {
    const request = new Request(url, init)
    const action = routes[request.url] ?? 'unexpected'
    requests.push({ action, request })
    if (request.method !== 'GET') writes.push(action)
    const handler = { read, upload, publish }[action]
    if (!handler) throw new Error('Unexpected request ' + action)
    const result = await handler({ request, writes, requests })
    return result instanceof Response ? result : response(result)
  }
  const run = overrides => releaseChromeStore({ ...artifact(), version, itemId, publisherId,
    accessToken: token, fetchImpl, sleep: async () => {}, pollAttempts: 3, ...overrides })
  return { requests, writes, run }
}

const accepted = () => ({ name, itemId, uploadState: 'SUCCEEDED', crxVersion: version })
const submitted = () => status({ submittedItemRevisionStatus: revision('PENDING_REVIEW', version) })

test('checks the local ZIP, manifest version and SHA-256 before making any request', async () => {
  const badPackages = [
    { sha256: '0'.repeat(64) },
    artifact('1.2.11'),
    { zip: strToU8('not a zip'), sha256: createHash('sha256').update('not a zip').digest('hex') },
    { version: '1.02.10', ...artifact('1.02.10') },
  ]
  for (const badPackage of badPackages) {
    const remote = store()
    await assert.rejects(() => remote.run(badPackage))
    assert.equal(remote.requests.length, 0)
  }
})

test('uploads the original ZIP once, requests normal review and verifies the submitted version', async () => {
  const remote = store({
    read: ({ writes }) => writes.includes('publish') ? submitted() : status(),
    upload: accepted, publish: () => ({ itemId, state: 'PENDING_REVIEW' }),
  })
  assert.equal((await remote.run()).state, 'submitted')
  assert.deepEqual(remote.writes, ['upload', 'publish'])
  assert.equal(remote.requests.at(-1).action, 'read')
  for (const { request, action } of remote.requests) {
    assert.equal(request.method, action === 'read' ? 'GET' : 'POST')
    assert.ok(['error', 'manual'].includes(request.redirect))
    assert.equal(request.headers.get('authorization'), 'Bearer ' + token)
    assert.ok(!request.url.includes(token))
    if (action === 'upload') assert.deepEqual(new Uint8Array(await request.arrayBuffer()), artifact().zip)
    if (action === 'publish') {
      const body = await request.json()
      assert.equal(body.publishType, 'DEFAULT_PUBLISH')
      assert.notEqual(body.skipReview, true)
    }
  }
})

for (const [state, expected, where] of [
  ['PUBLISHED', 'published', 'publishedItemRevisionStatus'],
  ['PUBLISHED_TO_TESTERS', 'testers', 'publishedItemRevisionStatus'],
  ['PENDING_REVIEW', 'submitted', 'submittedItemRevisionStatus'],
  ['STAGED', 'staged', 'submittedItemRevisionStatus'],
]) {
  test('rerunning a matching ' + state + ' revision does not write', async () => {
    const remote = store({ read: () => status({ [where]: revision(state, version) }) })
    assert.equal((await remote.run()).state, expected)
    assert.deepEqual(remote.writes, [])
  })
}

test('a numerically newer live revision supersedes a stale release', async () => {
  const remote = store({ read: () => status({ publishedItemRevisionStatus: revision('PUBLISHED', '1.10.1') }) })
  assert.equal((await remote.run()).state, 'stale')
  assert.deepEqual(remote.writes, [])
})

test('a matching accepted submission waiting for published status never gets uploaded again', async () => {
  const remote = store({ read: () => status({ submittedItemRevisionStatus: revision('PUBLISHED', version) }) })
  assert.equal((await remote.run()).state, 'submitted')
  assert.deepEqual(remote.writes, [])
})

test('matching numeric versions with trailing zeroes do not upload again', async () => {
  const remote = store({ read: () => status({ publishedItemRevisionStatus: revision('PUBLISHED', version + '.0') }) })
  assert.equal((await remote.run()).state, 'published')
  assert.deepEqual(remote.writes, [])
})

for (const state of ['PENDING_REVIEW', 'STAGED']) {
  test('waits for the first ' + state + ' revision without uploading an update', async () => {
    const remote = store({ read: () => status({
      publishedItemRevisionStatus: undefined,
      submittedItemRevisionStatus: revision(state, '1.2.9'),
    }) })
    assert.deepEqual(await remote.run(), { state: 'awaiting-first-publication', version })
    assert.deepEqual(remote.requests.map(({ action, request }) => [action, request.method]), [['read', 'GET']])
  })
}

for (const [reason, extra] of [
  ['first listing', { publishedItemRevisionStatus: undefined }],
  ['rejected first listing', { publishedItemRevisionStatus: undefined, submittedItemRevisionStatus: revision('REJECTED', '1.2.9') }],
  ['cancelled first listing', { publishedItemRevisionStatus: undefined, submittedItemRevisionStatus: revision('CANCELLED', '1.2.9') }],
  ['takedown', { takenDown: true }],
  ['policy warning', { warned: true }],
  ['conflicting pending review', { submittedItemRevisionStatus: revision('PENDING_REVIEW', '1.3.0') }],
  ['conflicting staged revision', { submittedItemRevisionStatus: revision('STAGED', '1.2.8') }],
  ['rejected version', { submittedItemRevisionStatus: revision('REJECTED', version) }],
  ['cancelled version', { submittedItemRevisionStatus: revision('CANCELLED', version) }],
  ['wrong item', { itemId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }],
  ['wrong publisher', { name: 'publishers/someone-else/items/' + itemId }],
]) {
  test('refuses ' + reason + ' before writing', async () => {
    const remote = store({ read: () => status(extra) })
    await assert.rejects(() => remote.run())
    assert.deepEqual(remote.writes, [])
  })
}

for (const before of [undefined, 'FAILED', 'NOT_FOUND', 'SUCCEEDED']) {
  test('acknowledged asynchronous upload after ' + (before ?? 'unset') + ' baseline can publish an observed new success', async () => {
    let polls = 0
    const remote = store({
      read: ({ writes }) => {
        if (writes.includes('publish')) return submitted()
        if (!writes.includes('upload')) return status({ lastAsyncUploadState: before })
        polls++
        const newState = before === 'SUCCEEDED' && polls === 1 ? 'IN_PROGRESS' : 'SUCCEEDED'
        return status({ lastAsyncUploadState: newState })
      },
      upload: () => ({ name, uploadState: 'IN_PROGRESS' }),
      publish: () => ({ name, state: 'PENDING_REVIEW' }),
    })
    assert.equal((await remote.run()).state, 'submitted')
    assert.ok(polls >= (before === 'SUCCEEDED' ? 3 : 2), 'checks again after observing completion')
    assert.deepEqual(remote.writes, ['upload', 'publish'])
  })
}

test('a prior asynchronous success is never evidence for the current upload', async () => {
  const remote = store({
    read: () => status({ lastAsyncUploadState: 'SUCCEEDED' }),
    upload: () => ({ name, uploadState: 'IN_PROGRESS' }),
  })
  await assert.rejects(() => remote.run(), /Developer Dashboard.*Package.*1\.2\.10/)
  assert.deepEqual(remote.writes, ['upload'])
})

for (const [expected, where, state] of [
  ['submitted', 'submittedItemRevisionStatus', 'PENDING_REVIEW'],
  ['published', 'publishedItemRevisionStatus', 'PUBLISHED'],
]) {
  test('asynchronous upload can reconcile a version-specific ' + expected + ' revision without publishing', async () => {
    let polls = 0
    const remote = store({
      read: ({ writes }) => writes.length && ++polls > 1
        ? status({ [where]: revision(state, version) }) : status({ lastAsyncUploadState: 'SUCCEEDED' }),
      upload: () => ({ name, uploadState: 'IN_PROGRESS' }),
    })
    assert.equal((await remote.run()).state, expected)
    assert.deepEqual(remote.writes, ['upload'])
  })
}

test('a different review that appeared during the acknowledged upload stops publication', async () => {
  const remote = store({
    read: ({ writes }) => writes.length
      ? status({ lastAsyncUploadState: 'SUCCEEDED', submittedItemRevisionStatus: revision('STAGED', '2.0.0') })
      : status(),
    upload: () => ({ name, uploadState: 'IN_PROGRESS' }),
  })
  await assert.rejects(() => remote.run())
  assert.deepEqual(remote.writes, ['upload'])
})

test('a changed live version below the requested version still identifies a competing release', async () => {
  const remote = store({
    read: ({ writes }) => {
      if (!writes.length) return status({ publishedItemRevisionStatus: revision('PUBLISHED', '1.2.8') })
      return status({ publishedItemRevisionStatus: revision('PUBLISHED', '1.2.9'), lastAsyncUploadState: 'SUCCEEDED' })
    },
    upload: () => ({ name, uploadState: 'IN_PROGRESS' }),
  })
  await assert.rejects(() => remote.run())
  assert.deepEqual(remote.writes, ['upload'])
})

for (const [reason, extra] of [
  ['policy warning', { lastAsyncUploadState: 'SUCCEEDED', warned: true }],
  ['new upload in progress', { lastAsyncUploadState: 'IN_PROGRESS' }],
  ['upload failure', { lastAsyncUploadState: 'FAILED' }],
  ['missing upload', { lastAsyncUploadState: 'NOT_FOUND' }],
  ['absent upload state', {}],
]) {
  test('fresh ' + reason + ' after asynchronous completion prevents publication', async () => {
    let polls = 0
    const remote = store({
      read: ({ writes }) => {
        if (!writes.length) return status()
        if (++polls === 1) return status({ lastAsyncUploadState: 'SUCCEEDED' })
        return status(extra)
      },
      upload: () => ({ name, uploadState: 'IN_PROGRESS' }),
    })
    await assert.rejects(() => remote.run())
    assert.ok(polls >= 2, 'checked the store again after the transition')
    assert.deepEqual(remote.writes, ['upload'])
  })
}

test('checks for a competing submission between a successful synchronous upload and publish', async () => {
  const remote = store({
    read: ({ writes }) => writes.includes('upload')
      ? status({ submittedItemRevisionStatus: revision('PENDING_REVIEW', '1.2.11') })
      : status(),
    upload: accepted,
  })
  await assert.rejects(() => remote.run())
  assert.deepEqual(remote.writes, ['upload'])
})

test('publish is reported live only after status confirms the expected revision', async () => {
  const remote = store({
    read: ({ writes }) => writes.includes('publish')
      ? status({ publishedItemRevisionStatus: revision('PUBLISHED', version) })
      : status(),
    upload: accepted, publish: () => ({ name, state: 'PENDING_REVIEW' }),
  })
  assert.equal((await remote.run()).state, 'published')
  assert.deepEqual(remote.writes, ['upload', 'publish'])
})

for (const uploadState of ['FAILED', 'NOT_FOUND', 'IN_PROGRESS']) {
  test('asynchronous upload ' + uploadState + ' does not publish an unconfirmed draft', async () => {
    let polls = 0
    const remote = store({
      read: ({ writes }) => {
        if (!writes.length) return status()
        polls++
        return status({ lastAsyncUploadState: uploadState })
      },
      upload: () => ({ itemId, uploadState: 'IN_PROGRESS' }),
    })
    await assert.rejects(() => remote.run())
    assert.ok(polls > 0 && polls <= 3)
    assert.deepEqual(remote.writes, ['upload'])
  })
}

for (const [nameOfCase, acknowledgment] of [
  ['wrong package version', { ...accepted(), crxVersion: '1.2.8' }],
  ['unidentified response', { crxVersion: version, uploadState: 'SUCCEEDED' }],
  ['missing synchronous version', { name, uploadState: 'SUCCEEDED' }],
  ['conflicting identity', { ...accepted(), itemId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }],
  ['failure', { name, uploadState: 'FAILED' }],
]) {
  test('refuses to publish after an upload with ' + nameOfCase, async () => {
    const remote = store({ upload: () => acknowledgment })
    await assert.rejects(() => remote.run())
    assert.deepEqual(remote.writes, ['upload'])
  })
}

test('a lost upload reply cannot adopt another draft from async status alone', async () => {
  const remote = store({
    read: () => status({ lastAsyncUploadState: 'SUCCEEDED' }),
    upload: () => { throw new Error('disconnected: ' + token) },
  })
  await assert.rejects(() => remote.run(), err => !String(err).includes(token))
  assert.deepEqual(remote.writes, ['upload'])
})

test('a dropped publish reply can be reconciled through a matching submitted revision', async () => {
  const remote = store({
    read: ({ writes }) => writes.includes('publish') ? submitted() : status(),
    upload: accepted, publish: () => { throw new Error('response lost') },
  })
  assert.equal((await remote.run()).state, 'submitted')
  assert.deepEqual(remote.writes, ['upload', 'publish'])
})

test('a publish response alone cannot establish publication; uncertain writes are never repeated', async () => {
  const remote = store({ upload: accepted, publish: () => ({ itemId, state: 'PUBLISHED' }) })
  await assert.rejects(() => remote.run())
  assert.deepEqual(remote.writes, ['upload', 'publish'])
})

test('an upload redirect is never followed or treated as an accepted upload', async () => {
  const remote = store({ upload: () => new Response(null, { status: 307, headers: { Location: 'https://outside.invalid/' } }) })
  await assert.rejects(() => remote.run())
  assert.deepEqual(remote.writes, ['upload'])
  assert.ok(remote.requests.every(({ request }) => ['manual', 'error'].includes(request.redirect)))
})

test('retries a rate-limited read after Retry-After without repeating a mutation', async () => {
  const waits = []
  let reads = 0
  const remote = store({
    read: () => ++reads === 1
      ? new Response(null, { status: 429, headers: { 'Retry-After': '2' } })
      : status({ publishedItemRevisionStatus: revision('PUBLISHED', version) }),
  })
  assert.equal((await remote.run({ sleep: async ms => { waits.push(ms) } })).state, 'published')
  assert.equal(reads, 2)
  assert.ok(waits[0] >= 2000)
  assert.deepEqual(remote.writes, [])
})

test('a forbidden upload is never replayed and private response details are not echoed', async () => {
  const remote = store({ upload: () => response({ error: { message: token } }, 403) })
  await assert.rejects(() => remote.run(), err => String(err).includes('403') && !String(err).includes(token))
  assert.deepEqual(remote.requests.map(({ action }) => action), ['read', 'upload'])
})
