import { SourceError } from './bytes'
import { mediaRefs } from './media'
import type { Chat, PhotoRef, Turn } from './types'

// Turbo Stream Capture v1.9.2 writes no identifying header inside the TXT.
// Its default filename uses local dates in year-day-month order.
const filenamePattern = /^candy_chat__([A-Za-z0-9_-]+)__start-(?:unknown-start|\d{4}-(?:0[1-9]|[12]\d|3[01])-(?:0[1-9]|1[0-2]))__export-\d{4}-(?:0[1-9]|[12]\d|3[01])-(?:0[1-9]|1[0-2])\.txt$/
const speakerPrefix = /^([^:\[\]\r\n]{1,200}?)(?: \[([^\]\r\n]{1,300})\])?: /
const maxParagraphs = 100_000
const formatName = 'Candy.ai · Turbo Stream Capture TXT'
const help = 'Open the .txt file with its original name. If you renamed it, choose Candy.ai in the file guide to open the text and check who said each message.'

function filenamePart(name: string): string {
  return name.trim().replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_-]+/g, '').replace(/_+/g, '_').replace(/^_+|_+$/g, '')
}

function speaker(block: string, roster: string) {
  const match = speakerPrefix.exec(block)
  if (!match) return
  const [, name, avatar] = match
  if (name !== name.trim()) return
  if (name === 'You' && avatar === undefined) return { name, role: 'user' as const, prefix: match[0], avatar }
  const part = filenamePart(name)
  const inRoster = part.length > 0 && ('_' + roster + '_').includes('_' + part + '_')
  // When there are more distinct avatars than roster entries, the writer
  // uses Assistant N. Entirely non-Latin names can disappear from a filename.
  if (!inRoster && !/^Assistant [1-9]\d*$/.test(name) && !(roster === 'Unknown_Assistant' && !part)) return
  return { name, role: 'assistant' as const, prefix: match[0], avatar }
}

export function isCandyExport(raw: string, filename: string): boolean {
  const roster = filenamePattern.exec(filename)?.[1]
  return !!roster && !raw.includes('\0') && !!speaker(raw.slice(0, 600).replace(/^\uFEFF/, ''), roster)
}

type MediaBlock = Pick<PhotoRef, 'kind' | 'label' | 'locator'>

function mediaBlock(block: string): MediaBlock | undefined {
  const marker = /^\[(Image|Audio|Video(?: \((?:AV1|H264)\))?): ([^\r\n]+)\]$/.exec(block)
  if (!marker) return
  const [, label, locator] = marker
  // Source attributes may be relative paths. These values are private,
  // opaque references. Nothing resolves or loads a locator.
  return { kind: label === 'Image' ? 'image' : label === 'Audio' ? 'audio' : 'video', label, locator }
}

function finishTurn(turn: Turn, blocks: string[]) {
  // The writer appends unlocked media after all message paragraphs. A
  // marker quoted earlier in the body remains dialogue.
  const trailing: MediaBlock[] = []
  while (blocks.length) {
    const media = mediaBlock(blocks[blocks.length - 1])
    if (!media) break
    blocks.pop()
    trailing.push(media)
  }
  const locked = /^\[Locked (Image|Video|Media)(?:: \d+:\d{2})?: [\d,]+ tk\]$/.exec(blocks[0] ?? '')
  if (locked) {
    blocks.shift()
    turn.attachments = [{ id: turn.id + '-locked', label: locked[0].slice(1, -1), kind: 'file', placement: 'attachment' }]
  }
  turn.text = blocks.join('\n\n')
  turn.photos = mediaRefs(turn.text, undefined, turn.id)
  for (const [index, media] of trailing.reverse().entries()) {
    const ref: PhotoRef = { ...media, id: turn.id + '-media-' + index, placement: 'attachment' }
    if (media.kind === 'image') turn.photos.push(ref)
    else (turn.attachments ??= []).push(ref)
  }
}

export function parseCandy(raw: string, file: File, identity: string): Chat {
  const roster = filenamePattern.exec(file.name)?.[1]
  if (!roster || !isCandyExport(raw, file.name)) throw new SourceError('candy-format', help)
  const turns: Turn[] = []
  const assistants = new Set<string>()
  const identities = new Set<string>()
  const warnings = [
    'Experimental third-party Candy.ai TXT reader. Review the speaker labels. A paragraph beginning with a participant’s label can look like a separate message.',
    'The TXT contains captured messages in file order. It omits message dates, alternate replies and photo files.',
  ]
  let userSeen = false
  let unknownLabel = false
  let turn: Turn | undefined
  let paragraphs: string[] = []
  let paragraphCount = 0
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  for (let offset = 0; offset < normalized.length;) {
    if (++paragraphCount > maxParagraphs) throw new SourceError('candy-size', 'This TXT exceeds 100,000 paragraphs. Open a smaller transcript.')
    const separator = normalized.indexOf('\n\n', offset)
    const end = separator < 0 ? normalized.length : separator
    const block = normalized.slice(offset, end)
    offset = end + 2
    const author = speaker(block, roster)
    if (author) {
      if (turn) finishTurn(turn, paragraphs)
      const index = turns.length
      turn = { id: identity + '-r' + index, sourceIndex: index, sourceRole: author.role, role: author.role, name: author.name, text: '', photos: [] }
      turns.push(turn)
      paragraphs = [block.slice(author.prefix.length)]
      if (author.role === 'user') userSeen = true
      else {
        assistants.add(author.name)
        identities.add(JSON.stringify([author.name, author.avatar ?? '']))
      }
    } else {
      if (!turn) throw new SourceError('candy-format', help)
      if (speakerPrefix.test(block)) unknownLabel = true
      paragraphs.push(block)
    }
  }
  if (!turn) throw new SourceError('candy-format', help)
  finishTurn(turn, paragraphs)
  const [name] = assistants
  const solo = userSeen && identities.size === 1 && roster !== 'Unknown_Assistant' &&
    filenamePart(name) === roster && name !== 'You' && !unknownLabel
  if (unknownLabel) warnings.push('A paragraph begins with an unrecognized label. It was kept with the preceding message.')
  if (!solo) warnings.push('The export does not establish one user and one character. Review the speakers locally.')
  return {
    source: formatName, adapterId: 'candy-turbo-text', sourceId: identity, adapterVersion: '1',
    title: assistants.size ? Array.from(assistants).join(', ') : 'Candy.ai chat',
    ordering: 'source', solo, experimental: true, turns, warnings,
  }
}
