import { describe, expect, it } from 'vitest'
import { activePlacements, buildTransfer, outgoingText, type Session, type Selection, type Placement } from './index'

const session: Session = {
  originals: [], placements: [], chat: { title: 'private-title', source: 'private-file', warnings: [], solo: true, turns: [
    { id: 't1', name: 'A', role: 'user', text: 'public https://example.org', photos: [] },
    { id: 't2', name: 'B', role: 'assistant', text: 'old private reply', variant: 1,
      variants: ['old private reply', 'Look ![x](private-locator) here'],
      photos: [{ id: 'ref', variant: 1, label: 'x', placement: 'inline', locator: 'private-locator', start: 5, end: 26 }] },
    { id: 't3', name: 'B', role: 'assistant', text: 'hidden private message', hidden: true, photos: [] },
  ] },
}
const selection: Selection = { name: 'Rowan', age: 24, persona: '', title: 'The trip', recap: '', turnIds: ['t2', 't1'], placementIds: [] }

describe('reviewed projection', () => {
  it('uses conversation order and the chosen reply and removes its exact inline token even without a photo', async () => {
    const {manifest, assets} = await buildTransfer(session, selection)
    expect(manifest.thread.messages).toEqual([
      { role: 'user', text: 'public https://example.org', photoIds: [] },
      { role: 'assistant', text: 'Look  here', photoIds: [] },
    ])
    expect(JSON.stringify(manifest)).not.toContain('private')
    expect(assets.size).toBe(0)
  })

  it('requires re-review if a saved span disagrees with its inline syntax', () => {
    const turn = session.chat.turns[1]
    expect(() => outgoingText({ ...turn, photos: [{ ...turn.photos[0], end: 25 }] })).toThrow(/inline/i)
  })

  it('holds back unresolved image markup containing a known source location but preserves a participant’s ordinary link', () => {
    const [original] = session.chat.turns
    const url = 'https://example.org/private-photo?token=secret'
    const photos = [{ id: 'r', label: 'Old photo', locator: url }]
    expect(() => outgoingText({ ...original, photos, text: '<img src="' + url + '">' })).toThrow(/image|inline|photo/i)
    const ordinary = 'My link is [this page](' + url + ')'
    expect(outgoingText({ ...original, photos, text: ordinary })).toBe(ordinary)
  })

  it('does not prepare a manually placed photo attached to a different alternate', async () => {
    const withPhoto = { ...session, placements: [{ id: 'a', turnId: 't2', variant: 0, ordinal: 0, file: new File(['private'], 'secret.png') }] }
    await expect(buildTransfer(withPhoto, { ...selection, placementIds: ['a'] })).rejects.toThrow(/reply|selection/i)
    expect((await buildTransfer(withPhoto, selection)).assets.size).toBe(0)
  })

  it('prevents selecting an unresolved group or hidden turn', async () => {
    await expect(buildTransfer({ ...session, chat: { ...session.chat, solo: false } }, selection)).rejects.toThrow()
    await expect(buildTransfer(session, { ...selection, turnIds: ['t3'] })).rejects.toThrow()
  })

  it('requires the solo flag and recorded speaker names to agree', async () => {
    const otherCharacter = { ...session.chat.turns[1], id: 'extra-speaker', name: 'Someone else' }
    const merged = { ...session, chat: { ...session.chat, turns: [...session.chat.turns, otherCharacter] } }
    await expect(buildTransfer(merged, { ...selection, turnIds: ['t2', 'extra-speaker'] })).rejects.toThrow(/speaker|one.to.one/i)
  })

  it('orders source repairs before manual photos and leaves inactive gallery choices out', () => {
    const turn = { ...session.chat.turns[1], photos: [
      { id: 'b', label: 'B', variant: 1 }, { id: 'c', label: 'C', variant: 1, selected: false },
      { id: 'a', label: 'A', variant: 1 },
    ] }
    const file = new File([], 'same.png')
    const source = (refId: string): Placement => ({ id: 'slot-' + refId, refId, variant: 1, turnId: turn.id, ordinal: 0, file })
    const manual = (ordinal: number): Placement => ({ id: 'm' + ordinal, variant: 1, turnId: turn.id, ordinal, file })
    const slots = [manual(7), source('a'), source('c'), manual(2), source('b'), { ...manual(4), variant: 0 }]
    expect(activePlacements(turn, slots).map(slot => slot.id)).toEqual(['slot-b', 'slot-a', 'm2', 'm7'])
  })
})
