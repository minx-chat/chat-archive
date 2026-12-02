const candyOrigin = 'https://candy.ai'
const publicCdn = 'https://cdn.candy.ai'
const privateCdn = 'https://private-cdn.candy.ai'
const photoCdns = [publicCdn, privateCdn]
const byteLimit = 16 * 1024 * 1024
const timeoutMs = 15_000
const readableTypes = new Set(['', 'application/octet-stream', 'image/png', 'image/jpeg', 'image/webp'])

export function renderedPhotoUrl(value, pageOrigin) {
  if (pageOrigin !== candyOrigin || typeof value !== 'string' || /[\s\\\x00-\x1f\x7f]/u.test(value)) return null
  // currentSrc is an absolute, browser-normalized URL. Accept these exact authorities only.
  if (!value.startsWith(candyOrigin + '/') && !photoCdns.some(origin => value.startsWith(origin + '/'))) return null
  try {
    const url = new URL(value)
    url.hash = ''
    return url.href
  } catch {
    return null
  }
}

export function protectedPhotoOrigin(value) {
  const valid = renderedPhotoUrl(value, candyOrigin)
  if (!valid) return null
  const { origin, search } = new URL(valid)
  return origin === privateCdn || (origin === publicCdn && search.length > 0) ? origin : null
}

export async function missingPhotoPermissions(unresolvedOrigins, contains) {
  const unresolved = new Set(unresolvedOrigins)
  const missing = []
  for (const origin of photoCdns) {
    if (unresolved.has(origin) && !(await contains({ origins: [origin + '/*'] }))) missing.push(origin)
  }
  return missing
}

/** Receives only a rendered message photo selected by captureCandyChat. Unavailable files remain gaps. */
export async function readCandyPhoto(value, pageOrigin, signal, onBytes, onAccessNeeded, allowProtectedRead = false) {
  const url = renderedPhotoUrl(value, pageOrigin)
  if (!url || signal?.aborted) return null
  // Chromium can include a rejected CORS request's complete address in its developer console.
  const protectedOrigin = protectedPhotoOrigin(url)
  if (protectedOrigin && !allowProtectedRead) {
    onAccessNeeded?.(protectedOrigin)
    return null
  }

  const controller = new AbortController()
  const abort = () => controller.abort()
  const timer = setTimeout(abort, timeoutMs)
  signal?.addEventListener('abort', abort, { once: true })
  let reader
  try {
    let response
    try {
      response = await fetch(url, {
        method: 'GET', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
        redirect: 'error', mode: 'cors', signal: controller.signal,
      })
    } catch (error) {
      // Browsers hide CORS errors. Extra access can help only before a response is readable.
      const origin = new URL(url).origin
      if (error instanceof TypeError && !controller.signal.aborted && photoCdns.includes(origin)) onAccessNeeded?.(origin)
      return null
    }
    if (response.status !== 200 || response.redirected || response.type === 'opaque' || !response.body) return null
    if (response.url && response.url !== url) return null
    const mime = (response.headers.get('Content-Type') || '').split(';', 1)[0].trim().toLowerCase()
    if (!readableTypes.has(mime)) return null
    const declared = response.headers.get('Content-Length')
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > byteLimit)) return null

    // Bound decoded bytes even if the declared size is absent, compressed or inaccurate.
    // A single growing buffer also bounds bookkeeping when the response arrives in tiny chunks.
    reader = response.body.getReader()
    let bytes = new Uint8Array(0)
    let total = 0
    while (!controller.signal.aborted) {
      const { done, value: chunk } = await reader.read()
      if (done) return total ? new Blob([bytes.subarray(0, total)], { type: mime }) : null
      onBytes?.(chunk.byteLength)
      const next = total + chunk.byteLength
      if (next > byteLimit) return null
      if (next > bytes.length) {
        const capacity = Math.min(byteLimit, Math.max(next, bytes.length * 2, 64 * 1024))
        const grown = new Uint8Array(capacity)
        grown.set(bytes.subarray(0, total))
        bytes = grown
      }
      bytes.set(chunk, total)
      total = next
    }
    return null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    controller.abort()
    if (reader) {
      void reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }
}

/** Inject as a standalone function in the original tab's isolated world. This only reads rendered pixels. */
export async function readRenderedCandyPhoto(value) {
  if (location.origin !== 'https://candy.ai' || typeof value !== 'string') return null
  if (!['https://candy.ai/', 'https://cdn.candy.ai/', 'https://private-cdn.candy.ai/'].some(prefix => value.startsWith(prefix))) return null
  const photoTypes = new Set(['image/png', 'image/jpeg', 'image/webp'])
  let canvas
  try {
    const url = new URL(value)
    if (url.username || url.password) return null
    // Use the already-loaded resource's type when Chromium exposes it, otherwise a raster filename.
    const entries = performance.getEntriesByName(value, 'resource')
    const mime = entries.at(-1)?.contentType?.split(';', 1)[0].toLowerCase()
    if (mime ? !photoTypes.has(mime) : !/\.(?:png|jpe?g|webp)$/i.test(url.pathname)) return null

    const feeds = document.querySelectorAll('#messages-list, #messages')
    for (const feed of feeds) {
      const pictures = feed.querySelectorAll('.premium-photo.relative > img')
      for (const image of pictures) {
        if (image.currentSrc !== value || !image.complete || !image.naturalWidth || !image.naturalHeight) continue
        if (image.naturalWidth * image.naturalHeight > 16_000_000) continue
        const message = image.closest('[id^="message_id_"].user-message,[id^="message_id_"].user-response,[id^="message_"][data-message-options-target="message"]')
        if (!message || !/^message_(?:id_)?\d*$/.test(message.id)) continue
        const roleRow = message.closest('.user-message, .user-response, [data-message-options-target="messageBubbleContainer"][data-message-role]')
        if (!roleRow || !feed.contains(roleRow)) continue
        const assistant = roleRow.matches('.user-response,[data-message-role="assistant"]')
        const user = roleRow.matches('.user-message,[data-message-role="user"]')
        if (assistant === user) continue
        const locked = '[id^="creator_vault_offer_"], [data-locked="true"], [data-state="locked"], .locked, .covered, [aria-label^="Locked " i]'
        if (image.closest(locked) || roleRow.querySelector(locked)) continue
        if (image.closest('[hidden], [inert], [aria-hidden="true"]')) continue
        const commerce = roleRow.querySelectorAll('button, a, [role="button"], [aria-label], [title]')
        if ([...commerce].some(node => /\bunlock\b/i.test([node.innerText, node.getAttribute('aria-label'), node.title].join(' ')))) continue
        if (image.parentElement.childElementCount !== 1) continue

        const rect = image.getBoundingClientRect()
        if (!image.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || rect.width <= 0 || rect.height <= 0) continue
        // Pixels behind clipping, filters or paywalls are not the pixels the person can see.
        let exposed = rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight
        let insideRow = true
        for (let node = image; node && exposed; node = node.parentElement) {
          const style = getComputedStyle(node)
          exposed = style.filter === 'none' && style.clipPath === 'none' && style.clip === 'auto' &&
            style.maskImage === 'none' && Number(style.opacity) === 1
          if (node === roleRow) insideRow = false
          if (exposed && insideRow) {
            for (const sibling of node.parentElement.children) {
              if (sibling === node || !sibling.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
              const area = sibling.getBoundingClientRect()
              const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
              const layer = getComputedStyle(sibling)
              if ((layer.position !== 'static' || layer.backdropFilter !== 'none') &&
                  x >= area.left && x < area.right && y >= area.top && y < area.bottom) exposed = false
            }
          }
          // A display:contents wrapper has no overflow box to test.
          if (!exposed || node === image || style.display === 'contents') continue
          const bounds = node.getBoundingClientRect()
          if (style.overflowX !== 'visible' && (rect.left < bounds.left || rect.right > bounds.right)) exposed = false
          if (style.overflowY !== 'visible' && (rect.top < bounds.top || rect.bottom > bounds.bottom)) exposed = false
        }
        if (!exposed) continue
        const points = [[.5, .5], [.2, .2], [.8, .2], [.2, .8], [.8, .8]]
        if (!points.every(([x, y]) => document.elementFromPoint(rect.left + x * rect.width, rect.top + y * rect.height) === image)) continue
        const fit = getComputedStyle(image).objectFit
        if ((fit === 'cover' || fit === 'none') && Math.abs(rect.width / rect.height - image.naturalWidth / image.naturalHeight) > 0.01) continue

        canvas = document.createElement('canvas')
        canvas.width = image.naturalWidth
        canvas.height = image.naturalHeight
        const context = canvas.getContext('2d')
        if (!context) return null
        context.drawImage(image, 0, 0)
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
        if (!blob || blob.type !== 'image/png' || !blob.size || blob.size > 16 * 1024 * 1024) return null
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(reader.result)
          reader.onerror = () => reject(reader.error)
          reader.readAsDataURL(blob)
        })
        const prefix = 'data:image/png;base64,'
        if (typeof data !== 'string' || !data.startsWith(prefix)) return null
        return { base64: data.slice(prefix.length), mime: 'image/png' }
      }
    }
    return null
  } catch {
    return null
  } finally {
    if (canvas) { canvas.width = 0; canvas.height = 0 }
  }
}
