import { digest, MiB } from '../src/archive/shared.ts'

const origin = 'https://minx.chat'
const importPage = origin + '/import'
const protocol = 'minx-archive-handoff-v1'
const chunkSize = 512 * 1024
const lifetime = 120_000
const unavailable = 'The local transfer is no longer available.'

function base64(buffer) {
  const bytes = new Uint8Array(buffer)
  let text = ''
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    text += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  }
  return btoa(text)
}

/** Keep one reviewed ZIP in the existing workbench tab while Minx claims it locally. */
export function createMinxHandoff(api = globalThis.chrome, { now = () => performance.now() } = {}) {
  let current = null
  let disposed = false

  function clear(attempt) {
    if (!attempt || current !== attempt) return
    current = null
    attempt.blob = null
    clearTimeout(attempt.timer)
    api.runtime.onMessageExternal.removeListener(receive)
    api.tabs.onRemoved.removeListener(tabRemoved)
    api.tabs.onUpdated.removeListener(tabUpdated)
    attempt.finishBlankLoad?.(new Error(unavailable))
  }

  function live(attempt) {
    if (current !== attempt) return false
    if (now() < attempt.expires) return true
    clear(attempt)
    return false
  }

  function tabRemoved(tabId) {
    if (current?.tabId === tabId) clear(current)
  }

  function tabUpdated(tabId, { status, discarded }) {
    const attempt = current
    if (!attempt || attempt.tabId !== tabId) return
    if (discarded) {
      clear(attempt)
      return
    }
    if (attempt.phase === 'blank' && status === 'complete') attempt.finishBlankLoad?.()
  }

  function waitForBlank(attempt, tab) {
    if (tab.status === 'complete') return Promise.resolve()
    return new Promise((resolve, reject) => {
      function finish(error) {
        attempt.finishBlankLoad = null
        if (error) reject(error)
        else resolve()
      }
      attempt.finishBlankLoad = finish
      // The tab can finish before its ID becomes available to the event listener.
      void api.tabs.get(tab.id).then(latest => {
        if (latest.status === 'complete') finish()
      }, finish)
    })
  }

  async function deliver(attempt, index, respond) {
    let response
    try {
      const start = index * chunkSize
      const bytes = await attempt.blob.slice(start, start + chunkSize).arrayBuffer()
      if (live(attempt)) {
        response = { index, size: attempt.size, hash: attempt.hash, data: base64(bytes) }
        attempt.next++
        if (start + bytes.byteLength === attempt.size) {
          attempt.completed = true
          clear(attempt)
        }
      }
    } catch {
      clear(attempt)
    } finally {
      attempt.sending = false
    }
    try { respond(response) } catch { /* The receiving tab may have closed while reading the chunk. */ }
  }

  function receive(message, sender, respond) {
    const attempt = current
    if (!attempt || !live(attempt) || attempt.phase !== 'import') return
    // Chromium may keep the committed fragment in MessageSender.url after history.replaceState clears it.
    if (sender.origin !== origin || (sender.url !== importPage && sender.url !== attempt.url) ||
      sender.frameId !== 0 || sender.tab?.id !== attempt.tabId) return
    if (typeof sender.documentId !== 'string' || !sender.documentId || message?.type !== protocol || message.nonce !== attempt.nonce) return
    if (attempt.documentId && sender.documentId !== attempt.documentId) {
      clear(attempt)
      return
    }
    if (attempt.sending || message.index !== attempt.next) return

    attempt.documentId = sender.documentId
    attempt.sending = true
    void deliver(attempt, message.index, respond)
    return true
  }

  async function open(blob) {
    if (disposed || !(blob instanceof Blob) || !blob.size || blob.size > 64 * MiB) throw new Error(unavailable)
    clear(current)
    const nonce = crypto.randomUUID().replaceAll('-', '')
    const attempt = {
      blob, size: blob.size, nonce, url: importPage + '#handoff=' + nonce,
      next: 0, expires: now() + lifetime, phase: 'blank',
    }
    current = attempt
    attempt.timer = setTimeout(() => clear(attempt), lifetime)
    api.runtime.onMessageExternal.addListener(receive)
    api.tabs.onRemoved.addListener(tabRemoved)
    api.tabs.onUpdated.addListener(tabUpdated)
    let tab, navigated = false
    try {
      tab = await api.tabs.create({ url: 'about:blank', active: true })
      if (!live(attempt) || !Number.isSafeInteger(tab.id) || tab.id < 0) throw new Error(unavailable)
      attempt.tabId = tab.id
      const [hash] = await Promise.all([
        blob.arrayBuffer().then(bytes => digest(new Uint8Array(bytes))),
        waitForBlank(attempt, tab),
      ])
      if (!live(attempt)) throw new Error(unavailable)
      attempt.hash = hash
      attempt.phase = 'import'
      await api.tabs.update(tab.id, { url: attempt.url })
      navigated = true
      if (!attempt.completed && !live(attempt)) throw new Error(unavailable)
    } catch {
      clear(attempt)
      if (!navigated && Number.isSafeInteger(tab?.id)) await api.tabs.remove(tab.id).catch(() => {})
      throw new Error(unavailable)
    }
  }

  function dispose() {
    if (disposed) return
    disposed = true
    clear(current)
  }

  return { open, dispose }
}
