import { describe, expect, it } from 'vitest'
import fixture from '../../tests/fixtures/ourdream/ourdream_chat_export.txt?raw'
import { validateChat } from '../archive/transcript'
import { sourceHash } from './bytes'
import { isOurDreamExport, parseOurDream } from './ourdream'

const filename = 'ourdream_chat_export.txt'
const fixtureHash = '42977670a133ad3837d12d276d2d5b92961372f3abf2c806a2e900956b08bb41'
const parse = (text: string, name = filename) => parseOurDream(text, new File([text], name), fixtureHash)

describe('OurDream Chat Exporter 1.0 TXT', () => {
  it('reads the unchanged exporter’s offline download in paragraph order', async () => {
    const chat = parse(fixture)
    expect(await sourceHash(new TextEncoder().encode(fixture))).toBe(fixtureHash)
    expect(isOurDreamExport(fixture, filename)).toBe(true)
    expect(isOurDreamExport(fixture, 'My map.txt')).toBe(true)
    expect(chat.turns.map(({ role, sourceRole, name, text }) => [role, sourceRole, name, text])).toEqual([
      ['user', 'User', 'You', 'Shall we mark the footbridge on the map?'],
      ['assistant', 'Narrative', 'Character', '[Narrative]: A pencil rests beside the compass.'],
      ['assistant', 'Character', 'Character', 'Yes. Use the dotted line for the footpath.'],
      ['assistant', 'Inner Dialogue', 'Character', '[Inner Dialogue]: I should label the eastern bank.'],
      ['user', 'User', 'You', "I'll bring a photo of the bridge tomorrow."],
    ])
    expect(chat.turns.every(turn => turn.photos.length === 0 && turn.time === undefined)).toBe(true)
    expect(chat).toMatchObject({ source: 'OurDream Chat Exporter TXT', ordering: 'source', solo: false, experimental: true })
    expect(chat.warnings.join(' ')).toMatch(/paragraph/i)
    expect(() => validateChat(chat)).not.toThrow()
  })

  it('requires a leading role and supporting evidence for a renamed file', () => {
    expect(isOurDreamExport('[User]: Hello', filename)).toBe(true)
    expect(isOurDreamExport('[User]: Hello', 'ourdream_chat_export (2).txt')).toBe(true)
    expect(isOurDreamExport('[User]: Hello', 'ordinary.txt')).toBe(false)
    expect(isOurDreamExport('[User]: Hello\n\n[Character]: Hi', 'ordinary.txt')).toBe(false)
    expect(isOurDreamExport('Please read\n\n' + fixture, filename)).toBe(false)
    expect(isOurDreamExport('{"name":"Quinn","description":"A mapmaker"}', filename)).toBe(false)
    expect(isOurDreamExport('[Character]: x\n\n[User]: x', 'card.json')).toBe(false)
    expect(isOurDreamExport('[User]: Hello\0', filename)).toBe(false)
  })

  it('preserves multiline and repeated text without treating prose or URLs as photos', () => {
    const body = 'One\r\n[Character]: quoted\r\n\r\nMore\r\n![map](https://example.invalid/map.png)'
    const input = '[User]: ' + body + '\r\n\r\n[Character]: Again\r\n\r\n[Character]: Again\r\n\r\n[Inner Dialogue]:No space'
    const { turns } = parse(input, 'Maps.txt')
    expect(turns.map(turn => turn.text)).toEqual([body, 'Again', 'Again', '[Inner Dialogue]:No space'])
    expect(turns.map(turn => turn.sourceIndex)).toEqual([0, 1, 2, 3])
    expect(new Set(turns.map(turn => turn.id)).size).toBe(4)
    expect(parse(input).turns.map(turn => turn.id)).toEqual(turns.map(turn => turn.id))
    expect(turns.every(turn => turn.photos.length === 0)).toBe(true)
  })

  it('reports unsupported input and excessive paragraph counts without silently truncating', () => {
    expect(() => parse('User: Test')).toThrow(/role|label/i)
    expect(() => parse('[Character]: a\0b')).toThrow(/text/i)
    expect(() => parse('[User]: x\n\n'.repeat(100_001))).toThrow(/100,000/)
  })
})
