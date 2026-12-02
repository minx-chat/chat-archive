import { afterEach, describe, expect, it, vi } from 'vitest'
import candyText from '../../tests/fixtures/candy/candy_chat__Juniper__start-2026-07-11__export-2026-08-11.txt?raw'
import ourDreamText from '../../tests/fixtures/ourdream/ourdream_chat_export.txt?raw'
import { detectFormat, parseChat, readSource } from './index'

const candyName = 'candy_chat__Juniper__start-2026-07-11__export-2026-08-11.txt'
const ourDreamName = 'ourdream_chat_export.txt'
const file = (part: BlobPart, name: string) => new File([part], name)

afterEach(() => vi.unstubAllGlobals())

describe('downloaded TXT chat exports through the public file-opening APIs', () => {
  it.each([
    ['candy-turbo-text', candyName, candyText, '3dc5789b6863c7cd0f995412308c455ad487db5e31c8af45084c7bd9917099f3'],
    ['ourdream-generdio-txt', ourDreamName, ourDreamText, '42977670a133ad3837d12d276d2d5b92961372f3abf2c806a2e900956b08bb41'],
  ])('preserves the original bytes and checks for preview opt-in for %s', async (adapter, name, text, digest) => {
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network access while reading text') }))
    const source = file(text, name)
    const original = await source.arrayBuffer()
    const detection = await detectFormat(source)
    expect(detection).toMatchObject({ kind: 'chat', adapter, experimental: true })
    const initial = await readSource(source)
    expect(initial.status).toBe('needs-review')
    expect(initial.chat).toBeUndefined()
    const preview = await readSource(source, { allowExperimental: true })
    const chat = await parseChat(source)
    expect(preview.chat).toEqual(chat)
    expect(chat.sourceId).toBe(digest)
    expect(chat.turns.every(turn => turn.time === undefined)).toBe(true)
    expect(await source.arrayBuffer()).toEqual(original)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('restores Candy speaker and media ownership without inferring dates from the filename', async () => {
    const { turns } = await parseChat(file(candyText, candyName))
    expect(turns.map(turn => [turn.role, turn.name])).toEqual([
      ['user', 'You'], ['assistant', 'Juniper'], ['user', 'You'], ['assistant', 'Juniper'],
    ])
    expect(turns[1].text).toContain('The harbor postcard belongs on the first page.\n\nLook for the little green boat.')
    expect(turns.map(turn => turn.photos.length)).toEqual([0, 1, 0, 0])
    expect(turns[1].photos[0]).toMatchObject({ kind: 'image', locator: 'https://media.example.invalid/postcards/harbor.png' })
    expect(turns[3].text).toContain('A short film of the printmaker setting the type.')
    expect(turns[3].attachments).toHaveLength(1)
    expect(turns[3].attachments?.[0].label).toMatch(/Locked Video: 0:30: 12 tk/)
    expect(turns[3].attachments?.[0].locator).toBeUndefined()
  })

  it('preserves OurDream paragraph roles and keeps the mention of a future photograph as text', async () => {
    const { turns } = await parseChat(file(ourDreamText, ourDreamName))
    expect(turns.map(turn => [turn.role, turn.sourceRole])).toEqual([
      ['user', 'User'], ['assistant', 'Narrative'], ['assistant', 'Character'],
      ['assistant', 'Inner Dialogue'], ['user', 'User'],
    ])
    expect(turns[4].text).toBe("I'll bring a photo of the bridge tomorrow.")
    expect(turns.flatMap(turn => turn.photos)).toEqual([])
  })

  it('checks both content and filename evidence for ambiguous text labels', async () => {
    expect(await detectFormat(file(candyText, 'notebook.txt'))).toMatchObject({ kind: 'unknown' })
    const unsupportedCandy = file('A paragraph with no speaker label.', candyName)
    expect(await detectFormat(unsupportedCandy)).toMatchObject({ kind: 'unknown' })
    expect((await readSource(unsupportedCandy)).issues[0].code).toBe('unrecognized-text')
    expect(await detectFormat(file('[User]: One line.', 'notes.txt'))).toMatchObject({ kind: 'unknown' })
    expect(await detectFormat(file('[User]: One line.', ourDreamName))).toMatchObject({ adapter: 'ourdream-generdio-txt' })
    expect(await detectFormat(file(ourDreamText, 'my notes.txt'))).toMatchObject({ adapter: 'ourdream-generdio-txt' })
    expect(await detectFormat(file(ourDreamText, 'unrelated.json'))).toMatchObject({ kind: 'unknown' })
  })

  it.each(['My garden notebook\nI saw three robins today.', '[Robin]: Did the map arrive?'])(
    'offers the manual-copy path for unidentified plain text without fabricating a provider transcript', async text => {
    const source = file(text, 'garden.txt')
    expect((await detectFormat(source)).kind).toBe('unknown')
    const result = await readSource(source, { allowExperimental: true })
    expect(result.status).toBe('rejected')
    expect(result.chat).toBeUndefined()
    expect(result.issues[0].code).toBe('unrecognized-text')
    await expect(parseChat(source)).rejects.toThrow()
  })

  it.each([
    ['unrelated JSON', file('{"messages":[{"content":"hi"}]}', 'renamed.txt')],
    ['malformed JSON', file('{"messages":[', 'renamed.txt')],
    ['malformed JSONL row', file('{"chat_metadata":{}}\n{"mes":"broken"', 'chat.jsonl')],
    ['unrecognized PNG', file(Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), 'picture.txt')],
    ['ZIP', file(Uint8Array.of(80, 75, 3, 4), 'packed.txt')],
    ['binary controls', file('prefix\u0000suffix', 'notebook.txt')],
    ['invalid UTF-8', file(Uint8Array.of(0xc3, 0x28), 'notebook.txt')],
    ['empty file', file('', 'notebook.txt')],
  ])('keeps %s outside manual copy', async (_label, source) => {
    const result = await readSource(source as File, { allowExperimental: true })
    expect(result.status).toBe('rejected')
    expect(result.chat).toBeUndefined()
    expect(result.issues[0].code).not.toBe('unrecognized-text')
  })

  it('rejects a TXT over the source limit before offering manual copy', async () => {
    const source = file('not a chat', 'oversize.txt')
    Object.defineProperty(source, 'size', { value: 32 * 1024 * 1024 + 1 })
    const result = await readSource(source, { allowExperimental: true })
    expect(result.status).toBe('rejected')
    expect(result.issues[0].code).toBe('file-too-large')
  })
})
