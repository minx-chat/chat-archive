import { afterEach, describe, expect, it, vi } from 'vitest'
import { missingPhotoPermissions, protectedPhotoOrigin, readCandyPhoto } from './photo.js'

const pageOrigin = 'https://candy.ai'
const cdnPhoto = 'https://cdn.candy.ai/chat/photo.png'
const publicSignedPhoto = cdnPhoto + '?key=public-fixture&sig=abc%2B%3D'
const privatePlainPhoto = 'https://private-cdn.candy.ai/chat/plain.png'
const privatePhoto = 'https://private-cdn.candy.ai/chat/photo.png?expires=1700000000&sig=private-fixture%2Fabc%3D'
const byteLimit = 16 * 1024 * 1024

// The archive writer independently checks actual image format, size and dimensions.
const imageBytes = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('reading a rendered Candy photo', () => {
  it.each([cdnPhoto, publicSignedPhoto, privatePlainPhoto, privatePhoto, 'https://candy.ai/upload/image.png'])('downloads authorized bytes without credentials, referrer or caching', async url => {
    const fetch = vi.fn(async () => new Response(imageBytes, { headers: { 'Content-Type': 'image/png' } }))
    vi.stubGlobal('fetch', fetch)
    const blob = await readCandyPhoto(url, pageOrigin, undefined, undefined, undefined, true)
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(imageBytes)
    expect(blob!.type).toBe('image/png')
    expect(fetch).toHaveBeenCalledExactlyOnceWith(url, expect.objectContaining({
      method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store', mode: 'cors',
    }))
  })

  it.each([privatePlainPhoto, privatePhoto, publicSignedPhoto, cdnPhoto + '?v=1'])('never transmits a protected photo address before host access is granted', async url => {
    const origin = new URL(url).origin
    const fetch = vi.fn(async () => new Response(imageBytes))
    const onAccessFailure = vi.fn()
    vi.stubGlobal('fetch', fetch)
    expect(protectedPhotoOrigin(url)).toBe(origin)
    expect(await readCandyPhoto(url, pageOrigin, undefined, undefined, onAccessFailure)).toBeNull()
    expect(onAccessFailure).toHaveBeenCalledExactlyOnceWith(origin)
    expect(await readCandyPhoto(url, pageOrigin, undefined, undefined, undefined, false)).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('classifies only private-CDN and queried public-CDN addresses as protected', () => {
    for (const url of [null, cdnPhoto, cdnPhoto + '#?preview', pageOrigin + '/a.png?key=fixture',
      'https://cdn.candy.ai.example.invalid/a.png?key=fixture', 'https://private-cdn.candy.ai@other.invalid/a.png',
      'https://user@private-cdn.candy.ai/a.png', 'http://private-cdn.candy.ai/a.png', 'https://private-cdn.candy.ai:8443/a.png',
    ]) expect(protectedPhotoOrigin(url)).toBeNull()
  })

  it('declines foreign, malformed, and credential-bearing addresses before making a request', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    for (const url of [
      null, '', 'https://evil.invalid/a.png', 'https://assets.candy.ai/image.png', 'https://cdn.candy.ai.evil.invalid/x',
      'http://cdn.candy.ai/x', 'https://candy.ai:444/x', 'https://user@cdn.candy.ai/x', '/photo.png', '//cdn.candy.ai/photo.png',
      'https://private-cdn.candy.ai.evil.invalid/x', 'https://private-cdn.candy.ai@evil.invalid/x',
      'https://user:password@private-cdn.candy.ai/x', 'https://private-cdn.candy.ai:444/x', 'https://PRIVATE-CDN.candy.ai./x',
      'https://private-cdn-candy.ai/x', 'https://img.private-cdn.candy.ai/x', 'http://private-cdn.candy.ai/x',
      'https://evil.invalid/?photo=https://private-cdn.candy.ai/x', 'https://private-cdn.candy.ai\\@evil.invalid/x',
      'data:image/png;base64,AA', 'blob:https://candy.ai/other', ' https://cdn.candy.ai/x', 'https:\\cdn.candy.ai\\a',
    ]) expect(await readCandyPhoto(url, pageOrigin)).toBeNull()
    for (const value of [cdnPhoto, privatePhoto]) expect(await readCandyPhoto(value, 'https://evil.invalid')).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('rejects a response carrying a different signed URL, even between the two permitted hosts', async () => {
    for (const [requested, returned] of [[privatePhoto, publicSignedPhoto], [publicSignedPhoto, privatePhoto]]) {
      const response = new Response(imageBytes, { headers: { 'Content-Type': 'image/png' } })
      Object.defineProperty(response, 'url', {value: returned})
      const fetch = vi.fn(async () => response)
      vi.stubGlobal('fetch', fetch)
      expect(await readCandyPhoto(requested, pageOrigin, undefined, undefined, undefined, true)).toBeNull()
      expect(fetch).toHaveBeenCalledExactlyOnceWith(requested, expect.objectContaining({ redirect: 'error' }))
    }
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

  it('reports only the failed CDN origin when the initial request rejects before any response', async () => {
    const onAccessFailure = vi.fn()
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('failed to fetch')))
    for (const url of [pageOrigin + '/image.png', privatePhoto, cdnPhoto, 'https://invalid.test/x']) {
      expect(await readCandyPhoto(url, pageOrigin, undefined, undefined, onAccessFailure, true)).toBeNull()
    }
    expect(onAccessFailure.mock.calls).toEqual([['https://private-cdn.candy.ai'], ['https://cdn.candy.ai']])
  })

  it('does not offer host access for a response failure, revoked URL, running budget, or truncated stream', async () => {
    const onAccessFailure = vi.fn()
    for (const response of [
      new Response('expired', { status: 403 }), new Response('', {status: 404}),
      new Response('<html>Sign in</html>', {headers:{'Content-Type':'text/html'}}),
      new Response(imageBytes, {headers:{'Content-Length':String(byteLimit + 1)}}),
      new Response(new ReadableStream({start(controller) { controller.error(new TypeError('stream truncated')) }})),
      new Response(imageBytes),
    ]) {
      vi.stubGlobal('fetch', vi.fn(async () => response))
      const rejectOverBudget = () => {throw new TypeError('shared limit reached')}
      expect(await readCandyPhoto(privatePhoto, pageOrigin, undefined, rejectOverBudget, onAccessFailure, true)).toBeNull()
    }
    expect(onAccessFailure).not.toHaveBeenCalled()
  })

  it('bounds waiting for a response and honors cancellation', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn((_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason), {once:true})
    }))
    vi.stubGlobal('fetch', fetch)
    const onAccessFailure = vi.fn()
    const neverReplies = readCandyPhoto(cdnPhoto, pageOrigin, undefined, undefined, onAccessFailure)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await neverReplies).toBeNull()
    const controller = new AbortController()
    const pending = readCandyPhoto(cdnPhoto, pageOrigin, controller.signal, undefined, onAccessFailure)
    controller.abort()
    expect(await pending).toBeNull()
    expect(await readCandyPhoto(cdnPhoto, pageOrigin, controller.signal)).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(onAccessFailure).not.toHaveBeenCalled()
  })
})

describe('scoping an optional photo-access retry', () => {
  const publicCdn = 'https://cdn.candy.ai'
  const privateCdn = 'https://private-cdn.candy.ai'

  it('offers each exact missing grant once, in a stable order', async () => {
    const contains = vi.fn(async () => false)
    const failures = [privateCdn, publicCdn, privateCdn, pageOrigin, privatePhoto, privateCdn + '.invalid']
    expect(await missingPhotoPermissions(failures, contains)).toEqual([publicCdn, privateCdn])
    expect(contains.mock.calls).toEqual([[{origins:[publicCdn + '/*']}], [{origins:[privateCdn + '/*']}]])
  })

  it('excludes previously granted hosts and never checks an unrelated host', async () => {
    const contains = vi.fn(async (permission: {origins: string[]}) => permission.origins[0] === publicCdn + '/*')
    expect(await missingPhotoPermissions(new Set([privateCdn, publicCdn]), contains)).toEqual([privateCdn])
    contains.mockClear()
    expect(await missingPhotoPermissions([privateCdn], contains)).toEqual([privateCdn])
    expect(contains).toHaveBeenCalledExactlyOnceWith({origins:[privateCdn + '/*']})
    contains.mockClear()
    expect(await missingPhotoPermissions([], contains)).toEqual([])
    expect(contains).not.toHaveBeenCalled()
  })
})
