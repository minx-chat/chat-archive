import { afterEach, describe, expect, it, vi } from 'vitest'
import { readCandyPhoto } from './photo.js'

const pageOrigin = 'https://candy.ai'
const cdnPhoto = 'https://cdn.candy.ai/chat/photo.png?signature=fixture'
const byteLimit = 16 * 1024 * 1024

// The archive writer independently checks actual image format, size and dimensions.
const imageBytes = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('reading a rendered Candy photo', () => {
  it.each([cdnPhoto, 'https://candy.ai/upload/image.png'])('downloads authorized bytes without credentials, referrer or caching', async url => {
    const fetch = vi.fn(async () => new Response(imageBytes, { headers: { 'Content-Type': 'image/png' } }))
    vi.stubGlobal('fetch', fetch)
    const blob = await readCandyPhoto(url, pageOrigin)
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(imageBytes)
    expect(blob!.type).toBe('image/png')
    expect(fetch).toHaveBeenCalledExactlyOnceWith(url, expect.objectContaining({
      method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
    }))
  })

  it('declines foreign, malformed, and credential-bearing addresses before making a request', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    for (const url of [
      null, '', 'https://evil.invalid/a.png', 'https://assets.candy.ai/image.png', 'https://cdn.candy.ai.evil.invalid/x',
      'http://cdn.candy.ai/x', 'https://candy.ai:444/x', 'https://user@cdn.candy.ai/x', '/photo.png', '//cdn.candy.ai/photo.png',
      'data:image/png;base64,AA', 'blob:https://candy.ai/other', ' https://cdn.candy.ai/x', 'https:\\cdn.candy.ai\\a',
    ]) expect(await readCandyPhoto(url, pageOrigin)).toBeNull()
    expect(await readCandyPhoto(cdnPhoto, 'https://evil.invalid')).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('declines redirected or opaque responses, errors, HTML, SVG, and oversized declarations', async () => {
    const redirected = new Response(imageBytes)
    Object.defineProperties(redirected, { redirected: { value: true }, url: { value: 'https://cdn.candy.ai/elsewhere' } })
    const wrongFinalUrl = new Response(imageBytes)
    Object.defineProperty(wrongFinalUrl, 'url', { value: 'https://other.invalid/image.png' })
    const opaque = new Response(imageBytes)
    Object.defineProperty(opaque, 'type', { value: 'opaque' })
    for (const response of [
      redirected, wrongFinalUrl, opaque, new Response('', {status: 403}), new Response(null, {status: 204}),
      new Response('<html>sign in</html>', { headers: { 'Content-Type': 'text/html' } }),
      new Response('<svg/>', { headers: { 'Content-Type': 'image/svg+xml' } }),
      new Response(imageBytes, { headers: { 'Content-Length': String(byteLimit + 1) } }),
    ]) {
      vi.stubGlobal('fetch', vi.fn(async () => response))
      expect(await readCandyPhoto(cdnPhoto, pageOrigin)).toBeNull()
    }
  })

  it('cancels a stream as soon as the decoded body exceeds the byte limit, including with an understated length', async () => {
    let chunks = 0
    const cancel = vi.fn()
    const body = new ReadableStream({
      pull(controller) { controller.enqueue(++chunks === 1 ? new Uint8Array(byteLimit) : Uint8Array.of(1)) },
      cancel,
    }, { highWaterMark: 0 })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { headers: { 'Content-Length': '8', 'Content-Type': 'image/webp' } })))
    expect(await readCandyPhoto(cdnPhoto, pageOrigin)).toBeNull()
    expect(cancel).toHaveBeenCalledOnce()
    expect(chunks).toBe(2)
  })

  it('keeps a bounded generic binary payload for the writer to verify', async () => {
    const bytes = new Uint8Array(byteLimit)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(bytes, {headers:{'Content-Type':'application/octet-stream'}})))
    expect((await readCandyPhoto(cdnPhoto, pageOrigin))?.size).toBe(byteLimit)
  })

  it('reports received bytes before buffering and stops when the shared budget is exhausted', async () => {
    const cancel = vi.fn()
    const stream = new ReadableStream({ pull(controller) { controller.enqueue(imageBytes) }, cancel }, {highWaterMark: 0})
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream)))
    const count = vi.fn(() => { throw new Error('shared budget exhausted') })
    expect(await readCandyPhoto(cdnPhoto, pageOrigin, undefined, count)).toBeNull()
    expect(count).toHaveBeenCalledExactlyOnceWith(imageBytes.length)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('preserves a gap on broken streams or network errors', async () => {
    const stream = new ReadableStream({ start(controller) { controller.error(new Error('unavailable')) } })
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('unavailable')).mockResolvedValueOnce(new Response(stream)))
    expect(await readCandyPhoto(cdnPhoto, pageOrigin)).toBeNull()
    expect(await readCandyPhoto(cdnPhoto, pageOrigin)).toBeNull()
  })

  it('bounds waiting for a response and honors cancellation', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn((_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason), {once:true})
    }))
    vi.stubGlobal('fetch', fetch)
    const neverReplies = readCandyPhoto(cdnPhoto, pageOrigin)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await neverReplies).toBeNull()
    const controller = new AbortController()
    const pending = readCandyPhoto(cdnPhoto, pageOrigin, controller.signal)
    controller.abort()
    expect(await pending).toBeNull()
    expect(await readCandyPhoto(cdnPhoto, pageOrigin, controller.signal)).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})
