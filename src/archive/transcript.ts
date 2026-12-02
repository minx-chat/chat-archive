import type { Chat, Turn } from '../sources/types'
import { hashPattern, integer, requireValue, shape, strings, type Placement } from './shared'

const sourceAdapters: Record<NonNullable<Chat['adapterId']>, true> = {
  'sillytavern-jsonl': true,
  'berry-janitor-raw': true,
  'candy-turbo-text': true,
  'ourdream-generdio-txt': true,
  'candy-copied-text': true,
  'ourdream-copied-text': true,
  'manual-copied-text': true,
}

function optionalText(item: Record<string, unknown>, keys: string[]) {
  return keys.every(key => item[key] === undefined || typeof item[key] === 'string')
}

function indexIn(value: unknown, count: number) {
  return value === undefined || integer(value, 0, count - 1)
}

function ref(value: unknown, variants: number, refIds: Set<string>) {
  shape(value, ['id', 'label'], ['variant', 'start', 'end', 'kind', 'locator', 'galleryIndex', 'selected', 'placement'])
  requireValue(typeof value.id === 'string' && value.id.length && !refIds.has(value.id) &&
    typeof value.label === 'string' && optionalText(value, ['locator']) && indexIn(value.variant, variants) &&
    (value.start === undefined ? value.end === undefined : integer(value.start, 0) && integer(value.end, value.start + 1)) &&
    (value.kind === undefined || typeof value.kind === 'string' && ['image', 'audio', 'video', 'file'].includes(value.kind)) &&
    (value.placement === undefined || typeof value.placement === 'string' && ['inline', 'attachment', 'gallery'].includes(value.placement)) &&
    (value.galleryIndex === undefined || integer(value.galleryIndex, 0)) &&
    (value.selected === undefined || typeof value.selected === 'boolean'), 'Invalid or duplicate source reference.')
  refIds.add(value.id)
}

export function validateChat(value: unknown): asserts value is Chat {
  shape(value, ['title', 'source', 'turns', 'warnings', 'solo'], ['experimental', 'sourceId', 'adapterId', 'adapterVersion', 'ordering', 'links', 'profileRefs'])
  if (value.adapterId !== undefined) {
    requireValue(typeof value.adapterId === 'string' && Object.hasOwn(sourceAdapters, value.adapterId), 'Unknown archive source adapter.')
    requireValue(typeof value.sourceId === 'string' && hashPattern.test(value.sourceId), 'A named source adapter requires an original SHA-256 source identifier.')
  }
  requireValue(typeof value.title === 'string' && typeof value.source === 'string' && strings(value.warnings) &&
    typeof value.solo === 'boolean' && Array.isArray(value.turns) && optionalText(value, ['sourceId', 'adapterVersion']) &&
    (value.experimental === undefined || typeof value.experimental === 'boolean') &&
    (value.ordering === undefined || value.ordering === 'source' || value.ordering === 'chronological'), 'Invalid archived conversation.')
  const ids = new Set<string>()
  const refs = new Set<string>()
  for (const turn of value.turns) {
    shape(turn, ['id', 'role', 'name', 'text', 'photos'], [
      'variant', 'variants', 'hidden', 'time', 'attachments', 'sourceIndex', 'sourceRecordId',
      'sourceRole', 'sourceSwipeId', 'variantTimes', 'displayText',
    ])
    requireValue(typeof turn.id === 'string' && turn.id.length > 0 && !ids.has(turn.id) &&
      (turn.role === 'user' || turn.role === 'assistant' || turn.role === 'other') &&
      typeof turn.name === 'string' && typeof turn.text === 'string' && Array.isArray(turn.photos) &&
      optionalText(turn, ['time', 'sourceRecordId', 'sourceRole', 'displayText']) &&
      (turn.hidden === undefined || typeof turn.hidden === 'boolean') &&
      (turn.variants === undefined || strings(turn.variants)) &&
      (turn.sourceIndex === undefined || integer(turn.sourceIndex, 0)) &&
      (turn.sourceSwipeId === undefined || Number.isSafeInteger(turn.sourceSwipeId)), 'Invalid or duplicate archived turn.')
    ids.add(turn.id)
    const count = turn.variants?.length ?? 0
    requireValue(indexIn(turn.variant, count) &&
      (turn.variantTimes === undefined || Array.isArray(turn.variantTimes) && turn.variantTimes.length === count &&
      turn.variantTimes.every(item => item === null || typeof item === 'string')), 'Invalid alternate reply.')
    for (const item of turn.photos) {
      ref(item, count, refs)
      requireValue(item.kind === undefined || item.kind === 'image', 'Unsupported attachment in a photo slot.')
    }
    if (turn.attachments !== undefined) {
      requireValue(Array.isArray(turn.attachments), 'Invalid source attachments.')
      for (const item of turn.attachments) ref(item, count, refs)
    }
  }
  if (value.links !== undefined) {
    requireValue(Array.isArray(value.links), 'Invalid checkpoint references.')
    for (const link of value.links) {
      shape(link, ['label','kind'], ['turnId'])
      requireValue(typeof link.label === 'string' && (link.kind === 'parent' || link.kind === 'checkpoint') &&
        (link.turnId === undefined || typeof link.turnId === 'string' && ids.has(link.turnId)), 'Invalid checkpoint reference.')
    }
  }
  if (value.profileRefs !== undefined) {
    requireValue(Array.isArray(value.profileRefs), 'Invalid profile references.')
    for (const profile of value.profileRefs) {
      shape(profile, ['role', 'locator'])
      requireValue((profile.role === 'user' || profile.role === 'assistant') && typeof profile.locator === 'string', 'Invalid profile reference.')
    }
  }
}

export function validateAnchors(turns: Turn[], placements: Omit<Placement, 'file'>[]) {
  const byTurn = new Map(turns.map(turn => [turn.id, turn]))
  const owners = new Map(turns.flatMap(turn => turn.photos.map(photo => [photo.id, { turn, photo }] as const)))
  const ids = new Set<string>()
  const usedRefs = new Set<string>()
  const manualPositions = new Set<string>()
  for (const slot of placements) {
    const turn = byTurn.get(slot.turnId)
    requireValue(typeof slot.id === 'string' && slot.id.length && !ids.has(slot.id) && turn &&
      integer(slot.ordinal, 0) && indexIn(slot.variant, turn.variants?.length ?? 0), 'Invalid or duplicate photo slot.')
    ids.add(slot.id)
    if (slot.refId !== undefined) {
      const owner = owners.get(slot.refId)
      requireValue(owner && owner.turn === turn && owner.photo.variant === slot.variant &&
        !usedRefs.has(slot.refId), 'Photo slot points to an incorrect or duplicate source reference.')
      usedRefs.add(slot.refId)
    } else {
      const position = JSON.stringify([slot.turnId, slot.variant, slot.ordinal])
      requireValue(!manualPositions.has(position), 'Duplicate manual photo position.')
      manualPositions.add(position)
    }
  }
}
