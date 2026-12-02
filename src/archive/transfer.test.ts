import { describe, expect, it } from 'vitest'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { openTransfer, saveTransfer, type Transfer } from './index'

const textManifest: Transfer = {
  format: 'minx.chat/import',
  version: 1,
  character: { name: 'Rowan', age: 24, persona: 'Mapmaker' },
  thread: { title: 'The pass', messages: [{ role: 'assistant', text: 'Ready?', photoIds: [] }] },
  recap: '',
  photos: [],
}

function bundle(manifest: unknown, extras: Record<string, Uint8Array> = {}) {
  const bytes = zipSync({ 'import.json': strToU8(JSON.stringify(manifest)), ...extras })
  return new File([new Uint8Array(bytes)], 'selected-chat.minx.zip')
}

describe('selected transfer contract', () => {
  it('preserves exact reviewed dialogue and includes only the allowlisted manifest', async () => {
    const blob = await saveTransfer({ manifest: textManifest, assets: new Map() })
    const contents = unzipSync(new Uint8Array(await blob.arrayBuffer()))
    expect(Object.keys(contents)).toEqual(['import.json'])
    expect(JSON.parse(strFromU8(contents['import.json']))).toEqual(textManifest)
    expect((await openTransfer(new File([blob], 'selected-chat.minx.zip'))).manifest).toEqual(textManifest)
  })

  it.each([
    { ...textManifest, sourceFilename: 'sensitive.json' },
    { ...textManifest, character: { ...textManifest.character, systemPrompt: 'private' } },
    { ...textManifest, character: { ...textManifest.character, age: 19 } },
    { ...textManifest, thread: { title: 'Test', messages: [{ role: 'user', text: '', photoIds: [] }] } },
    { ...textManifest, thread: { title: 'Test', messages: [{ role: 'user', text: 'Yes', photoIds: ['p1'] }] } },
  ])('rejects a malformed external transfer', async manifest => {
    await expect(openTransfer(bundle(manifest))).rejects.toThrow()
  })

  it('counts repeated physical bytes once per placement when applying the transfer budget', async () => {
    const sha256 = 'a'.repeat(64)
    const photos = Array.from({ length: 9 }, (_, i) => ({
      id: 'p' + (i + 1), bytes: 8 * 1024 * 1024, sha256, mime: 'image/jpeg',
    }))
    const messages = [{ role: 'assistant', text: '', photoIds: photos.map(p => p.id) }]
    const manifest = { ...textManifest, photos, thread: { title: 'Photo album', messages } }
    await expect(openTransfer(bundle(manifest))).rejects.toThrow(/64 MiB/)
  })
})
