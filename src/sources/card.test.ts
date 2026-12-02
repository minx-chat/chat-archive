import { zlibSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { parseCard } from './card'

// The fixtures are generated from a new, single-pixel teal image and invented characters.
const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)
const utf8 = new TextEncoder()

function join(parts: Uint8Array[]) {
  const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    joined.set(part, offset)
    offset += part.length
  }
  return joined
}

function base64(text: string) {
  const bytes = utf8.encode(text)
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  }
  return btoa(binary)
}

function chunk(type: string, data: Uint8Array = new Uint8Array()) {
  const content = join([utf8.encode(type), data])
  const result = new Uint8Array(12 + data.length)
  const view = new DataView(result.buffer)
  view.setUint32(0, data.length)
  result.set(content, 4)
  let crc = -1
  for (const byte of content) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (-(crc & 1) & 0xedb88320)
  }
  view.setUint32(8 + data.length, ~crc)
  return result
}

function png(records: Uint8Array[] = [], width = 1, height = 1) {
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  header.set([8, 2, 0, 0, 0], 8)
  const pixel = zlibSync(Uint8Array.of(0, 0x20, 0xa0, 0xa0))
  return join([signature, chunk('IHDR', header), ...records, chunk('IDAT', pixel), chunk('IEND')])
}

function asFile(bytes: Uint8Array) {
  return new File([Uint8Array.from(bytes)], 'picture.bin')
}

function record(key: string, encoded: string) {
  return chunk('tEXt', utf8.encode(key + '\0' + encoded))
}

function metadata(key: string, value: unknown) {
  return record(key, base64(JSON.stringify(value)))
}

const hiddenPrompt = 'Only in the private original'
const legacy = { name: 'Sol', description: 'Collects stones.', first_mes: hiddenPrompt }
const v2 = { spec: 'chara_card_v2', spec_version: '2.0', data: { ...legacy, system_prompt: hiddenPrompt } }
const v3 = {
  spec: 'chara_card_v3', spec_version: '3.0',
  data: { name: 'Zoë', description: 'Paints at dusk. 🌅', assets: [{ uri: 'https://invalid.example/card' }] },
}

describe('local character-card PNG', () => {
  it('reads a flat legacy card and exposes only editable identity fields', async () => {
    await expect(parseCard(asFile(png([metadata('chara', legacy)]))))
      .resolves.toEqual({ name: 'Sol', persona: 'Collects stones.' })
  })

  it('reads V2 metadata with a case-insensitive keyword', async () => {
    await expect(parseCard(asFile(png([metadata('ChArA', v2)]))))
      .resolves.toEqual({ name: 'Sol', persona: 'Collects stones.' })
  })

  it('prefers V3 even when the contradictory V2 record comes later', async () => {
    await expect(parseCard(asFile(png([metadata('CCV3', v3), metadata('chara', v2)]))))
      .resolves.toEqual({ name: 'Zoë', persona: 'Paints at dusk. 🌅' })
  })

  it('accepts an identical repeated record and rejects a conflicting duplicate', async () => {
    const first = metadata('chara', legacy)
    await expect(parseCard(asFile(png([first, first])))).resolves.toHaveProperty('name', 'Sol')
    await expect(parseCard(asFile(png([first, metadata('CHARA', v2)])))).rejects.toThrow(/conflict/i)
  })

  it('recognizes an ordinary PNG and an unrelated text keyword', async () => {
    await expect(parseCard(asFile(png([metadata('comment', legacy)]))))
      .rejects.toThrow(/character.card metadata/i)
  })

  it('reports a malformed preferred record without falling back to V2', async () => {
    await expect(parseCard(asFile(png([record('ccv3', 'bad!!'), metadata('chara', v2)]))))
      .rejects.toThrow(/base64/i)
  })

  it.each(['', 'YQ', 'YQ= ', 'YR=='])('rejects invalid or noncanonical Base64 %j', async encoded => {
    await expect(parseCard(asFile(png([record('chara', encoded)])))).rejects.toThrow(/base64/i)
  })

  it('rejects invalid UTF-8 and invalid JSON without returning source text', async () => {
    const invalidUtf8 = btoa(String.fromCharCode(0xff, 0xfe))
    await expect(parseCard(asFile(png([record('chara', invalidUtf8)])))).rejects.toThrow(/UTF-8/i)
    const badJson = base64(hiddenPrompt)
    await expect(parseCard(asFile(png([record('chara', badJson)])))).rejects.toThrow(/^.*JSON[^\n]*$/)
    await expect(parseCard(asFile(png([record('chara', badJson)])))).rejects.not.toThrow(hiddenPrompt)
  })

  it.each([
    ['ccv3', v2], ['ccv3', legacy], ['chara', { ...v2, spec_version: '3.0' }],
    ['chara', { ...v2, data: undefined, name: 'wrong', description: 'wrong' }],
    ['chara', { name: 'Sol', description: 1 }], ['chara', { ...legacy, name: ' ' }],
  ])('rejects a schema or shape mismatch', async (key, value) => {
    await expect(parseCard(asFile(png([metadata(String(key), value)])))).rejects.toThrow()
  })

  it('rejects a forged signature, truncated chunk and missing or non-final IEND', async () => {
    const valid = png([metadata('chara', legacy)])
    const badSignature = valid.slice()
    badSignature[0] = 0
    for (const malformed of [badSignature, valid.subarray(0, 42), valid.subarray(0, -12), join([valid, Uint8Array.of(0)])]) {
      await expect(parseCard(asFile(malformed))).rejects.toThrow(/PNG/i)
    }
  })

  it('checks CRC beyond the selected metadata', async () => {
    const corrupted = png([metadata('chara', legacy)])
    corrupted[corrupted.length - 13] ^= 0xff // IDAT CRC
    await expect(parseCard(asFile(corrupted))).rejects.toThrow(/checksum|CRC/i)
  })

  it('rejects zero or excessive image dimensions and excessive decoded metadata', async () => {
    for (const [width, height] of [[0, 1], [4000, 4001]]) {
      await expect(parseCard(asFile(png([metadata('chara', legacy)], width, height)))).rejects.toThrow(/dimension|pixel/i)
    }
    const huge = metadata('chara', { name: 'Sol', description: 'a'.repeat(1024 * 1024) })
    await expect(parseCard(asFile(png([huge])))).rejects.toThrow(/1 MiB/i)
  })

  it('enforces the 16 MiB input limit and honors cancellation before reading', async () => {
    const tooLarge = new File([new Uint8Array(16 * 1024 * 1024 + 1)], 'card.png')
    await expect(parseCard(tooLarge)).rejects.toThrow()
    const signal = AbortSignal.abort()
    await expect(parseCard(asFile(png([metadata('chara', legacy)])), signal)).rejects.toMatchObject({ name: 'AbortError' })
  })
})
