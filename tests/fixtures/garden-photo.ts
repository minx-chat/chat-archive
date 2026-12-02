import { deflateSync } from 'node:zlib'

// Original geometric garden art, drawn from a fixed palette for these tests.
// The source-only PNG text chunk makes metadata removal independently testable.
function chunk(type: string, data: Buffer) {
  const name = Buffer.from(type)
  const payload = Buffer.concat([name, data])
  let crc = 0xffffffff
  for (const value of payload) {
    crc ^= value
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0)
  return Buffer.concat([length, payload, checksum])
}

export const privatePhotoComment = 'ARCHIVE_E2E_PRIVATE_PHOTO_COMMENT'

export function gardenPhoto() {
  const width = 120
  const height = 80
  const stride = width * 3 + 1
  const pixels = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inside = [[25, 52], [58, 33], [92, 53]].some(([cx, cy]) => (x-cx)**2 + (y-cy)**2 < 16**2)
      const color = inside ? [99, 133, 86] : [242, 222, 189]
      pixels.set(color, y * stride + 1 + x * 3)
    }
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header), chunk('tEXt', Buffer.from('Comment\0' + privatePhotoComment)),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0)),
  ])
}
