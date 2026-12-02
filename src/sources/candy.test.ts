import { describe, expect, it } from 'vitest'
import upstream from '../../tests/fixtures/candy/candy_chat__Juniper__start-2026-07-11__export-2026-08-11.txt?raw'
import { isCandyExport, parseCandy } from './candy'
import { detectFormat, readSource } from './index'
import { outgoingText } from '../archive/transfer'

const filename = 'candy_chat__Juniper__start-2026-07-11__export-2026-08-11.txt'
const digest = '3dc5789b6863c7cd0f995412308c455ad487db5e31c8af45084c7bd9917099f3'
function parse(text: string, name = filename) {
  return parseCandy(text, new File([text], name), digest)
}

describe('Candy.ai Turbo Stream Capture TXT v1.9.2', () => {
  it('opens the exact TXT downloaded from the upstream writer on a synthetic chat page', async () => {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(upstream))
    expect(Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')).toBe(digest)
    expect(isCandyExport(upstream, filename)).toBe(true)
    const chat = parse(upstream)
    expect(chat).toMatchObject({ title: 'Juniper', adapterId: 'candy-turbo-text', sourceId: digest, ordering: 'source', solo: true, experimental: true })
    expect(chat.turns.map(turn => [turn.role, turn.text])).toEqual([
      ['user', 'Which postcard should go in the album?'],
      ['assistant', 'The harbor postcard belongs on the first page.\n\nLook for the little green boat.'],
      ['user', 'Is there a film from the workshop too?'],
      ['assistant', 'A short film of the printmaker setting the type.'],
    ])
    expect(chat.turns.map(turn => turn.sourceIndex)).toEqual([0, 1, 2, 3])
    expect(chat.turns.every(turn => turn.time === undefined)).toBe(true)
    expect(chat.turns[1].photos).toMatchObject([{ label: 'Image', kind: 'image', locator: 'https://media.example.invalid/postcards/harbor.png' }])
    expect(chat.turns[3].photos).toEqual([])
    expect(chat.turns[3].attachments).toMatchObject([{ kind: 'file', label: 'Locked Video: 0:30: 12 tk' }])
    expect(chat.turns.map(outgoingText)).toEqual(chat.turns.map(turn => turn.text))
  })

  it('requires the filename and a matching first label, preserving renamed TXT for the copied-chat route', () => {
    expect(isCandyExport(upstream, 'my-transcript.txt')).toBe(false)
    expect(isCandyExport('Ordinary text', filename)).toBe(false)
    expect(isCandyExport('Zoe: A different export', filename)).toBe(false)
    expect(isCandyExport('You: hello\u0000binary', filename)).toBe(false)
    expect(isCandyExport('You: yes', filename.replace('07-11', '35-14'))).toBe(false)
    expect(isCandyExport('You: yes', filename.replace('2026-07-11', 'unknown-start'))).toBe(true)
    expect(() => parse('ordinary prose')).toThrow(expect.objectContaining({ code: 'candy-format' }))
  })

  it('bounds repeated paragraph separators before producing an oversized timeline', () => {
    expect(() => parse('You: one' + '\n\nx'.repeat(100_000))).toThrow(/100,000 paragraphs/)
  })

  it('opens from the regular local-file reader only after experimental preview is selected', async () => {
    const file = new File([upstream], filename)
    expect(await detectFormat(file)).toMatchObject({ kind: 'chat', adapter: 'candy-turbo-text', experimental: true })
    const initial = await readSource(file)
    expect(initial.status).toBe('needs-review')
    expect(initial.chat).toBeUndefined()
    const opened = await readSource(file, { allowExperimental: true })
    expect(opened.chat).toMatchObject({ adapterId: 'candy-turbo-text', sourceId: digest, solo: true })
    expect(opened.chat?.turns).toHaveLength(4)
  })

  it('keeps source media occurrence order and never exposes trailing source locators as dialogue', () => {
    const chat = parse('You: hello\n\nJuniper: ![a sketch](drawing.png)\n\n[Image: /asset/2]\n\n[Image: /asset/2]\n\n[Audio: /clip]\n\n[Video (AV1): /movie]\n\n[Video (H264): /other]\n\n[Video: /final]')
    const turn = chat.turns[1]
    expect(turn.photos.map(row => [row.kind, row.locator])).toEqual([['image', 'drawing.png'], ['image', '/asset/2'], ['image', '/asset/2']])
    expect(new Set(turn.photos.map(row => row.id)).size).toBe(3)
    expect(turn.attachments?.map(row => [row.kind, row.locator])).toEqual([['audio', '/clip'], ['video', '/movie'], ['video', '/other'], ['video', '/final']])
    expect(outgoingText(turn)).toBe('')
  })

  it('retains ordinary paragraphs, inline label-like text and original message order', () => {
    const chat = parse('\uFEFFJuniper: First line\r\nYou: quoted on the next line\r\n\r\n[Image: /illustration]\r\n\r\nA literal marker was quoted above.\r\n\r\nObservation: keep this paragraph.\r\n\r\nYou: Yes')
    expect(chat.turns.map(turn => turn.name)).toEqual(['Juniper', 'You'])
    expect(chat.turns[0].text).toBe('First line\nYou: quoted on the next line\n\n[Image: /illustration]\n\nA literal marker was quoted above.\n\nObservation: keep this paragraph.')
    expect(chat.turns[0].photos).toEqual([])
    expect(chat.solo).toBe(false)
  })

  it('keeps group speakers and debug aliases distinct and prevents solo continuation', () => {
    const group = parse('You: hello\n\nJuniper [j.png]: one\n\nCedar [c.png]: two', filename.replace('Juniper', 'Juniper_Cedar'))
    expect(group.turns.map(turn => turn.name)).toEqual(['You', 'Juniper', 'Cedar'])
    expect(group.solo).toBe(false)
    expect(parse('You: hi\n\nJuniper [first.png]: one\n\nJuniper [second.png]: two').solo).toBe(false)
    expect(parse('You: hi\n\nAssistant 1: hello', filename.replace('Juniper', 'Unknown_Assistant')).solo).toBe(false)
  })
})
