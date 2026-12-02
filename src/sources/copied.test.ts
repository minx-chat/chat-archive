import { describe, expect, it } from 'vitest'
import { buildTransfer, openArchive, saveArchive } from '../archive'
import { buildCopiedChat, parseCopiedText, type CopiedTurn } from './copied'

const names = { mineName: 'Rowan', characterName: 'Iris' }
const transcript = '\uFEFFRowan: Where is the map?\r\n' +
  'Display alias: A first draft.\r\n' +
  'Iris: Take the eastern path.\r\nIt winds uphill.\r\n\r\nKeep left.\r\n'
const original = new File([transcript], 'private-山.txt', { type: 'text/plain', lastModified: 300 })

describe('explicit copied chats', () => {
  it('retains unknown speakers, adjacent same-speaker messages and internal line breaks', () => {
    expect(parseCopiedText(transcript, names)).toEqual([
      { label: 'Rowan', role: 'user', text: 'Where is the map?' },
      { label: 'Display alias', role: 'other', text: 'A first draft.' },
      { label: 'Iris', role: 'assistant', text: 'Take the eastern path.\r\nIt winds uphill.\r\n\r\nKeep left.' },
    ])
    expect(parseCopiedText('Iris\nFirst.\nIris:\nNext.\nRowan: Yes!', names).map(t => [t.role, t.text]))
      .toEqual([['assistant', 'First.'], ['assistant', 'Next.'], ['user', 'Yes!']])
  })

  it('keeps unlabeled dialogue and URLs intact for review without alternating roles', () => {
    const input = 'No label\nhttps://example.org/talk\n\nNext paragraph.'
    expect(parseCopiedText(input, names)).toEqual([{ label: '', role: 'other', text: input }])
    expect(parseCopiedText('AI: Good morning.\nStranger: Hello.', names).map(t => t.role)).toEqual(['other', 'other'])
    expect(parseCopiedText('Rowan: Hello\n🌙 Guest: A third person\n@visitor: Bye', names).map(t => t.role)).toEqual(['user','other','other'])
    expect(parseCopiedText('Rowan: Hello?', { mineName: 'Rowan', characterName: 'rowan' })[0].role).toBe('other')
  })

  it('separates bracketed uncertain labels for review and preserves speaker-like lines inside fenced examples', () => {
    const text = '[User]: One\n\n[Character]: Two\nRowan: An example\n~~~\nIris: Inside the example\n~~~\nIris: Three'
    expect(parseCopiedText(text, names).map(t => [t.label, t.role, t.text])).toEqual([
      ['[User]', 'other', 'One\n'], ['[Character]', 'other', 'Two'],
      ['Rowan', 'user', 'An example\n~~~\nIris: Inside the example\n~~~'], ['Iris', 'assistant', 'Three'],
    ])
  })

  it.each([
    ['Candy.ai', 'candy-copied-text'], ['OurDream', 'ourdream-copied-text'], ['Other', 'manual-copied-text'],
  ] as const)('reopens %s with the verbatim source, corrected speakers and privacy-preserving selected text', async (provider, adapterId) => {
    const draft = parseCopiedText(transcript, names)
    const corrected: CopiedTurn = { ...draft[1], role: 'assistant', text: 'Here![Map](private-place.png)' }
    const turns = [draft[0], corrected, draft[2]]
    const chat = await buildCopiedChat({ ...names, provider, title: 'The map', turns, original, confirmedOneToOne: true })
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await original.arrayBuffer()))
    expect(chat.sourceId).toBe(Array.from(digest, b => b.toString(16).padStart(2, '0')).join(''))
    expect(chat).toMatchObject({ adapterId, ordering: 'source', solo: true })
    expect(chat.turns.map(t => [t.sourceIndex,t.name,t.sourceRole,t.role])).toEqual([
      [0,'Rowan','Rowan','user'],[1,'Iris','Display alias','assistant'],[2,'Iris','Iris','assistant'],
    ])
    expect(chat.turns[1].photos.map(p => p.locator)).toEqual(['private-place.png'])
    const reopened = await openArchive(new File([await saveArchive({ chat, originals: [original], placements: [] })], 'archive.zip'))
    expect(reopened.chat).toEqual(chat)
    expect(await reopened.originals[0].arrayBuffer()).toEqual(await original.arrayBuffer())
    const { manifest } = await buildTransfer(reopened, {
      name: 'Iris', age: 29, persona: '', title: 'The hike', recap: '',
      turnIds: [chat.turns[1].id], placementIds: [],
    })
    expect(manifest.thread.messages).toEqual([{ role: 'assistant', text: 'Here', photoIds: [] }])
    expect(JSON.stringify(manifest)).not.toMatch(/private|Display alias|first draft|Where is the map|山/i)
  })

  it('preserves an additional reviewed speaker locally and requires an eligible dialogue for Minx', async () => {
    const chat = await buildCopiedChat({ ...names, provider: 'Candy.ai', title: 'Group', turns: parseCopiedText(transcript, names), original })
    expect(chat.solo).toBe(false)
    expect(chat.turns[1]).toMatchObject({ role: 'other', name: 'Display alias' })
  })

  it('keeps repeated text as distinct positions and bounds input before preparation', async () => {
    const turns: CopiedTurn[] = [{ label: 'Iris', role: 'assistant', text: 'photo please' }, { label: 'Iris', role: 'assistant', text: 'photo please' }]
    const options = { ...names, provider: 'Other' as const, turns, title: 'Picnic' }
    const a = await buildCopiedChat(options)
    const b = await buildCopiedChat(options)
    expect(a.solo).toBe(false)
    expect((await buildCopiedChat({ ...options, confirmedOneToOne: true })).solo).toBe(true)
    expect(a.turns.map(t => t.id)).toEqual(b.turns.map(t => t.id))
    expect(new Set(a.turns.map(t => t.id)).size).toBe(2)
    expect(a.turns.every(t => t.photos.length === 0)).toBe(true)
    expect(() => parseCopiedText('a'.repeat(32 * 1024 * 1024 + 1), names)).toThrow(/32 MiB/)
  })

  it('stops enormous short-turn transcripts at the local review limit', () => {
    expect(() => parseCopiedText('Iris: x\n'.repeat(100_001), names)).toThrow(/100,000/)
  })
})
