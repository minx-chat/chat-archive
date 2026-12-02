import { strFromU8, unzipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeCandyArchive } from '../../extension/package'
import { buildTransfer, openArchive } from './index'

const pixel = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMw8Uv9DwADiAHnsXMfbQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0))
const png = new Blob([pixel], { type: 'image/png' })
const machineUrl = 'https://cdn.candy.ai/synthetic-test/photo/internal-id?signature=PRIVATE_ASSET_TOKEN'
const authoredLink = 'https://example.invalid/walking-notes'
const authored = '  A line I wrote. 🌿\n[Walking notes](' + authoredLink + ')\n<i>Keep these words.</i>\t'

const network = vi.fn(() => { throw new Error('Unexpected network access') })
beforeEach(() => {
  network.mockClear()
  vi.stubGlobal('fetch', network)
})
afterEach(() => {
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
})

describe('Candy extension portable archive', () => {
  it('reopens authored dialogue in order, restores repeated placements and excludes transport metadata', async () => {
    const capture = {
      title: 'Weekend walks', accountTrackingPayload: 'PRIVATE_ACCOUNT_METADATA',
      turns: [
        { role: 'user' as const, name: 'Rowan', text: authored, photos: [] },
        { role: 'assistant' as const, name: 'Iris', text: 'By the old bridge.', photos: [
          { url: machineUrl, signedAttachmentHeader: 'PRIVATE_ATTACHMENT_METADATA' },
        ], providerInternalRecord: 'PRIVATE_TURN_METADATA' },
        { role: 'assistant' as const, name: 'Iris', text: '', photos: [{ url: machineUrl }] },
        { role: 'user' as const, name: 'Rowan', text: 'Another walk tomorrow.', photos: [{ url: null }] },
      ],
    }
    const readPhoto = vi.fn(async () => png)
    const result = await makeCandyArchive(capture, readPhoto)
    expect(result).toMatchObject({ messageCount: 4, photoCount: 2, missingCount: 1 })
    expect(readPhoto.mock.calls).toEqual([[machineUrl]])

    const entries = unzipSync(new Uint8Array(await result.blob.arrayBuffer()))
    const originals = Object.keys(entries).filter(name => name.startsWith('originals/'))
    const media = Object.keys(entries).filter(name => name.startsWith('media/'))
    expect(originals).toHaveLength(1)
    expect(media).toHaveLength(1)
    expect(entries[media[0]]).toEqual(pixel)
    for (const part of [entries['manifest.json'], entries[originals[0]]]) {
      const text = strFromU8(part)
      expect(text).toContain('By the old bridge.')
      expect(text).toContain(authoredLink)
      for (const transportField of [machineUrl, 'PRIVATE_ASSET_TOKEN', 'accountTrackingPayload', 'PRIVATE_ACCOUNT_METADATA',
        'signedAttachmentHeader', 'PRIVATE_ATTACHMENT_METADATA', 'providerInternalRecord', 'PRIVATE_TURN_METADATA']) {
        expect(text).not.toContain(transportField)
      }
    }
    const session = await openArchive(new File([result.blob], 'saved.chatarchive.zip'))
    expect(session.chat.title).toBe(capture.title)
    expect(session.chat.turns.map(turn => [turn.role, turn.name, turn.text])).toEqual([
      ['user', 'Rowan', authored], ['assistant', 'Iris', 'By the old bridge.'],
      ['assistant', 'Iris', ''], ['user', 'Rowan', 'Another walk tomorrow.'],
    ])
    expect(session.chat.turns.map(turn => turn.photos.length)).toEqual([0, 1, 1, 1])
    expect(new Set(session.placements.map(slot => slot.id)).size).toBe(2)
    expect(session.placements.map(slot => [slot.turnId, slot.refId])).toEqual(
      session.chat.turns.slice(1, 3).map(turn => [turn.id, turn.photos[0].id]),
    )
    const transfer = await buildTransfer(session, {
      name: 'Iris', age: 24, title: 'Selected walks', persona: '', recap: '',
      turnIds: session.chat.turns.slice(0, 2).map(turn => turn.id), placementIds: [],
    })
    expect(transfer.manifest.thread.messages).toEqual([
      { role: 'user', text: authored, photoIds: [] }, { role: 'assistant', text: 'By the old bridge.', photoIds: [] },
    ])
    expect(transfer.assets.size).toBe(0)
  })

  it('leaves unavailable, failed, unsupported and oversized pictures as independent gaps', async () => {
    const urls = ['missing', 'failed', 'vector', 'large', 'kept'].map(key => 'https://cdn.candy.ai/synthetic-test/' + key)
    const tooLarge = new Blob([pixel, new Uint8Array(16 * 1024 * 1024)], { type: 'image/png' })
    const readPhoto = vi.fn(async (url: string) => {
      if (url === urls[0]) return null
      if (url === urls[1]) throw new Error('No access: PRIVATE_TRANSPORT_ERROR')
      if (url === urls[2]) return new Blob(['<svg/>'], { type: 'image/svg+xml' })
      if (url === urls[3]) return tooLarge
      return png
    })
    const result = await makeCandyArchive({ title: 'Trail pictures', turns: [
      { role: 'user', name: 'Rowan', text: 'How was it?', photos: [] },
      { role: 'assistant', name: 'Iris', text: 'Five views.', photos: urls.map(url => ({ url })) },
    ] }, readPhoto)
    expect(result).toMatchObject({ messageCount: 2, photoCount: 1, missingCount: 4 })
    const reopened = await openArchive(new File([result.blob], 'repaired.chatarchive.zip'))
    const turn = reopened.chat.turns[1]
    expect(new Set(turn.photos.map(ref => ref.id)).size).toBe(5)
    expect(reopened.placements).toHaveLength(1)
    expect(reopened.placements[0]).toMatchObject({ turnId: turn.id, refId: turn.photos[4].id })
    expect(JSON.stringify(reopened.chat)).not.toContain('PRIVATE_TRANSPORT_ERROR')
    expect(await reopened.originals[0].text()).not.toContain('cdn.candy.ai/synthetic-test')
  })

  it('rejects more than 5,000 turns before loading pictures', async () => {
    const user = { role: 'user' as const, name: 'Rowan', text: 'Hello', photos: [] }
    const reply = { role: 'assistant' as const, name: 'Iris', text: 'Hi', photos: [] }
    const turns = Array.from({ length: 5000 }, (_, i) => i % 2 ? reply : user)
    const more = { ...user, photos: [{ url: machineUrl }] }
    const readPhoto = vi.fn(async () => png)
    await expect(makeCandyArchive({ title: 'Large', turns: [more, ...turns] }, readPhoto)).rejects.toThrow()
    expect(readPhoto).not.toHaveBeenCalled()
    expect((await makeCandyArchive({ title: 'At the limit', turns }, readPhoto)).messageCount).toBe(5000)
  })

  it('counts repeated pictures toward the 1,000-placement limit before reading their shared URL', async () => {
    const photos = Array.from({ length: 1001 }, () => ({ url: machineUrl }))
    const readPhoto = vi.fn(async () => png)
    await expect(makeCandyArchive({ title: 'Too many views', turns: [
      { role: 'user', name: 'Rowan', text: 'Let me see.', photos: [] },
      { role: 'assistant', name: 'Iris', text: 'Trail pictures.', photos },
    ] }, readPhoto)).rejects.toThrow()
    expect(readPhoto).not.toHaveBeenCalled()
  })

  it('keeps a gap when a previously inspected photo becomes unreadable', async () => {
    class Unavailable extends Blob {
      private reads = 0
      override async arrayBuffer(): Promise<ArrayBuffer> {
        if (++this.reads === 2) throw new Error('The local file disconnected.')
        return super.arrayBuffer()
      }
    }
    const result = await makeCandyArchive({ title: 'One picture', turns: [
      { role: 'assistant', name: 'Iris', text: 'Here.', photos: [{ url: machineUrl }] },
    ] }, async () => new Unavailable([pixel]))
    expect(result).toMatchObject({ missingCount: 1, photoCount: 0 })
  })

  it('keeps a source-marked group local when all displayed speakers appear to be one pair', async () => {
    const capture = { title: 'Group gathering', solo: false, turns: [
      { role: 'user' as const, name: 'Rowan', text: 'Welcome.', photos: [] },
      { role: 'assistant' as const, name: 'Character', text: 'Hello.', photos: [] },
    ] }
    const result = await makeCandyArchive(capture, async () => null)
    const session = await openArchive(new File([result.blob], 'group.chatarchive.zip'))
    expect(session.chat.solo).toBe(false)
    const source = JSON.parse(await session.originals[0].text())
    expect(Object.keys(source).sort()).toEqual(['title', 'turns'])
    expect(source.turns).toEqual([
      { role: 'user', name: 'Rowan', text: 'Welcome.', photoCount: 0 },
      { role: 'assistant', name: 'Character', text: 'Hello.', photoCount: 0 },
    ])
    await expect(buildTransfer(session, {
      name: 'Iris', age: 24, title: 'Group gathering', persona: '', recap: '',
      turnIds: session.chat.turns.map(turn => turn.id), placementIds: [],
    })).rejects.toThrow(/one-to-one/)
  })
})
