import { readBytes } from './bytes'

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]
const MAX_CARD_BYTES = 16 * 1024 * 1024
const MAX_METADATA_BYTES = 1024 * 1024
const MAX_PIXELS = 16_000_000
const ascii = new TextDecoder('latin1')
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) {
    value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0)
  }
  return value >>> 0
})

function checksum(bytes: Uint8Array, start: number, end: number): number {
  let crc = 0xffffffff
  for (let index = start; index < end; index++) {
    crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[index]) & 0xff]
  }
  return (crc ^ 0xffffffff) >>> 0
}

function recordMetadata(records: Map<string, Uint8Array>, chunk: Uint8Array): void {
  // Both supported keywords are short. Skip unrelated PNG text without decoding its value.
  const separator = chunk.subarray(0, 6).indexOf(0)
  if (separator < 0) return
  const key = ascii.decode(chunk.subarray(0, separator)).toLowerCase()
  if (key !== 'ccv3' && key !== 'chara') return
  const value = chunk.subarray(separator + 1)
  const previous = records.get(key)
  if (previous && (previous.length !== value.length || previous.some((byte, index) => byte !== value[index]))) {
    throw new Error('This PNG has conflicting records for the same character-card keyword.')
  }
  records.set(key, value)
}

function cardRecords(bytes: Uint8Array): Map<string, Uint8Array> {
  if (!PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) {
    throw new Error('Choose a character card exported as a PNG.')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const records = new Map<string, Uint8Array>()
  let offset = PNG_SIGNATURE.length
  let hasImageData = false
  while (offset <= bytes.length - 12) {
    const length = view.getUint32(offset)
    const start = offset + 8
    const end = start + length
    if (end > bytes.length - 4) throw new Error('A PNG chunk is truncated.')
    const type = ascii.decode(bytes.subarray(offset + 4, start))
    if (offset === PNG_SIGNATURE.length && type !== 'IHDR') {
      throw new Error('The PNG is missing its image header.')
    }
    if (type === 'IHDR') {
      if (length !== 13 || offset !== PNG_SIGNATURE.length) throw new Error('The PNG image header is invalid.')
      const width = view.getUint32(start)
      const height = view.getUint32(start + 4)
      if (!width || !height || width > Math.floor(MAX_PIXELS / height)) {
        throw new Error('The PNG dimensions must be positive and at most 16 million pixels.')
      }
    }
    if (view.getUint32(end) !== checksum(bytes, offset + 4, end)) {
      throw new Error('A PNG chunk failed its CRC checksum.')
    }
    if (type === 'tEXt') recordMetadata(records, bytes.subarray(start, end))
    if (type === 'IDAT' && length > 0) hasImageData = true
    if (type === 'IEND') {
      if (length !== 0 || end + 4 !== bytes.length || !hasImageData) {
        throw new Error('The PNG image data or ending is invalid.')
      }
      return records
    }
    offset = end + 4
  }
  throw new Error('The PNG is truncated or missing its ending.')
}

function decodeMetadata(encoded: Uint8Array): unknown {
  if (encoded.length > 4 * Math.ceil(MAX_METADATA_BYTES / 3)) {
    throw new Error('Character-card metadata exceeds the 1 MiB limit.')
  }
  const text = ascii.decode(encoded)
  let binary: string
  try {
    binary = atob(text)
    // atob tolerates whitespace, omitted padding and unused nonzero bits.
    if (!binary.length || btoa(binary) !== text) throw new Error()
  } catch {
    throw new Error('The character-card metadata has invalid Base64.')
  }
  if (binary.length > MAX_METADATA_BYTES) throw new Error('Character-card metadata exceeds the 1 MiB limit.')
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  let json: string
  try {
    json = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error('The character-card metadata is invalid UTF-8.')
  }
  try {
    return JSON.parse(json)
  } catch {
    throw new Error('The character-card metadata is invalid JSON.')
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function summary(value: unknown, key: string): { name: string; persona: string } {
  if (!isObject(value)) throw new Error('The character-card metadata must be an object.')
  let fields: unknown = value
  if (key === 'ccv3' || 'spec' in value || 'spec_version' in value) {
    const isV3 = value.spec === 'chara_card_v3' && value.spec_version === '3.0'
    const isV2 = key === 'chara' && value.spec === 'chara_card_v2' && value.spec_version === '2.0'
    if (!isV2 && !isV3) throw new Error('The character-card schema or version is unsupported.')
    fields = value.data
  }
  if (!isObject(fields) || typeof fields.name !== 'string' || !fields.name.trim() || typeof fields.description !== 'string') {
    throw new Error('The character card needs a name and a text description.')
  }
  return { name: fields.name, persona: fields.description }
}

export async function parseCard(file: File, signal?: AbortSignal): Promise<{ name: string; persona: string }> {
  const bytes = await readBytes(file, MAX_CARD_BYTES, signal)
  const records = cardRecords(bytes)
  const key = records.has('ccv3') ? 'ccv3' : 'chara'
  const record = records.get(key)
  if (!record) throw new Error('This PNG contains no recognized character-card metadata.')
  return summary(decodeMetadata(record), key)
}
