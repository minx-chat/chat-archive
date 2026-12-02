import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { openArchive, saveArchive, type Session } from './index'
import type { Chat } from '../sources/types'

// The digest covers the UTF-8 BOM, accented character, CRLFs and final newline.
const original = new File(['\uFEFFYou: Café\r\nIris: One more walk?\r\n'], 'copy.txt', { type: 'text/plain' })
const sha256 = 'ebf4b52c70fb7347ca8d07fe16097b69de859a153789412471b3039da598ea5e'
const newAdapters = ['candy-turbo-text', 'ourdream-generdio-txt', 'candy-copied-text', 'ourdream-copied-text', 'manual-copied-text'] as const

function session(adapterId?: Chat['adapterId']): Session {
  return {
    chat: {
      title: 'Walk', source: 'Test transcript', sourceId: sha256, ...(adapterId && { adapterId }), adapterVersion: '1',
      warnings: [], solo: false, turns: [
        { id: 'row-1', name: 'You', role: 'user', sourceRole: 'User', text: 'Café', photos: [] },
        { id: 'row-2', name: 'Iris', role: 'assistant', sourceRole: 'Character', text: 'One more walk?', photos: [] },
      ],
    },
    originals: [original], placements: [],
  }
}

describe('portable source provenance', () => {
  it.each(newAdapters)('keeps %s and its exact original bytes through save and reopen', async adapterId => {
    const input = session(adapterId)
    const archive = await saveArchive(input)
    const entries = unzipSync(new Uint8Array(await archive.arrayBuffer()))
    const manifest = JSON.parse(strFromU8(entries['manifest.json']))
    expect(manifest.originals[0].sha256).toBe(sha256)
    expect(entries[manifest.originals[0].path]).toEqual(new Uint8Array(await original.arrayBuffer()))
    const reopened = await openArchive(new File([archive], 'copy.chatarchive.zip'))
    expect(reopened.chat).toEqual(input.chat)
    expect(new Uint8Array(await reopened.originals[0].arrayBuffer())).toEqual(new Uint8Array(await original.arrayBuffer()))
  })

  it('rejects a mismatched source digest even when original inventory checksums are correct', async () => {
    const input = session('manual-copied-text')
    const archive = await saveArchive(input)
    const entries = unzipSync(new Uint8Array(await archive.arrayBuffer()))
    const manifest = JSON.parse(strFromU8(entries['manifest.json']))
    manifest.chat.sourceId = '0'.repeat(64)
    entries['manifest.json'] = strToU8(JSON.stringify(manifest))
    await expect(openArchive(new File([new Uint8Array(zipSync(entries))], 'mismatch.zip'))).rejects.toThrow(/source.*original|original.*source/i)
    await expect(saveArchive({ ...input, originals: [new File(['different text'], original.name)] })).rejects.toThrow(/source.*original|original.*source/i)
  })

  it('rejects an unknown adapter or a named adapter without a source digest', async () => {
    const archive = await saveArchive(session())
    const entries = unzipSync(new Uint8Array(await archive.arrayBuffer()))
    const manifest = JSON.parse(strFromU8(entries['manifest.json']))
    for (const fields of [{ adapterId: 'unknown-reader', sourceId: sha256 }, { adapterId: 'candy-turbo-text' }]) {
      delete manifest.chat.sourceId
      Object.assign(manifest.chat, fields)
      entries['manifest.json'] = strToU8(JSON.stringify(manifest))
      await expect(openArchive(new File([new Uint8Array(zipSync(entries))], 'invalid.zip'))).rejects.toThrow(/adapter|source/i)
    }
  })

  it('still opens v1 archives without adapter metadata', async () => {
    const legacy = session()
    legacy.chat.sourceId = 'older-source-identifier'
    const reopened = await openArchive(new File([await saveArchive(legacy)], 'legacy.zip'))
    expect(reopened.chat).toEqual(legacy.chat)
  })
})
