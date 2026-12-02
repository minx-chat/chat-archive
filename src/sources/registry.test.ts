import { afterEach, describe, expect, it, vi } from 'vitest'
import { detectFormat, parseChat, readSource } from './index'

const header = { user_name: 'unused', character_name: 'unused', chat_metadata: {} }
const user = { mes: 'Private example words', is_user: true, name: 'Sage' }
const bot = { mes: 'A fictional response', is_user: false, name: 'Iris' }
const file = (raw: BlobPart, name = 'misnamed.txt') => new File([raw], name)
const rows = (...data: unknown[]) => data.map(value => JSON.stringify(value)).join('\r\n')
const sample = () => file('\uFEFF' + rows(header, user, bot))

afterEach(() => vi.unstubAllGlobals())

describe('local source entry points', () => {
  it('reads renamed BOM/CRLF exports, leaves bytes intact and keys turns to content', async () => {
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network access') }))
    const source = sample()
    const before = await source.arrayBuffer()
    const chat = await parseChat(source)
    expect(chat.turns.map(turn => turn.text)).toEqual([user.mes, bot.mes])
    expect(chat.solo).toBe(true)
    expect(chat.experimental).toBe(false)
    expect(chat.sourceId).toMatch(/^[0-9a-f]{64}$/)
    expect(await source.arrayBuffer()).toEqual(before)
    const copy = await parseChat(new File([before], 'renamed.json'))
    expect(copy.turns.map(turn => turn.id)).toEqual(chat.turns.map(turn => turn.id))
    expect(fetch).not.toHaveBeenCalled()
  })

  it('reports a physical line number without exposing any broken message content', async () => {
    const source = file(rows(header, user) + '\n\n{"mes":"private-marker"\n' + JSON.stringify(bot))
    const result = await readSource(source, { allowExperimental: true })
    expect(result.status).toBe('rejected')
    expect(result.chat).toBeUndefined()
    expect(result.issues[0]).toMatchObject({ line: 4 })
    expect(result.issues[0].message).not.toContain('private-marker')
  })

  it.each([
    rows({ user_name: 'Sage', character_name: 'Iris' }, user, bot),
    rows(header, user, bot, { ...bot, name: 'Third speaker' }),
    rows(header, user, { ...bot, is_system: true }),
    rows(header, user, { ...bot, extra: { image: 'legacy.png' } }),
    rows(header, user, { ...bot, extra: { bookmark_link: 'branch' } }),
    JSON.stringify({ chatMessages: [{ message: 'Synthetic', is_bot: true }] }),
  ])('asks for experimental opt-in for unverified capabilities', async raw => {
    const source = file(raw)
    expect(await detectFormat(source)).toMatchObject({ kind: 'chat', experimental: true })
    const result = await readSource(source)
    expect(result.status).toBe('needs-review')
    expect(result.chat).toBeUndefined()
    expect(result.detection).toMatchObject({ kind: 'chat', experimental: true })
  })

  it('requires distinguishing row fields for a Berry-shaped property', async () => {
    expect((await detectFormat(file('{"chatMessages":[{"text":"ordinary"}]}'))).kind).toBe('unknown')
  })

  it.each(['', 'an ordinary message', '{"messages":[]}', '[]', '{"broken":'])(
    'rejects unsupported input %s without a partial transcript',
    async raw => {
      await expect(parseChat(file(raw))).rejects.toThrow()
    },
  )

  it('recognizes ambiguity and keeps PNG/ZIP input out of chat parsing', async () => {
    const both = { ...header, chatMessages: [{ is_bot: false, message: 'hi' }] }
    expect((await detectFormat(file(JSON.stringify(both)))).kind).toBe('ambiguous')
    expect((await detectFormat(file(Uint8Array.of(0x50, 0x4b, 3, 4)))).kind).toBe('zip')
    const png = file(Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10))
    await expect(parseChat(png)).rejects.toThrow(/PNG|card/i)
  })

  it('rejects invalid UTF-8 and over-limit input before reading all bytes', async () => {
    await expect(parseChat(file(Uint8Array.of(0xc3, 0x28)))).rejects.toThrow(/UTF-8/)
    const oversize = file('small stub')
    Object.defineProperty(oversize, 'size', { value: 32 * 1024 * 1024 + 1 })
    await expect(parseChat(oversize)).rejects.toThrow(/32 MiB/)
  })

  it('honors cancellation before opening a file', async () => {
    await expect(parseChat(sample(), AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
  })
})
