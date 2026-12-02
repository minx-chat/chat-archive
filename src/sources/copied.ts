import { readBytes, sourceHash, SourceError, TEXT_LIMIT } from './bytes'
import { mediaRefs } from './media'
import type { Chat, Turn } from './types'

export type CopiedProvider = 'Candy.ai' | 'OurDream' | 'Other'
export type CopiedTurn = { label: string; role: Turn['role']; text: string }
type Names = { mineName: string; characterName: string }
type Copy = Names & { provider: CopiedProvider; title: string; turns: CopiedTurn[]; original?: File; confirmedOneToOne?: boolean }

const sources = {
  'Candy.ai': { adapterId: 'candy-copied-text', source: 'Candy.ai copied conversation' },
  'OurDream': { adapterId: 'ourdream-copied-text', source: 'OurDream copied conversation' },
  'Other': { adapterId: 'manual-copied-text', source: 'Manually supplied conversation' },
} as const

function sourceLimit() {
  return new SourceError('file-too-large', 'Choose a transcript no larger than 32 MiB.')
}

function checkRowCount(count: number) {
  if (count > 100_000) throw new SourceError('copied-too-many-rows', 'Choose a smaller transcript with up to 100,000 messages.')
}

function key(name: string) {
  return name.trim().normalize('NFC').toLowerCase()
}

function assignedRole(label: string, mine: string, character: string): Turn['role'] {
  const id = key(label)
  if (!id || mine === character) return 'other'
  if (id === mine) return 'user'
  return id === character ? 'assistant' : 'other'
}

/** A colon-delimited unknown label is a review candidate. Unlabelled prose stays in the same message. */
function speakerLine(line: string, mine: string, character: string) {
  // Avoid scanning or normalizing an entire long line just to detect an ordinary speaker label.
  const prefix = line.slice(0, Math.max(128, mine.length + 4, character.length + 4))
  const colon = prefix.indexOf(':')
  if (colon > 0 && !/^\s/.test(prefix)) {
    const label = prefix.slice(0, colon).trimEnd()
    const bracketed = label.startsWith('[') && label.endsWith(']')
    const display = bracketed ? label.slice(1, -1) : label
    const role = assignedRole(display, mine, character)
    const ordinaryLabel = /^[\p{L}\p{N}\p{Extended_Pictographic}@#][\p{L}\p{M}\p{N}\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d .@#_'’()-]{0,119}$/u.test(display)
    // An unknown bracketed label followed by a link destination may be a Markdown definition.
    if (bracketed && role === 'other' && /^[ \t]*(?:<|[a-z][a-z\d+.-]*:|\/|\.\.?\/)/i.test(line.slice(colon + 1))) return
    if (role !== 'other' || ordinaryLabel && (line.length === colon + 1 || /[ \t]/.test(line[colon + 1]))) {
      let body = colon + 1
      if (line[body] === ' ' || line[body] === '\t') body++
      return { label, role, body }
    }
  }
  if (line.length <= Math.max(mine.length, character.length) + 4) {
    const label = line.trim()
    const role = assignedRole(label, mine, character)
    if (role !== 'other') return { label, role, body: line.length }
  }
}

export function parseCopiedText(text: string, names: Names): CopiedTurn[] {
  if (text.length > TEXT_LIMIT || new Blob([text]).size > TEXT_LIMIT) throw sourceLimit()
  if (text.includes('\0')) throw new SourceError('encoding', 'Choose a plain text transcript.')
  const raw = text.startsWith('\uFEFF') ? text.slice(1) : text
  const mine = key(names.mineName)
  const character = key(names.characterName)
  const result: CopiedTurn[] = []
  let fence = ''
  let active: { label: string; role: Turn['role']; start: number } | undefined
  let end = 0
  function finish() {
    if (!active) return
    const body = raw.slice(active.start, Math.max(active.start, end))
    if (active.label || body.trim()) {
      checkRowCount(result.length + 1)
      result.push({ label: active.label, role: active.role, text: body })
    }
  }
  for (const match of raw.matchAll(/([^\r\n]*)(?:\r\n|\r|\n|$)/g)) {
    if (!match[0]) break
    const line = match[1]
    const delimiter = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line)
    const marker = fence || delimiter ? undefined : speakerLine(line, mine, character)
    if (delimiter) {
      if (!fence) fence = delimiter[1]
      else if (delimiter[1].startsWith(fence) && !delimiter[2].trim()) fence = ''
    }
    if (marker) {
      finish()
      // If the label occupied its own line, the following newline is part of the delimiter.
      const offset = marker.body === line.length ? match[0].length : marker.body
      active = { label: marker.label, role: marker.role, start: match.index + offset }
    } else if (!active) {
      active = { label: '', role: 'other', start: match.index }
    }
    end = match.index + line.length
  }
  finish()
  return result
}

/** The caller supplies the verbatim file for a paste or file import; edited rows never replace it. */
export async function buildCopiedChat(copy: Copy): Promise<Chat> {
  const mine = copy.mineName.trim()
  const character = copy.characterName.trim()
  if (!mine || !character || key(mine) === key(character)) {
    throw new SourceError('speaker-names', 'Enter two distinct speaker names before opening the conversation.')
  }
  if (!Object.hasOwn(sources, copy.provider)) throw new SourceError('source', 'Choose a copied chat source.')
  if (copy.original && copy.original.size > TEXT_LIMIT) throw sourceLimit()
  if (!copy.turns.length) throw new SourceError('no-messages', 'Add a message before opening the conversation.')
  checkRowCount(copy.turns.length)
  let editedSize = 0
  const encoding = new TextEncoder()
  if (mine.length + character.length > TEXT_LIMIT) throw sourceLimit()
  const speakerBytes = { user: encoding.encode(mine).length, assistant: encoding.encode(character).length }
  for (const row of copy.turns) {
    if (typeof row.text !== 'string' || typeof row.label !== 'string' || !['user', 'assistant', 'other'].includes(row.role) ||
        !row.text.trim() || row.role === 'other' && !row.label.trim()) {
      throw new SourceError('review-row', 'Give each message text and a reviewed speaker.')
    }
    // Even after editing, bound the complete local transcript, including repeated speaker labels.
    if (row.text.length + row.label.length + editedSize > TEXT_LIMIT) throw sourceLimit()
    const labelBytes = encoding.encode(row.label).length
    const nameBytes = row.role === 'other' ? labelBytes : speakerBytes[row.role]
    editedSize += encoding.encode(row.text).length + Math.max(labelBytes, nameBytes) + 3
    if (editedSize > TEXT_LIMIT) throw sourceLimit()
  }
  const nameFor = (row: CopiedTurn) => row.role === 'user' ? mine : row.role === 'assistant' ? character : row.label.trim()
  const original = copy.original ?? new File([copy.turns.map(row => nameFor(row) + ': ' + row.text).join('\n')], 'entered-messages.txt', { type: 'text/plain' })
  const identity = await sourceHash(await readBytes(original, TEXT_LIMIT))
  const turns = copy.turns.map((row, index): Turn => {
    const id = identity + '-copy-' + index
    return {
      id, role: row.role, name: nameFor(row), text: row.text,
      photos: mediaRefs(row.text, undefined, id),
      sourceIndex: index, ...(row.label && { sourceRole: row.label }),
    }
  })
  const hasOther = turns.some(turn => turn.role === 'other')
  return {
    ...sources[copy.provider], sourceId: identity, adapterVersion: '1', ordering: 'source',
    title: copy.title.trim() || 'Copied conversation', turns, solo: copy.confirmedOneToOne === true && !hasOther,
    warnings: hasOther ? ['An additional speaker is present. You can keep the full conversation in your archive.'] : [],
  }
}
