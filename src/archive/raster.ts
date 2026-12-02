const MiB = 1024 * 1024
const maxPixels = 16_000_000
type Mime = 'image/png' | 'image/jpeg' | 'image/webp'
type Dimensions = { width: number; height: number }
type Photo<M extends Mime = Mime> = Dimensions & { mime: M }
type Metadata = (start: number, end: number) => void

function requireImage(condition: unknown): asserts condition {
  if (!condition) throw new Error('The photo is damaged or uses an unsupported image encoding.')
}

function dimensions(width: number, height: number): Dimensions {
  requireImage(width > 0 && height > 0)
  if (width * height > maxPixels) throw new Error('Each photo must be 16 million pixels or smaller.')
  return { width, height }
}

function animated(): never {
  throw new Error('Animated photos are unsupported. Choose a single-frame picture.')
}

function ascii(data: Uint8Array, at: number, n: number) {
  return String.fromCharCode(...data.subarray(at, at + n))
}

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0)
  return n >>> 0
})

function pngChecksum(data: Uint8Array, start: number, end: number) {
  let crc = 0xffffffff
  for (let i = start; i < end; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ data[i]) & 255]
  return (crc ^ 0xffffffff) >>> 0
}

function parsePng(data: Uint8Array, metadata: Metadata): Photo<'image/png'> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let size: Dimensions | undefined
  let depth = 0, color = -1, palette = 0, pixelBytes = 0
  let transparency = false, dataEnded = false
  for (let at = 8; at + 12 <= data.length;) {
    const length = view.getUint32(at)
    const type = ascii(data, at + 4, 4)
    const body = at + 8
    const next = body + length + 4
    requireImage(next <= data.length && /^[A-Za-z]{4}$/.test(type))
    requireImage(view.getUint32(next - 4) === pngChecksum(data, at + 4, next - 4))
    if (type !== 'IHDR') requireImage(size)
    if (type !== 'IDAT' && pixelBytes) dataEnded = true
    switch (type) {
      case 'IHDR': {
        requireImage(at === 8 && length === 13)
        size = dimensions(view.getUint32(body), view.getUint32(body + 4))
        depth = data[body + 8]
        color = data[body + 9]
        const depths: Record<number, readonly number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] }
        requireImage(depths[color]?.includes(depth) && data[body + 10] === 0 && data[body + 11] === 0 && data[body + 12] <= 1)
        break
      }
      case 'PLTE':
        requireImage(!pixelBytes && !palette && color !== 0 && color !== 4 && length > 0 && length <= 768 && length % 3 === 0)
        palette = length / 3
        requireImage(color !== 3 || palette <= 2 ** depth)
        break
      case 'tRNS':
        requireImage(!pixelBytes && !transparency && ((color === 0 && length === 2) || (color === 2 && length === 6) || (color === 3 && length > 0 && length <= palette)))
        transparency = true
        break
      case 'IDAT':
        requireImage(!dataEnded && (color !== 3 || palette > 0))
        pixelBytes += length
        break
      case 'IEND':
        requireImage(size && length === 0 && pixelBytes > 0 && next === data.length)
        return { ...size, mime: 'image/png' }
      case 'acTL':
      case 'fcTL':
      case 'fdAT':
        animated()
        break
      default:
        // An unknown critical chunk may change how the pixels are decoded.
        requireImage((data[at + 4] & 32) !== 0)
        metadata(at, next)
    }
    at = next
  }
  throw new Error('The PNG photo is incomplete.')
}

function isJfifHeader(data: Uint8Array, body: number, length: number) {
  // Fixed JFIF header with no embedded thumbnail or free-form data.
  return length === 16 && ascii(data, body, 5) === 'JFIF\0' && data[body + 5] === 1 &&
    data[body + 6] <= 2 && data[body + 7] <= 2 && data[body + 12] === 0 && data[body + 13] === 0
}

function parseJpeg(data: Uint8Array, metadata: Metadata): Photo<'image/jpeg'> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let at = 2, scans = 0, jfif = false
  let size: Dimensions | undefined
  while (at + 1 < data.length) {
    const start = at
    requireImage(data[at++] === 0xff)
    while (data[at] === 0xff) at++
    const marker = data[at++]
    if (marker === 0xd9) {
      requireImage(size && scans > 0 && at === data.length)
      return { ...size, mime: 'image/jpeg' }
    }
    requireImage(at + 2 <= data.length)
    const length = view.getUint16(at)
    const body = at + 2, end = at + length
    requireImage(length >= 2 && end <= data.length)
    if (marker >= 0xe0 && marker <= 0xef || marker === 0xfe) {
      if (marker === 0xe2 && ascii(data, body, 4) === 'MPF\0') animated()
      if (marker === 0xe0 && !jfif && isJfifHeader(data, body, length)) jfif = true
      else metadata(start, end)
    } else if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      requireImage(!size && length >= 11 && length === 8 + 3 * data[body + 5] && data[body] === 8)
      size = dimensions(view.getUint16(body + 3), view.getUint16(body + 1))
    } else if (marker === 0xda) {
      requireImage(size && length >= 8 && length === 6 + data[body] * 2)
      scans++
      at = end
      // Entropy data escapes FF as FF00 and can contain restart markers.
      while (at < data.length) {
        if (data[at] !== 0xff) { at++; continue }
        const markerStart = at++
        while (data[at] === 0xff) at++
        if (data[at] === 0 || data[at] >= 0xd0 && data[at] <= 0xd7) at++
        else { at = markerStart; break }
      }
      requireImage(at > end)
      continue
    } else {
      // Huffman tables, quantization tables, restart interval.
      requireImage(marker === 0xc4 || marker === 0xdb || marker === 0xdd)
    }
    at = end
  }
  throw new Error('The JPEG photo is incomplete.')
}

function parseWebp(data: Uint8Array): Photo<'image/webp'> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  requireImage(view.getUint32(4, true) + 8 === data.length)
  let frame: Dimensions | undefined, canvas: Dimensions | undefined
  const u24 = (p: number) => data[p] + (data[p + 1] << 8) + (data[p + 2] << 16)
  for (let at = 12; at < data.length;) {
    requireImage(at + 8 <= data.length)
    const type = ascii(data, at, 4), length = view.getUint32(at + 4, true)
    const body = at + 8, next = body + length + (length % 2)
    requireImage(next <= data.length)
    if (type === 'ANIM' || type === 'ANMF') animated()
    if (type === 'VP8X') {
      requireImage(at === 12 && length === 10)
      if (data[body] & 2) animated()
      canvas = dimensions(u24(body + 4) + 1, u24(body + 7) + 1)
    } else if (type === 'VP8 ') {
      requireImage(!frame && length > 10 && (data[body] & 1) === 0 && data[body + 3] === 0x9d && data[body + 4] === 1 && data[body + 5] === 0x2a)
      frame = dimensions(view.getUint16(body + 6, true) & 0x3fff, view.getUint16(body + 8, true) & 0x3fff)
    } else if (type === 'VP8L') {
      requireImage(!frame && length > 5 && data[body] === 0x2f)
      const packed = view.getUint32(body + 1, true)
      requireImage((packed >>> 29) === 0)
      frame = dimensions((packed & 0x3fff) + 1, ((packed >>> 14) & 0x3fff) + 1)
    }
    at = next
  }
  requireImage(frame && (!canvas || canvas.width === frame.width && canvas.height === frame.height))
  return { ...frame, mime: 'image/webp' }
}

function inspectBytes(data: Uint8Array, metadata: Metadata): Photo {
  if (data.length >= 8 && ascii(data, 0, 8) === '\x89PNG\r\n\x1a\n') return parsePng(data, metadata)
  if (data[0] === 0xff && data[1] === 0xd8) return parseJpeg(data, metadata)
  if (data.length >= 12 && ascii(data, 0, 4) === 'RIFF' && ascii(data, 8, 4) === 'WEBP') return parseWebp(data)
  throw new Error('Choose a single-frame JPEG, PNG or WebP photo.')
}

async function readBytes(file: Blob, limitMiB: number) {
  if (file.size > limitMiB * MiB) throw new Error('The photo exceeds the ' + limitMiB + ' MiB limit.')
  return new Uint8Array(await file.arrayBuffer())
}

type Decoded = Dimensions & { image: CanvasImageSource; release(): void }
async function decode(blob: Blob): Promise<Decoded> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' })
    return { image: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() }
  }
  const element = new Image()
  const url = URL.createObjectURL(blob)
  try {
    element.src = url
    await element.decode()
    return { image: element, width: element.naturalWidth, height: element.naturalHeight,
      release: () => { element.removeAttribute('src'); URL.revokeObjectURL(url) } }
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
}

async function decodeForInspection(file: Blob, mime: Mime) {
  // Browser readers can also validate the entropy-coded pixels using their codec.
  if (typeof createImageBitmap === 'undefined' && typeof Image === 'undefined') return
  const image = await decode(file.slice(0, file.size, mime))
  try { dimensions(image.width, image.height) } finally { image.release() }
}

export async function inspectPhoto(file: Blob): Promise<Photo> {
  const header = inspectBytes(await readBytes(file, 16), () => {})
  await decodeForInspection(file, header.mime)
  return header
}

export async function inspectCleanPhoto(file: Blob): Promise<Photo<'image/png' | 'image/jpeg'>> {
  const header = inspectBytes(await readBytes(file, 8), () => {
    throw new Error('This transfer photo contains embedded metadata.')
  })
  if (header.mime === 'image/webp') throw new Error('Transfer pictures must be cleaned JPEG or PNG images.')
  await decodeForInspection(file, header.mime)
  return { ...header, mime: header.mime }
}

export async function cleanPhoto(file: Blob): Promise<Blob> {
  const source = inspectBytes(await readBytes(file, 16), () => {})
  const mime = source.mime === 'image/jpeg' ? 'image/jpeg' : 'image/png'
  const decoded = await decode(file.slice(0, file.size, source.mime))
  let canvas: HTMLCanvasElement | undefined
  let encoded: Blob
  try {
    dimensions(decoded.width, decoded.height)
    canvas = document.createElement('canvas')
    canvas.width = decoded.width
    canvas.height = decoded.height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('This device could not prepare the selected photo.')
    context.drawImage(decoded.image, 0, 0)
    encoded = await new Promise<Blob>((resolve, reject) => {
      canvas!.toBlob(blob => blob ? resolve(blob) : reject(new Error('This device could not encode the photo.')), mime, 0.9)
    })
  } finally {
    decoded.release()
    if (canvas) { canvas.width = 0; canvas.height = 0 }
  }

  // Canvas only receives pixels, but its encoder may add color or density tags.
  // Remove ancillary data from this newly encoded file before hashing or preview.
  const bytes = await readBytes(encoded, 8)
  const parts: Blob[] = []
  let position = 0
  const result = inspectBytes(bytes, (start, end) => {
    parts.push(encoded.slice(position, start))
    position = end
  })
  requireImage(result.mime === mime && result.width === decoded.width && result.height === decoded.height)
  parts.push(encoded.slice(position))
  return new Blob(parts, { type: mime })
}
