import { describe, it, expect } from 'vitest'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { compareArchive, openArchive, saveArchive, saveArchiveTo, type Session } from './index'

const pixel = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMw8Uv9DwADiAHnsXMfbQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0))
const original = new File(['unknown data\r\n'], '雪.jsonl', { type: 'application/json', lastModified: 123 })
const photo = new File([pixel], 'a.png', { type: 'image/png', lastModified: 456 })
const session: Session = {
  chat: {
    source: 'example', title: 'Note', warnings: [], solo: true, turns: [
      { id: 't1', role: 'user', name: 'Alex', text: 'Ready', photos: [] },
      { id: 't2', role: 'assistant', name: 'Rowan', text: 'Ready', variant: 0, variants: ['Ready', 'Yes'],
        photos: [{ id: 'r1', label: 'Picture', variant: 0 }, { id: 'r2', label: 'Gap', variant: 1 }] },
    ],
  },
  originals: [original], card: { name: 'Rowan', persona: 'Mapmaker' }, placements: [
    { id: 'a1', turnId: 't2', refId: 'r1', variant: 0, ordinal: 0, file: photo },
    { id: 'a2', turnId: 't2', variant: 1, ordinal: 0, file: photo },
  ],
}

describe('portable archive', () => {
  it('reopens original bytes, selected reply, unresolved references and independent placements', async () => {
    const blob = await saveArchive(session)
    const reopened = await openArchive(new File([blob], 'portable.chatarchive.zip'))
    expect(reopened.chat).toEqual(session.chat)
    expect(reopened.card).toEqual(session.card)
    expect(reopened.originals[0].name).toBe('雪.jsonl')
    expect(await reopened.originals[0].text()).toBe('unknown data\r\n')
    expect(reopened.originals[0].lastModified).toBe(123)
    expect(reopened.placements.map(({file, ...slot}) => slot)).toEqual(session.placements.map(({file, ...slot}) => slot))
    expect(new Uint8Array(await reopened.placements[1].file.arrayBuffer())).toEqual(pixel)
    expect(Object.keys(unzipSync(new Uint8Array(await blob.arrayBuffer()))).filter(p => p.startsWith('media/'))).toHaveLength(1)
  })

  it('detects altered original bytes even when their size is unchanged', async () => {
    const entries = unzipSync(new Uint8Array(await (await saveArchive(session)).arrayBuffer()))
    entries[Object.keys(entries).find(key => key.startsWith('originals/'))!] = strToU8('altered data\r\n')
    const damaged = new File([new Uint8Array(zipSync(entries))], 'damaged.zip')
    await expect(openArchive(damaged)).rejects.toThrow(/integrity|hash/i)
  })

  it('shares the verified file object when identical bytes and file metadata recur in the timeline', async () => {
    const reopened = await openArchive(new File([await saveArchive(session)], 'archive.zip'))
    expect(reopened.placements[0].file).toBe(reopened.placements[1].file)
  })

  it('rejects non-string archive media enums', async () => {
    const entries = unzipSync(new Uint8Array(await (await saveArchive(session)).arrayBuffer()))
    const manifest = JSON.parse(new TextDecoder().decode(entries['manifest.json']))
    manifest.chat.turns[1].photos[0].placement = ['inline']
    entries['manifest.json'] = strToU8(JSON.stringify(manifest))
    await expect(openArchive(new File([new Uint8Array(zipSync(entries))], 'bad.zip'))).rejects.toThrow()
  })

  it('rejects moving a reference to an identically worded but unrelated turn', async () => {
    const wrong = { ...session, placements: [{ ...session.placements[0], turnId: 't1', variant: undefined }] }
    await expect(saveArchive(wrong)).rejects.toThrow(/reference|slot/i)
  })

  it('compares a streamed archive against the open session, including order, slots and original bytes', async () => {
    const chunks: Blob[] = []
    const sink = new WritableStream<Uint8Array>({ write(bytes) { chunks.push(new Blob([new Uint8Array(bytes)])) } })
    await saveArchiveTo(session, sink)
    const reopened = await openArchive(new File(chunks, 'checked.chatarchive.zip'))
    expect(await compareArchive(session, reopened)).toBe(true)
    const changed = { ...reopened, chat: { ...reopened.chat, turns: reopened.chat.turns.slice().reverse() } }
    expect(await compareArchive(session, changed)).toBe(false)
    const changedFile = new File(['unknown DATA\r\n'], '雪.jsonl', { type: original.type, lastModified: 123 })
    expect(await compareArchive(session, { ...reopened, originals: [changedFile] })).toBe(false)
  })
})
