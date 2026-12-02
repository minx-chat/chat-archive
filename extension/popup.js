import { captureCandyChat } from './capture.js'
import { loadEarlierCandyMessages, stopEarlierCandyMessages } from './history.js'
import { makeCandyArchive } from './package.ts'
import { openArchive } from '../src/archive/portable'
import { minxExtensionId, minxImportLive, minxImportOffer } from '../src/minx-import'
import { createMinxHandoff } from './handoff.js'
import { missingPhotoPermissions, protectedPhotoOrigin, readCandyPhoto, readRenderedCandyPhoto, renderedPhotoUrl } from './photo.js'

const pageOrigin = 'https://candy.ai'
const networkLimit = 64 * 1024 * 1024
const loadingChatErrors = new Set(['chat-not-rendered', 'no-messages'])
const retryableChatErrors = new Set([...loadingChatErrors, 'chat-obstructed', 'unsupported-messages'])
const ui = Object.fromEntries(Array.from(document.querySelectorAll('[id]'), node => [node.id, node]))
const params = new URLSearchParams(location.hash.slice(1))
let tabId, docId, pin, capture, resultUrl, preparedArchive, controller, historyReport, historyRun
let openingArchive = false
let retryOrigins = []
let minxHandoff

// This function runs in the isolated world on the original Candy.ai document.
// Only a random operation key and the browser-assigned document/tab IDs reach the local workspace URL.
function conversationPin(key, action) {
  if (location.origin !== 'https://candy.ai') return false
  const list = document.querySelector('#messages-list') || document.querySelector('#messages')
  const pins = globalThis.__minxChatArchivePins ??= new Map()
  if (action === 'release') { pins.delete(key); return true }
  if (!list) return false
  const owner = list.closest('[data-conversation-id]') || list.querySelector('[data-conversation-id]')
  const conversation = owner?.getAttribute('data-conversation-id') ?? ''
  if (action === 'pin') {
    for (const [token, value] of pins) if (Date.now() - value.time > 3600000) pins.delete(token)
    if (pins.size >= 32) return false
    pins.set(key, { list: new WeakRef(list), href: location.href, conversation, time: Date.now() })
    setTimeout(() => pins.delete(key), 3600000)
  }
  const previous = pins.get(key)
  return previous?.list.deref() === list && previous.href === location.href && previous.conversation === conversation
}

function isCandyPage(url) {
  try {
    const value = new URL(url)
    return value.origin === pageOrigin && !value.username && !value.password
  } catch { return false }
}

function say(value) { ui.status.textContent = value }
function warn(value) { ui.notice.textContent = value }
function showPhotoRetry(origins) {
  retryOrigins = origins
  const hosts = origins.map(origin => new URL(origin).hostname).join(' and ')
  ui['cdn-help'].textContent = hosts ? 'Allow access to photos on ' + hosts + '.' : ''
  ui.cdn.hidden = ui['cdn-help'].hidden = !hosts
}
function fail(message, retry = false) {
  say('')
  warn(message)
  ui.coverage.textContent = ''
  ui.retry.hidden = !retry
  ui.cancel.hidden = true
}
function clearUrl() {
  if (resultUrl) URL.revokeObjectURL(resultUrl)
  resultUrl = undefined
  preparedArchive = undefined
}

async function openPreparedArchive(startTransfer = false) {
  if (!preparedArchive || controller || openingArchive) return
  openingArchive = true
  ui['open-archive'].disabled = true
  ui['minx-import'].disabled = true
  say('Opening your archive…')
  try {
    const archive = new File([preparedArchive], ui.download.download, { type: 'application/zip' })
    const [{ mountArchiveViewer }, initialSession] = await Promise.all([
      import('../src/embed'),
      openArchive(archive),
    ])
    if (minxImportLive && chrome.runtime?.id === minxExtensionId && chrome.runtime.onMessageExternal) {
      minxHandoff ??= createMinxHandoff()
    }
    mountArchiveViewer(ui.viewer, { initialSession, startTransfer, openTransferInMinx: minxHandoff?.open })
    document.documentElement.classList.add('ca-standalone')
    document.body.classList.replace('workspace', 'viewer')
    document.title = 'Chat Archive · Candy Chat Saver'
    ui.preparation.hidden = true
    ui.viewer.hidden = false
    ui.viewer.focus()
    clearUrl()
    capture = undefined
  } catch {
    say('Chat Archive could not open this copy. You can still download the ZIP.')
    ui['open-archive'].disabled = false
    ui['minx-import'].disabled = false
  } finally {
    openingArchive = false
  }
}

async function inject(func, args = []) {
  const [frame] = await chrome.scripting.executeScript({
    target: docId ? { tabId, documentIds: [docId] } : { tabId, frameIds: [0] },
    world: 'ISOLATED', func, args,
  })
  if (!frame || frame.frameId !== 0 || (docId && frame.documentId !== docId)) throw new Error('source-changed')
  return frame
}
async function assertSource() {
  const tab = await chrome.tabs.get(tabId)
  if (!isCandyPage(tab.url) || !(await inject(conversationPin, [pin, 'check'])).result) throw new Error('source-changed')
}
function sourceError() {
  return 'The original Candy.ai conversation is no longer available. Open that conversation and choose Prepare archive again.'
}

async function setup() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  if (!tab?.id || !isCandyPage(tab.url)) {
    warn('Open a conversation on candy.ai, then click the extension in that tab.')
    return
  }
  tabId = tab.id
  ui.prepare.disabled = false
  ui.prepare.addEventListener('click', async () => {
    ui.prepare.disabled = true
    warn('')
    try {
      pin = crypto.randomUUID()
      const frame = await inject(conversationPin, [pin, 'pin'])
      if (!frame.result || !frame.documentId) throw new Error('missing-conversation')
      const workspace = new URL(chrome.runtime.getURL('popup.html'))
      workspace.hash = new URLSearchParams({
        tab: String(tabId), doc: frame.documentId, pin, older: ui.older.checked ? '1' : '0',
      }).toString()
      await chrome.tabs.create({ url: workspace.href, active: true })
      window.close()
    } catch {
      warn('Open a Candy.ai conversation with messages on screen, then try again.')
      ui.prepare.disabled = false
    }
  })
}

function captureIsUsable(data) {
  return data && typeof data.title === 'string' && Array.isArray(data.turns) && data.turns.length > 0
}
async function readPinnedChat(signal) {
  await assertSource()
  signal.throwIfAborted()
  const result = (await inject(captureCandyChat)).result
  await assertSource()
  signal.throwIfAborted()
  return result
}
async function getCapture(signal) {
  let result = await readPinnedChat(signal)
  // Candy.ai may still be rendering rows into the same conversation.
  // Wait once for that specific chat. Prompts and unsupported layouts need user action.
  if (loadingChatErrors.has(result?.errorCode)) {
    say('Waiting for Candy.ai to load the messages…')
    await new Promise(resolve => setTimeout(resolve, 1_500))
    signal.throwIfAborted()
    say('Reading the loaded conversation…')
    result = await readPinnedChat(signal)
  }
  if (result?.errorCode === 'capture-limit') throw new Error('capture-limit')
  if (!captureIsUsable(result)) {
    throw new Error(retryableChatErrors.has(result?.errorCode) ? result.errorCode : 'no-messages')
  }
  if (result.turns.length > 5000 || result.turns.reduce((n, turn) => n + turn.photos.length, 0) > 1000) {
    throw new Error('capture-limit')
  }
  return result
}

function historyStatus(report) {
  if (!report || !Number.isSafeInteger(report.addedCount) || !Number.isSafeInteger(report.loadedCount)) throw new Error('source-changed')
  const count = report.addedCount.toLocaleString()
  switch (report.reason) {
    case 'settled':
      return 'Reached the oldest messages Candy.ai loaded. Added ' + count + ' earlier messages.'
    case 'limit':
      return 'The loading limit was reached after ' + count + ' additional messages. Earlier messages may remain on Candy.ai.'
    case 'interrupted': throw new Error('history-interrupted')
    case 'busy': throw new Error('history-busy')
    case 'changed': throw new Error('source-changed')
    case 'virtualized':
      return 'Candy.ai replaced some messages while scrolling. You can save the messages currently on screen or open the chat and choose another portion.'
    case 'unsupported':
      return 'This archive uses the messages Candy.ai already loaded.'
    default: throw new Error('source-changed')
  }
}

function decodeSnapshot(value) {
  if (!value || value.mime !== 'image/png' || typeof value.base64 !== 'string' ||
      value.base64.length > 4 * Math.ceil((16 * 1024 * 1024) / 3)) return null
  const raw = atob(value.base64)
  if (!raw.length || raw.length > 16 * 1024 * 1024) return null
  const bytes = Uint8Array.from(raw, char => char.charCodeAt(0))
  return new Blob([bytes], { type: value.mime })
}

async function build(data, signal) {
  let spent = 0, requested = 0, snapshots = 0, budgetReached = false
  const unresolvedOrigins = new Set()
  const candidates = new Set(data.turns.flatMap(turn => turn.photos.map(photo => photo.url).filter(Boolean)))
  const packed = await makeCandyArchive(data, async url => {
    signal.throwIfAborted()
    say('Preparing photo ' + (++requested).toLocaleString() + ' of ' + candidates.size.toLocaleString() + '…')
    if (!renderedPhotoUrl(url, pageOrigin)) return null
    await assertSource()
    if ((await inject(captureCandyChat, [url])).result !== true) return null
    signal.throwIfAborted()
    let file = null
    // A fully exposed raster in the pinned message list can sometimes be read without another request.
    try { file = decodeSnapshot((await inject(readRenderedCandyPhoto, [url])).result) } catch { file = null }
    signal.throwIfAborted()
    if (file) { snapshots++; return file }
    if (!budgetReached) {
      const protectedOrigin = protectedPhotoOrigin(url)
      const allowProtectedRead = protectedOrigin
        ? await chrome.permissions.contains({ origins: [protectedOrigin + '/*'] }).catch(() => false)
        : false
      if ((await inject(captureCandyChat, [url])).result !== true) return null
      signal.throwIfAborted()
      file = await readCandyPhoto(url, pageOrigin, signal, count => {
        spent += count
        if (spent > networkLimit) { budgetReached = true; throw new Error('network-limit') }
      }, origin => unresolvedOrigins.add(origin), allowProtectedRead)
    }
    signal.throwIfAborted()
    return file
  })
  signal.throwIfAborted()
  await assertSource()
  signal.throwIfAborted()
  const origins = budgetReached ? [] : await missingPhotoPermissions(unresolvedOrigins, permission => chrome.permissions.contains(permission)).catch(() => [])
  signal.throwIfAborted()
  clearUrl()
  preparedArchive = packed.blob
  resultUrl = URL.createObjectURL(preparedArchive)
  ui.download.href = resultUrl
  ui.messages.textContent = packed.messageCount.toLocaleString()
  ui.photos.textContent = packed.photoCount.toLocaleString()
  ui.missing.textContent = packed.missingCount.toLocaleString()
  ui.heading.textContent = 'Your archive is ready'
  ui.intro.hidden = true
  ui.result.hidden = false
  const offerAvailable = minxImportLive && data.solo
  ui['minx-offer'].hidden = !offerAvailable
  ui['open-archive'].classList.toggle('primary', !offerAvailable)
  say('')
  const notes = []
  if (data.diagnostics?.skippedRows) notes.push(data.diagnostics.skippedRows.toLocaleString() + ' unsupported message rows were skipped.')
  if (historyReport && historyReport.loadedCount !== packed.messageCount) {
    notes.push('Candy.ai had ' + historyReport.loadedCount.toLocaleString() + ' identifiable rows after loading. ' + packed.messageCount.toLocaleString() + ' messages could be archived.')
  }
  if (snapshots) notes.push(snapshots.toLocaleString() + (snapshots === 1 ? ' image was' : ' images were') + ' saved from visible pixels as PNG.')
  if (budgetReached) notes.push('Photo requests stopped at the 64 MiB network limit.')
  if (packed.missingCount) notes.push('Some photo files couldn’t be saved. You can add them in Chat Archive or prepare a new archive once the photos are visible in Candy.ai.')
  warn(notes.join(' '))
  showPhotoRetry(origins)
  if (!origins.length) capture = undefined
}

function explain(error) {
  switch (error?.message) {
    case 'source-changed': return sourceError()
    case 'history-interrupted': return 'Loading stopped when you interacted with the Candy.ai chat. Start a new export when the messages you want are in view.'
    case 'history-busy': return 'Another export is already loading this conversation. Finish or cancel that export, then try again.'
    case 'chat-obstructed': return 'Close the open prompt in the original Candy.ai tab. Then return here and select Try again.'
    case 'chat-not-rendered':
    case 'no-messages': return 'No chat messages are visible yet. In the original Candy.ai tab, wait until you can see the conversation. Then return here and select Try again.'
    case 'unsupported-messages': return 'Candy Chat Saver couldn’t read the loaded messages. Bring a message into view in Candy.ai, then return here and select Try again.'
    case 'capture-limit': return 'Open a smaller portion of the chat. One archive supports up to 5,000 loaded messages, 1,000 photo positions and 32 MiB of transcript.'
    default:
      // Surface bounded archive validation errors without reflecting source text, links, or browser details.
      if (/64\s*MiB|64\s*MB/i.test(error?.message || '')) return 'This selection exceeds the 64 MiB ZIP limit. Open a smaller portion of the conversation and try again.'
      if (/32\s*MiB|32\s*MB/i.test(error?.message || '')) return 'The transcript exceeds the 32 MiB limit. Open a smaller portion of the conversation and try again.'
      return 'The archive could not be prepared. Keep the original Candy.ai chat open and start the extension from that tab again.'
  }
}

async function run(loadOlder) {
  if (controller || openingArchive || !ui.viewer.hidden) return
  ui['open-archive'].disabled = true
  ui['minx-import'].disabled = true
  const current = new AbortController()
  controller = current
  ui.cancel.hidden = false
  ui.cancel.disabled = false
  ui.decision.hidden = true
  ui.retry.hidden = true
  showPhotoRetry([])
  warn('')
  try {
    await assertSource()
    current.signal.throwIfAborted()
    if (loadOlder) {
      // Ensure the conversation has finished rendering before looking for its history scroller.
      const initialCapture = await getCapture(current.signal)
      say('Loading older messages in the original Candy.ai tab…')
      historyRun = crypto.randomUUID()
      let report
      try { report = (await inject(loadEarlierCandyMessages, [historyRun])).result }
      finally { historyRun = undefined }
      current.signal.throwIfAborted()
      await assertSource()
      ui.coverage.textContent = historyStatus(report)
      historyReport = report
      capture = report.reason === 'unsupported' ? initialCapture : undefined
      if (report.reason === 'virtualized') {
        say('Choose whether to save the messages still on the page.')
        ui.decision.hidden = false
        return
      }
    }
    say('Reading the loaded conversation…')
    capture ??= await getCapture(current.signal)
    await build(capture, current.signal)
  } catch (error) {
    if (current.signal.aborted) {
      say('Archive preparation cancelled.')
      if (resultUrl) warn('Your earlier prepared download is still available.')
    } else fail(explain(error), retryableChatErrors.has(error?.message))
  } finally {
    controller = undefined
    ui['open-archive'].disabled = false
    ui['minx-import'].disabled = false
    ui.cancel.hidden = true
  }
}

function stopWork() {
  controller?.abort()
  if (historyRun) void inject(stopEarlierCandyMessages, [historyRun]).catch(() => {})
}

async function workspace() {
  document.body.classList.add('workspace')
  ui.setup.hidden = true
  ui.heading.textContent = 'Preparing your archive'
  ui.intro.textContent = 'Keep this tab and your original Candy.ai conversation open while the archive is prepared.'
  const loadOlder = params.get('older') === '1'
  ui.coverage.textContent = loadOlder ? 'The saver scrolls Candy.ai to load earlier messages.' : 'This archive uses the messages already loaded.'
  tabId = Number(params.get('tab'))
  docId = params.get('doc')
  pin = params.get('pin')
  if (!Number.isSafeInteger(tabId) || tabId <= 0 || !docId || !pin) return fail(sourceError())
  ui.cancel.addEventListener('click', () => {
    stopWork()
    ui.cancel.disabled = true
    say('Stopping archive preparation…')
  })
  ui.partial.addEventListener('click', () => { ui.cancel.disabled = false; void run(false) })
  ui.retry.addEventListener('click', () => { void run(loadOlder) })
  ui.cdn.addEventListener('click', async () => {
    if (!retryOrigins.length || openingArchive) return
    ui.cdn.disabled = true
    try {
      if (await chrome.permissions.request({ origins: retryOrigins.map(origin => origin + '/*') })) {
        ui.cancel.disabled = false
        await run(false)
      } else warn('Photo access was not granted. The prepared archive is ready to download.')
    } catch { warn('The browser could not grant photo access. You can download the prepared archive.') }
    finally { ui.cdn.disabled = false }
  })
  ui['open-archive'].addEventListener('click', () => { void openPreparedArchive() })
  if (minxImportLive) {
    ui['minx-reward'].textContent = minxImportOffer
    ui['minx-import'].addEventListener('click', () => { void openPreparedArchive(true) })
  }
  ui.download.addEventListener('click', () => { say('Download started. You can keep working on this copy in Chat Archive.') })
  await run(loadOlder)
}

window.addEventListener('pagehide', () => {
  minxHandoff?.dispose()
  stopWork()
  clearUrl()
  capture = undefined
  if (params.has('tab') && tabId && docId && pin) void inject(conversationPin, [pin, 'release']).catch(() => {})
})
void (params.has('tab') ? workspace() : setup()).catch(() => fail(sourceError()))
