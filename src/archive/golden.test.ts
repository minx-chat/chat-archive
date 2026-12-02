import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { openArchive, openTransfer, saveArchive, saveTransfer } from './index'
import portableUrl from './fixtures/portable-v1.chatarchive.zip?url&inline'
import selectedUrl from './fixtures/selected-v1.minx.zip?url&inline'
import checksums from './fixtures/SHA256SUMS?raw'

const fixtures = [
  { name: 'portable-v1.chatarchive.zip', url: portableUrl },
  { name: 'selected-v1.minx.zip', url: selectedUrl },
] as const

function openFixture(sample: typeof fixtures[number]) {
  const encoded = sample.url.match(/^data:[^,]*;base64,(.*)$/u)
  if (!encoded) throw new Error('Expected an embedded golden ZIP.')
  return new File([Uint8Array.from(atob(encoded[1]), character => character.charCodeAt(0))], sample.name)
}

async function logicalContents(zip: Blob, manifestName: string) {
  const entries = unzipSync(new Uint8Array(await zip.arrayBuffer()))
  const manifest = JSON.parse(strFromU8(entries[manifestName]))
  delete entries[manifestName]
  return { manifest, entries }
}

describe('independently encoded format-v1 fixtures', () => {
  it('matches the published ZIP digests', async () => {
    const sums = checksums.trim().split(/\r?\n/u)
    expect(sums).toHaveLength(2)
    for (const [index, sample] of fixtures.entries()) {
      const hash = await crypto.subtle.digest('SHA-256', await openFixture(sample).arrayBuffer())
      const hex = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
      expect(sums[index]).toBe(hex + '  ' + sample.name)
    }
  })

  it('preserves the alternate, missing reference, manual photo and original when reopened', async () => {
    const input = openFixture(fixtures[0])
    const session = await openArchive(input)
    expect(session.chat.turns[1].variants?.[1]).toBe('PRIVATE-ALTERNATE')
    expect(session.chat.turns[1].photos[1].id).toBe('ref-gap')
    expect(session.chat.turns[2].hidden).toBe(true)
    expect(session.placements.map(slot => [slot.id, slot.turnId, slot.refId, slot.variant])).toEqual([
      ['slot-manual', 'turn-1', undefined, undefined],
      ['slot-map', 'turn-2', 'ref-map', 0],
    ])
    expect(session.originals[0].name).toBe('PRIVATE-山.jsonl')
    expect(await session.originals[0].text()).toContain('\r\n')
    expect(await logicalContents(await saveArchive(session), 'manifest.json')).toEqual(await logicalContents(input, 'manifest.json'))
  })

  it('restores a mixed and a photo-only message while sharing one physical image', async () => {
    const input = openFixture(fixtures[1])
    const reviewed = await openTransfer(input)
    expect(reviewed.manifest.character).toEqual({ name: 'Mara', age: 24, persona: 'Draws maps.' })
    expect(reviewed.manifest.thread.messages).toEqual([
      { role: 'user', text: 'I found the trail.', photoIds: ['p1'] },
      { role: 'assistant', text: '', photoIds: ['p2'] },
    ])
    const photos = reviewed.manifest.photos
    expect(photos.map(photo => photo.id)).toEqual(['p1', 'p2'])
    expect(photos[1].sha256).toBe(photos[0].sha256)
    expect([...reviewed.assets.keys()]).toEqual([photos[0].sha256])
    expect(await input.text()).not.toContain('PRIVATE-')
    expect(await logicalContents(await saveTransfer(reviewed), 'import.json')).toEqual(await logicalContents(input, 'import.json'))
  })
})
