import { object, SourceError } from './bytes'
import { mediaRefs } from './media'
import type { Chat, PhotoRef, Turn } from './types'

type RecordValue = Record<string, unknown>
type SourceRow = { value: unknown; line: number }

export function isSillyTavernHeader(value: unknown): value is RecordValue {
  return object(value) && !('mes' in value) && (
    object(value.chat_metadata) ||
    (typeof value.user_name === 'string' && typeof value.character_name === 'string')
  )
}

function nameFrom(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim() && value.trim().toLowerCase() !== 'unused') return value
}

function sourceString(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
}

function groupEvidence(value: RecordValue): boolean {
  return [value.group_id, value.groupId, value.group_chat_id].some(
    id => typeof id === 'number' || (typeof id === 'string' && id.trim().length > 0),
  ) || value.is_group === true || value.is_group_chat === true
}

function nonDialogueRole(row: RecordValue, extra: RecordValue): string | undefined {
  for (const marker of [extra.type, row.role]) {
    if (typeof marker === 'string' && ['comment', 'narrator', 'system'].includes(marker.toLowerCase())) {
      return marker.toLowerCase()
    }
  }
  if (extra.isSmallSys === true && row.is_system === true) return 'system'
}

// The published 1.19.1 solo export verifies ordinary dialogue, text swipes
// and regular current image attachments. Other interpreted features stay in
// preview until a comparison with an exporter-produced example verifies them.
function needsMediaPreview(extra: RecordValue, turn: Turn): boolean {
  if (['image', 'image_swipes', 'video', 'file', 'files'].some(key => key in extra)) return true
  if (extra.media !== undefined && (!Array.isArray(extra.media) || extra.media.some(
    item => !object(item) || item.type !== 'image' || typeof item.url !== 'string' || !item.url.trim(),
  ))) return true
  return !!turn.attachments?.length || turn.photos.some(ref => ref.placement !== 'attachment' || ref.variant !== undefined)
}

// Match the two snapshots of the active swipe by occurrence. Two placements
// in either snapshot can legitimately use the very same file.
function mediaKey(ref: PhotoRef): string {
  return JSON.stringify([ref.kind, ref.locator ?? ref.label, ref.placement, ref.galleryIndex, ref.start, ref.end])
}

function mergeActiveMedia(refs: PhotoRef[], snapshot: PhotoRef[], active: number): boolean {
  const saved = new Map<string, number>()
  for (const ref of refs) {
    if (ref.variant !== active || ref.placement === 'inline') continue
    const key = mediaKey(ref)
    saved.set(key, (saved.get(key) ?? 0) + 1)
  }
  let different = false
  for (const ref of snapshot) {
    const key = mediaKey(ref)
    const count = saved.get(key) ?? 0
    if (count > 0) saved.set(key, count - 1)
    else {
      refs.push({ ...ref, id: ref.id + '-snapshot' })
      different = true
    }
  }
  return different || [...saved.values()].some(count => count > 0)
}

function readSwipes(turn: Turn, row: RecordValue, extra: RecordValue, warn: (message: string) => void) {
  const swipes = row.swipes
  if (typeof row.swipe_id === 'number' && Number.isInteger(row.swipe_id)) turn.sourceSwipeId = row.swipe_id
  if (Array.isArray(swipes) && swipes.length > 0 && swipes.every(swipe => typeof swipe === 'string')) {
    turn.variants = swipes
    const selected = turn.sourceSwipeId
    if (selected !== undefined && selected >= 0 && selected < swipes.length && swipes[selected] === turn.text) {
      turn.variant = selected
    } else {
      warn('The saved message is shown separately because its selected swipe could not be verified.')
    }
  } else if (swipes !== undefined && !(Array.isArray(swipes) && swipes.length === 0)) {
    warn('The swipe list contains an unreadable value. The saved message is available.')
  }

  const refs = mediaRefs(turn.text, extra, turn.id, turn.variant)
  const snapshots = Array.isArray(row.swipe_info) ? row.swipe_info : []
  if (turn.variants) {
    const dates: (string | null)[] = []
    for (const [index, text] of turn.variants.entries()) {
      const snapshot = snapshots[index]
      const info = object(snapshot) ? snapshot : {}
      const date = sourceString(info.send_date)
      dates.push(date ?? null)
      if (index === turn.variant) {
        if (date !== undefined) {
          if (turn.time === undefined) turn.time = date
          else if (turn.time !== date) warn('The active swipe and saved message have different dates.')
        }
        if (object(info.extra)) {
          const changed = mergeActiveMedia(refs, mediaRefs('', info.extra, turn.id, index), index)
          if (changed) warn('The active swipe and saved message list different attachments.')
        }
      } else {
        for (const ref of mediaRefs(text, info.extra, turn.id, index)) refs.push(ref)
      }
    }
    if (dates.some(date => date !== null)) turn.variantTimes = dates
  }

  for (const ref of refs) {
    if (ref.kind === 'image' || ref.kind === undefined) turn.photos.push(ref)
    else (turn.attachments ??= []).push(ref)
  }
}

export function parseSillyTavern(rows: Iterable<SourceRow>, file: File, identity: string): Chat {
  const iterator = rows[Symbol.iterator]()
  const first: SourceRow | undefined = iterator.next().value
  const header = first?.value
  if (!isSillyTavernHeader(header)) {
    throw new SourceError('sillytavern-header', 'A SillyTavern chat header is required. Export the chat as JSONL from Manage chat files.', { line: first?.line })
  }
  const metadata = object(header.chat_metadata) ? header.chat_metadata : {}
  const chat: Chat = {
    title: file.name.replace(/\.[^./\\]+$/, '') || 'SillyTavern chat',
    source: 'SillyTavern JSONL',
    sourceId: identity,
    adapterVersion: '1',
    ordering: 'source',
    turns: [],
    warnings: [],
    solo: false,
  }
  if (typeof metadata.main_chat === 'string' && metadata.main_chat.trim()) {
    chat.links = [{ kind: 'parent', label: metadata.main_chat }]
  }
  const userNames = new Set<string>()
  const characterNames = new Set<string>()
  let uncertain = groupEvidence(header) || groupEvidence(metadata)
  let needsPreview = !object(header.chat_metadata) || header.user_name !== 'unused' || header.character_name !== 'unused'

  for (let next = iterator.next(); !next.done; next = iterator.next()) {
    const { value: row, line } = next.value
    if (!object(row) || typeof row.mes !== 'string' || typeof row.is_user !== 'boolean') {
      throw new SourceError('sillytavern-message', `Line ${line} is not a readable SillyTavern message. Check the original JSONL export.`, { line })
    }
    const extra = object(row.extra) ? row.extra : {}
    const other = nonDialogueRole(row, extra)
    const role = other ? 'other' : row.is_user ? 'user' : 'assistant'
    const headerName = nameFrom(row.is_user ? header.user_name : header.character_name)
    const rawName = nameFrom(row.name)
    const name = rawName ?? (other ? other : headerName) ?? (row.is_user ? 'User' : 'Character')
    const turn: Turn = {
      id: `${identity}-line-${line}`,
      sourceIndex: line,
      sourceRole: other ?? (row.is_user ? 'user' : 'character'),
      role,
      name,
      text: row.mes,
      photos: [],
    }
    const time = sourceString(row.send_date)
    if (time !== undefined) turn.time = time
    const nativeId = sourceString(row.id)
    if (nativeId !== undefined) turn.sourceRecordId = nativeId
    if (row.is_system === true) turn.hidden = true
    const warn = (message: string) => { chat.warnings.push(`Line ${line}. ${message}`) }
    if (typeof extra.display_text === 'string' && extra.display_text !== row.mes) {
      turn.displayText = extra.display_text
      warn('A display override differs from the saved message text.')
    }
    if (typeof extra.bookmark_link === 'string' && extra.bookmark_link.trim()) {
      chat.links ??= []
      chat.links.push({ kind: 'checkpoint', label: extra.bookmark_link, turnId: turn.id })
    }
    readSwipes(turn, row, extra, warn)
    if (turn.hidden || role === 'other' || needsMediaPreview(extra, turn)) needsPreview = true
    chat.turns.push(turn)
    if (groupEvidence(row) || groupEvidence(extra)) uncertain = true
    if (role !== 'other') {
      const names = role === 'user' ? userNames : characterNames
      names.add(name)
      if ((!rawName && !headerName) || (rawName && headerName && rawName !== headerName)) uncertain = true
      if (role === 'assistant' && typeof row.original_avatar === 'string' && row.original_avatar) uncertain = true
    }
  }
  chat.solo = !uncertain && userNames.size === 1 && characterNames.size === 1
  if (!chat.solo) chat.warnings.push('The source does not establish one user and one character. Review the speakers locally.')
  chat.experimental = needsPreview || !!chat.links?.length || chat.warnings.length > 0
  if (chat.experimental) chat.warnings.unshift('Experimental preview. This file contains a format, speaker arrangement or feature outside the tested SillyTavern 1.19.1 solo workflow.')
  return chat
}
