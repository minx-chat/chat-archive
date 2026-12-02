import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

const popupHtml = readFileSync(new URL('./popup.html', import.meta.url), 'utf8')
const privateOrigin = 'https://private-cdn.candy.ai'
const publicOrigin = 'https://cdn.candy.ai'
const privatePhoto = privateOrigin + '/fixture.png?sig=private-test'
const publicSignedPhoto = publicOrigin + '/fixture.png?version=test'
const publicPhoto = publicOrigin + '/fixture.png'
const pagePhoto = 'https://candy.ai/fixture.png'
const otherPhoto = 'https://private-cdn.candy.ai.example.invalid/fixture.png'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf9+CLHQAAAAAElFTkSuQmCC', 'base64')
const imageResponse = () => new Response(png, {headers:{'content-type':'image/png'}})

class PopupControl extends EventTarget {
  textContent = ''
  classList = { toggle: vi.fn() }
  constructor(readonly id: string, public hidden: boolean) { super() }
}

type Permission = {origins: string[]}
type CaseOptions = {
  photos: string[]
  granted?: string[]
  pixels?: string[]
  fetchPhoto: (url: string, grants: Set<string>) => Response
}

async function openWorkspace({photos, granted = [], pixels = [], fetchPhoto}: CaseOptions) {
  const controls = Array.from(popupHtml.matchAll(/<\w+\b[^>]*\bid="([^"]+)"[^>]*>/g), match =>
    new PopupControl(match[1], /\shidden(?:\s|>)/.test(match[0])))
  const ui = Object.fromEntries(controls.map(control => [control.id, control]))
  vi.stubGlobal('document', {querySelectorAll: () => controls, body: {classList: {add() {}}}})
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('location', {hash: '#tab=10&doc=test-doc&pin=test-pin'})
  const capture = {
    title: 'Synthetic conversation',
    turns: [{role:'assistant', name:'Juniper', text:'The postcards.', photos:photos.map(url => ({url}))}],
  }
  const events: string[] = []
  const grants = new Set(granted)
  const request = vi.fn(async ({origins}: Permission) => {
    for (const origin of origins) grants.add(origin)
    return true
  })
  const contains = vi.fn(async ({origins}: Permission) => {
    events.push('check ' + origins.join(' '))
    return origins.every(origin => grants.has(origin))
  })
  vi.stubGlobal('chrome', {
    tabs: {get: async () => ({url:'https://candy.ai/chat'})},
    scripting: {executeScript: async ({func, args}: {func: () => unknown; args: string[]}) => {
      let result
      switch (func.name) {
        case 'conversationPin': result = true; break
        case 'captureCandyChat': result = args.length ? true : capture; break
        case 'readRenderedCandyPhoto':
          events.push('canvas ' + args[0])
          result = pixels.includes(args[0]) ? {base64:png.toString('base64'), mime:'image/png'} : null
          break
        default: throw new Error('Unexpected injected script in the photo-permission test')
      }
      return [{frameId:0, documentId:'test-doc', result}]
    }},
    permissions: {request, contains},
  })
  const fetch = vi.fn(async (url: string) => {
    events.push('fetch ' + url)
    return fetchPhoto(url, grants)
  })
  vi.stubGlobal('fetch', fetch)
  await import('./popup.js')
  await vi.waitFor(() => expect(ui.result.hidden).toBe(false))
  return {ui, events, request, contains, fetch}
}

afterEach(() => {
  window.dispatchEvent(new Event('pagehide'))
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('the prepared archive’s optional photo access', () => {
  it.each([privatePhoto, privateOrigin + '/fixture.png', publicSignedPhoto])('waits for an exact grant before transmitting a protected address', async target => {
    const origin = new URL(target).origin
    const unrelatedOrigin = origin === privateOrigin ? publicOrigin : privateOrigin
    const {ui, events, fetch, request} = await openWorkspace({
      photos: [target, publicPhoto, pagePhoto, otherPhoto],
      granted: [unrelatedOrigin + '/*'],
      fetchPhoto(url) {
        if (url === publicPhoto) return new Response('Expired', {status:403})
        if (url === pagePhoto) throw new TypeError('Unavailable')
        return imageResponse()
      },
    })
    expect(ui.photos.textContent).toBe('0')
    expect(ui.cdn.hidden).toBe(false)
    expect(request).not.toHaveBeenCalled()
    expect(fetch.mock.calls.some(([url]) => url === target || url === otherPhoto)).toBe(false)
    const canvasIndex = events.indexOf('canvas ' + target)
    expect(canvasIndex).toBeGreaterThanOrEqual(0)
    expect(events.indexOf('check ' + origin + '/*')).toBeGreaterThan(canvasIndex)
    ui.cdn.dispatchEvent(new Event('click'))
    await vi.waitFor(() => expect(ui.photos.textContent).toBe('1'))
    expect(ui.missing.textContent).toBe('3')
    expect(ui.cdn.hidden).toBe(true)
    expect(request).toHaveBeenCalledExactlyOnceWith({origins: [origin + '/*']})
    expect(fetch.mock.calls.filter(([url]) => url === target)).toHaveLength(1)
    expect(fetch.mock.calls.some(([url]) => url === otherPhoto)).toBe(false)
  })

  it.each([privatePhoto, publicSignedPhoto])('uses visible pixels without permission or a photo request', async target => {
    const {ui, events, fetch, request, contains} = await openWorkspace({
      photos: [target], pixels: [target], fetchPhoto: imageResponse,
    })
    expect(ui.photos.textContent).toBe('1')
    expect(ui.cdn.hidden).toBe(true)
    expect(events).toEqual(['canvas ' + target])
    expect(fetch).not.toHaveBeenCalled()
    expect(contains).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
  })

  it.each([privatePhoto, publicSignedPhoto])('checks an existing exact grant after canvas and before a protected request', async target => {
    const allowed = new URL(target).origin + '/*'
    const {ui, events, request} = await openWorkspace({
      photos: [target], granted: [allowed], fetchPhoto: imageResponse,
    })
    expect(ui.photos.textContent).toBe('1')
    expect(ui.cdn.hidden).toBe(true)
    expect(events).toEqual(['canvas ' + target, 'check ' + allowed, 'fetch ' + target])
    expect(request).not.toHaveBeenCalled()
  })

  it('reads a queryless public photo through permitted CORS without checking or requesting host access', async () => {
    const {ui, events, request} = await openWorkspace({photos:[publicPhoto], fetchPhoto:imageResponse})
    expect(ui.photos.textContent).toBe('1')
    expect(ui.cdn.hidden).toBe(true)
    expect(events).toEqual(['canvas ' + publicPhoto, 'fetch ' + publicPhoto])
    expect(request).not.toHaveBeenCalled()
  })

  it('offers a retry for a queryless public photo after its CORS request fails', async () => {
    const allowed = publicOrigin + '/*'
    const {ui, events, request, fetch} = await openWorkspace({
      photos: [publicPhoto],
      fetchPhoto(_url, grants) {
        if (!grants.has(allowed)) throw new TypeError('Failed to fetch')
        return imageResponse()
      },
    })
    expect(ui.photos.textContent).toBe('0')
    expect(ui.cdn.hidden).toBe(false)
    expect(request).not.toHaveBeenCalled()
    expect(events).toEqual(['canvas ' + publicPhoto, 'fetch ' + publicPhoto, 'check ' + allowed])
    ui.cdn.dispatchEvent(new Event('click'))
    await vi.waitFor(() => expect(ui.photos.textContent).toBe('1'))
    expect(request).toHaveBeenCalledExactlyOnceWith({origins: [allowed]})
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(ui.cdn.hidden).toBe(true)
  })
})
