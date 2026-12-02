import { object, SourceError } from './bytes'
import { mediaRefs } from './media'
import type { Chat, Turn } from './types'

const label = (value: unknown) => typeof value === 'string' && value.trim() ? value : undefined

export function isBerryExport(value: unknown): value is Record<string, unknown> {
  if (!object(value) || !Array.isArray(value.chatMessages)) return false
  if (!value.chatMessages.length) {
    return object(value.character) && !!(label(value.character.chat_name) ?? label(value.character.name))
  }
  return value.chatMessages.some((row: unknown) =>
    object(row) && typeof row.message === 'string' && typeof row.is_bot === 'boolean',
  )
}

// Timezone-free dates have different meanings on different devices. Accept a
// complete, valid calendar date with a zone, retaining sub-millisecond order.
function instant(value: string | undefined): bigint | undefined {
  const match = value?.match(/^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/i)
  if (!match) return
  const [, year, month, day, hour, minute, second, fraction = '', zone] = match
  const y = Number(year)
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)
  const monthLengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (Number(month) < 1 || Number(month) > 12 || Number(day) < 1 ||
      Number(day) > monthLengths[Number(month) - 1] || Number(hour) > 23 ||
      Number(minute) > 59 || Number(second) > 59) return
  if (zone.length > 1 && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4)) > 59)) return
  const seconds = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}${zone.toUpperCase()}`)
  if (!Number.isFinite(seconds)) return
  return BigInt(seconds) * 1_000_000n + BigInt(fraction.padEnd(9, '0'))
}

export function parseBerry(data: Record<string, unknown>, file: File, identity: string): Chat {
  const character = object(data.character) ? data.character : {}
  const name = label(character.chat_name) ?? label(character.name)
  const user = label(data.persona_name) ?? label(data.username)
  if (!Array.isArray(data.chatMessages) || (!data.chatMessages.length && !name)) {
    throw new SourceError('berry-shape', 'The empty message list has no character name to identify a Berry chat archive. Choose Download Chat Archive (.json) in the extension.')
  }
  const warnings = ['Experimental Berry JanitorAI reader. Compatibility has only been tested with synthetic examples.']
  const records = data.chatMessages.map((row: unknown, index: number) => {
    if (!object(row) || typeof row.message !== 'string' || typeof row.is_bot !== 'boolean') {
      throw new SourceError('berry-row', `Berry message ${index + 1} needs a text message and a true or false speaker flag. Export Download Chat Archive (.json) again.`, { row: index + 1 })
    }
    const id = `${identity}-r${index}`
    const time = label(row.created_at)
    const turn: Turn = {
      id, role: row.is_bot ? 'assistant' : 'user', name: row.is_bot ? name ?? 'Character' : user ?? 'You',
      text: row.message, photos: mediaRefs(row.message, undefined, id),
      sourceIndex: index, sourceRole: row.is_bot ? 'bot' : 'user',
    }
    if (time !== undefined) turn.time = time
    if (typeof row.id === 'string' || typeof row.id === 'number') turn.sourceRecordId = String(row.id)
    return { turn, instant: instant(time) }
  })
  const chronological = records.length > 0 && records.every(entry => entry.instant !== undefined)
  if (chronological) {
    records.sort((a, b) => a.instant! < b.instant! ? -1 : a.instant! > b.instant! ? 1 : 0)
  } else if (records.length) {
    warnings.push('Kept the original file order because at least one message date was missing, invalid or had no timezone.')
  } else {
    warnings.push('This export contains no messages.')
  }
  if (!name || !user) warnings.push('The export omits a participant name. A default speaker label is shown.')
  const profileRefs: NonNullable<Chat['profileRefs']> = []
  const avatar = label(character.avatar)
  const personaAvatar = label(data.persona_avatar)
  if (avatar) profileRefs.push({ role: 'assistant', locator: avatar })
  if (personaAvatar) profileRefs.push({ role: 'user', locator: personaAvatar })
  const turns = records.map(record => record.turn)
  return {
    title: label(data.chat_name) ?? label(data.title) ?? (file.name.replace(/\.[^.]*$/, '') || 'Chat'),
    source: 'Berry JanitorAI JSON', adapterVersion: '1', sourceId: identity, experimental: true,
    ordering: chronological ? 'chronological' : 'source', turns, warnings,
    solo: turns.length > 0 && !!name && !!user,
    ...(profileRefs.length ? { profileRefs } : {}),
  }
}
