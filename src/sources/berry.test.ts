import { describe, expect, it } from 'vitest'
import { parseChat, readSource } from './index'

const bot = (message: string, created_at?: string) => ({ message, is_bot: true, created_at, id: 'repeated' })
const raw = (chatMessages: unknown[], extra: Record<string, unknown> = {}) =>
  new File([JSON.stringify({
    character: { name: 'Cedar', chat_name: 'C' },
    username: 'Sage', persona_name: 'S', chatMessages, ...extra,
  }, null, 2)], 'export.jsonl')

describe('Berry raw archives', () => {
  it('uses stable chronological order and distinct IDs despite repeated dates and repeated IDs', async () => {
    const chat = await parseChat(raw([
      bot('![Leaf](https://example.invalid/private)', '2024-03-01T10:00:00Z'),
      bot('same day', '2024-03-01T10:00:00+00:00'),
      { message: 'I mentioned a photo. [Site](https://example.invalid)', is_bot: false, created_at: '2024-03-01T08:00:00Z' },
    ]))
    expect(chat.turns.map(turn => turn.name)).toEqual(['S', 'C', 'C'])
    expect(chat.turns.map(turn => turn.sourceIndex)).toEqual([2, 0, 1])
    expect(chat.turns.map(turn => turn.photos.length)).toEqual([0, 1, 0])
    expect(new Set(chat.turns.map(turn => turn.id)).size).toBe(3)
    expect(chat.experimental).toBe(true)
  })

  it.each(['2024-02-31T08:00:00Z', '2024-03-01T08:00:00', '2024-03-01', undefined])(
    'keeps original order across the whole chat for uncertain date %s', async date => {
      const chat = await parseChat(raw([
        bot('first', '2024-03-03T08:00:00Z'), bot('second', date), bot('third', '2024-03-01T08:00:00Z'),
      ]))
      expect(chat.turns.map(turn => turn.text)).toEqual(['first', 'second', 'third'])
      expect(chat.warnings.join(' ')).toMatch(/order/i)
    },
  )

  it('rejects a malformed row precisely and the string false is not treated as a boolean', async () => {
    const result = await readSource(raw([bot('kept private'), { message: 'another', is_bot: 'false' }]), { allowExperimental: true })
    expect(result.status).toBe('rejected')
    expect(result.chat).toBeUndefined()
    expect(result.issues[0]).toMatchObject({ row: 2 })
  })

  it('accepts a corroborated empty chat as preview only', async () => {
    const chat = await parseChat(raw([]))
    expect(chat.turns).toEqual([])
    expect(chat.solo).toBe(false)
    await expect(parseChat(new File(['{"chatMessages":[]}'], 'empty.json'))).rejects.toThrow()
  })

  it('fills missing speaker labels, keeps avatars outside the conversation and preserves message text', async () => {
    const msg = String.raw`example \![photo](hidden.png)`
    const chat = await parseChat(raw([bot(msg)], { character: { avatar: 'private-id' }, username: '', persona_name: '' }))
    expect(chat.turns[0]).toMatchObject({ text: msg, photos: [] })
    expect(chat.turns[0].name).toBeTruthy()
    expect(chat.profileRefs).toEqual([{ role: 'assistant', locator: 'private-id' }])
  })
})
