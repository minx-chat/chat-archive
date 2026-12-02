import { describe, expect, it } from 'vitest'
import { detectFormat, parseCard, parseChat, readSource } from './index'
import berry from './fixtures/garden-berry.json?raw'
import silly from './fixtures/garden-sillytavern.jsonl?raw'
import upstream from '../../tests/fixtures/upstream/sillytavern-1.19.1-solo.jsonl?raw'
import upstreamCard from '../../tests/fixtures/upstream/sillytavern-1.19.1-fern-atlas.png?inline'
import manifest from './fixtures/fixtures.json'

const samples: Record<string, string> = {
  'garden-berry.json': berry,
  'garden-sillytavern.jsonl': silly,
  '../../../tests/fixtures/upstream/sillytavern-1.19.1-solo.jsonl': upstream,
}

describe('redistributable source examples', () => {
  for (const entry of manifest) {
    it(`matches the original bytes and expected timeline for ${entry.file}`, async () => {
      const file = new File([samples[entry.file]], entry.file)
      const format = await detectFormat(file)
      const chat = await parseChat(file)
      const experimental = entry.origin !== 'actual-export'
      expect(format).toMatchObject({ adapter: entry.adapter, experimental })
      expect(chat.experimental).toBe(experimental)
      if (experimental) expect(entry.verifiedExporterRelease).toBeNull()
      else expect(entry.verifiedExporterRelease).toBe('SillyTavern 1.19.1')
      expect(chat.sourceId).toBe(entry.sha256)
      expect(chat.solo).toBe(true)
      expect({
        turns: chat.turns.length,
        savedPhotoSlots: chat.turns.flatMap(turn => turn.photos.filter(photo => photo.variant === turn.variant)).length,
        allPhotoSlots: chat.turns.flatMap(turn => turn.photos).length,
        hidden: chat.turns.filter(turn => turn.hidden).length,
        alternatives: chat.turns.reduce((count, turn) => count + (turn.variants?.length ?? 0), 0),
      }).toEqual(entry.expected)
    })
  }

  it('opens the exporter-produced solo timeline without opting into experimental features', async () => {
    const result = await readSource(new File([upstream], 'renamed.txt'))
    expect(result.status).toBe('ok')
    expect(result.chat?.turns.map(turn => [turn.name, turn.role, turn.text])).toEqual([
      ['Fern Atlas', 'assistant', 'Would you like to see the garden plan?'],
      ['Rowan', 'user', 'Here is my sketch of the three herb beds.'],
    ])
    expect(result.chat?.turns[0]).toMatchObject({
      variant: 0, variants: ['Would you like to see the garden plan?', 'We could start with mint.'], photos: [],
    })
    expect(result.chat?.turns[1].photos).toHaveLength(1)
    expect(result.chat?.turns[1].photos[0]).toMatchObject({ kind: 'image', label: 'garden-map.png', placement: 'attachment' })
  })

  it('reads just the name and persona from the exporter-produced companion card', async () => {
    const card = manifest.find(entry => entry.origin === 'actual-export')!.companionCard!
    const prefix = 'data:image/png;base64,'
    expect(upstreamCard.startsWith(prefix)).toBe(true)
    const bytes = Uint8Array.from(atob(upstreamCard.slice(prefix.length)), ch => ch.charCodeAt(0))
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    expect(Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')).toBe(card.sha256)
    const file = new File([bytes], 'renamed.bin')
    expect((await detectFormat(file)).kind).toBe('card')
    expect(await parseCard(file)).toEqual(card.expected)
    await expect(parseChat(file)).rejects.toThrow(/PNG/i)
  })
})
