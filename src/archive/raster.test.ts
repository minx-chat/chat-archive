import { describe, expect, it } from 'vitest'
import { inspectCleanPhoto, inspectPhoto } from './raster'

// Hand-authored two-pixel red/blue image, encoded with Pillow 12.3.
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf9+CLHQAAAAAElFTkSuQmCC'
const commentedPng = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAGnRFWHREZXNjcmlwdGlvbgBwcml2YXRlIG1hcmtlcsCRccUAAAAPSURBVHicY/jPwMDA8B8ABwAB/34IsdAAAAAASUVORK5CYII='
const jpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/2wBDAQUFBQcGBw4ICA4eFBEUHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh7/wAARCAABAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAbEAEAAAcAAAAAAAAAAAAAAAAAAQIEBTVzsv/EABUBAQEAAAAAAAAAAAAAAAAAAAUI/8QAHREAAAYDAQAAAAAAAAAAAAAAAAECAwVyNDWxsv/aAAwDAQACEQMRAD8Amq7ZWr3z9RAV1D69iifJAyVznrK6Y//Z'
const webp = 'UklGRh4AAABXRUJQVlA4TBEAAAAvAQAAAA8Q87//8x8OMqL/AQA='
const apng = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAACAAAAAQAAAAAAAAAAAAEABQAA8nXxRAAAAA9JREFUeJxj+M/AwMDwHwAHAAH/fgix0AAAABpmY1RMAAAAAQAAAAIAAAABAAAAAAAAAAAAAQAFAABpBhuQAAAAE2ZkQVQAAAACeJxjZPjPwMDAAAAFCQEBjSodAAAAAABJRU5ErkJggg=='
const animatedWebp = 'UklGRuAAAABXRUJQVlA4WAoAAAACAAAAAQAAAAAAQU5JTQYAAAAAAAAAAABBTk1GYAAAAAAAAAAAAAEAAAAAAMgAAAJWUDggSAAAAFABAJ0BKgIAAQABQCYloAAEdAAA/vribSvf6Fn//CQ+dZP8ffshH/j79kI/8ffshH//8bx/ku/t328///maP/kj/2B6qAAAAEFOTUZMAAAAAAAAAAAAAQAAAAAAyAAAAFZQOCA0AAAANAEAnQEqAgABAAAAJiWgAANwAP7pIh//958//7nz//ufP+jP//8p+//yOP//I4/+UCAAAA=='

function bytes(base64: string) {
  return Uint8Array.from(atob(base64), value => value.charCodeAt(0))
}

describe('local photo bytes', () => {
  it.each([['png', png], ['jpeg', jpeg], ['webp', webp]])('measures a real %s regardless of the declared type', async (type, data) => {
    expect(await inspectPhoto(new Blob([bytes(data)], { type: 'text/plain' }))).toEqual({
      mime: 'image/' + type, width: 2, height: 1,
    })
  })

  it.each([apng, animatedWebp])('rejects animations', async data => {
    await expect(inspectPhoto(new Blob([bytes(data)]))).rejects.toThrow(/animated/i)
  })

  it('checks both bytes and pixel limits', async () => {
    const big = bytes(jpeg)
    const startOfFrame = big.findIndex((b, i) => b === 0xff && big[i + 1] === 0xc0)
    big.set([0x0f, 0xa0, 0x0f, 0xa1], startOfFrame + 5) // 4,000 x 4,001
    await expect(inspectPhoto(new Blob([big]))).rejects.toThrow(/16.*pixel/i)
    await expect(inspectPhoto(new Blob([new ArrayBuffer(16 * 1024 ** 2 + 1)]))).rejects.toThrow(/16 MiB/i)
  })

  it('rejects damaged PNG payloads, truncated JPEGs and trailing data', async () => {
    const damaged = bytes(png)
    damaged[45] ^= 2
    for (const input of [new Blob([damaged]), new Blob([bytes(jpeg).slice(0, -2)]), new Blob([bytes(png), 'hidden'])]) {
      await expect(inspectPhoto(input)).rejects.toThrow()
    }
  })

  it('keeps local metadata in originals but excludes it from transfer photos', async () => {
    await expect(inspectPhoto(new Blob([bytes(commentedPng)]))).resolves.toHaveProperty('width', 2)
    await expect(inspectCleanPhoto(new Blob([bytes(commentedPng)]))).rejects.toThrow(/metadata/i)
    await expect(inspectCleanPhoto(new Blob([bytes(png)]))).resolves.toHaveProperty('mime', 'image/png')
    const jfif = bytes(jpeg)
    const jpegWithComment = new Blob([jfif.slice(0, 2), new Uint8Array([0xff, 0xfe, 0, 8]), 'hidden', jfif.slice(2)])
    await expect(inspectPhoto(jpegWithComment)).resolves.toHaveProperty('width', 2)
    await expect(inspectCleanPhoto(jpegWithComment)).rejects.toThrow(/metadata/i)
  })
})
