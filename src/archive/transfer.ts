import type { Turn } from '../sources/types'
import { inlinePhotoTokens } from '../sources/media'
import { checkResidualPhotoMarkup } from './media-privacy'
import { cleanPhoto, inspectCleanPhoto } from './raster'
import { digest, hashPattern, integer, MiB, parseManifest, requireValue, shape, strings, utf8, type Session, type Placement } from './shared'
import { validateAnchors } from './transcript'
import { readZipFiles, writeZip } from './zip'

type TransferPhoto = { id: string; sha256: string; mime: 'image/png' | 'image/jpeg'; bytes: number }
type Message = { role: 'user' | 'assistant'; text: string; photoIds: string[] }
export type Transfer = {
  format: 'minx.chat/import'
  version: 1
  character: { name: string; age: number; persona: string }
  thread: { title: string; messages: Message[] }
  recap: string
  photos: TransferPhoto[]
}
export type Selection = {
  name: string; age: number; persona: string; title: string; recap: string
  turnIds: string[]; placementIds: string[]
}
export type ReviewedTransfer = { manifest: Transfer; assets: Map<string, Blob> }

function textLimit(value: unknown, label: string, max: number, required = false): asserts value is string {
  requireValue(typeof value === 'string' && (!required || value.trim().length), label + ' is required.')
  requireValue(value.length <= max, label + ' exceeds the ' + max + ' character limit.')
}

function reviewFields(character: Transfer['character'], title: unknown, recap: unknown) {
  textLimit(character.name, 'Character name', 32, true)
  requireValue(integer(character.age, 20, 120), 'Character age must be a whole number from 20 to 120.')
  textLimit(character.persona, 'Persona', 600)
  textLimit(title, 'Thread title', 120, true)
  textLimit(recap, 'Recap', 1800)
}

/** Strip only source-evidenced markup from the variant currently displayed. */
export function outgoingText(turn: Turn): string {
  const text = turn.variant === undefined ? turn.text : turn.variants?.[turn.variant]
  requireValue(typeof text === 'string', 'Choose a valid reply before continuing.')
  const refs = turn.photos.filter(ref => ref.variant === turn.variant &&
    (ref.start !== undefined || ref.end !== undefined || ref.placement === 'inline'))
  const tokens = inlinePhotoTokens(text)
  const byStart = new Map(refs.map(ref => [ref.start, ref]))
  const mismatch = 'An inline photo reference is ambiguous. Review this reply or omit it from the selection.'
  requireValue(tokens.length === refs.length && byStart.size === refs.length, mismatch)
  const parts: string[] = []
  let position = 0
  for (const token of tokens) {
    const ref = byStart.get(token.start)
    requireValue(ref && ref.end === token.end && ref.locator === token.locator && token.start >= position, mismatch)
    parts.push(text.slice(position, token.start))
    position = token.end
  }
  parts.push(text.slice(position))
  const result = parts.join('')
  const knownLocators = new Set<string>()
  for (const ref of turn.photos) if (ref.locator) knownLocators.add(ref.locator)
  for (const ref of turn.attachments ?? []) if (ref.locator) knownLocators.add(ref.locator)
  checkResidualPhotoMarkup(result, knownLocators)
  return result
}

export function activePlacements(turn: Turn, placements: Placement[]): Placement[] {
  const visibleRefs = new Map(turn.photos.flatMap((ref, index) =>
    ref.variant === turn.variant && ref.selected !== false ? [[ref.id, index] as const] : []))
  const active = placements.filter(slot => slot.turnId === turn.id && slot.variant === turn.variant &&
    (slot.refId === undefined || visibleRefs.has(slot.refId)))
  return active.sort((a, b) => {
    if (a.refId !== undefined && b.refId !== undefined) return visibleRefs.get(a.refId)! - visibleRefs.get(b.refId)!
    if (a.refId !== undefined) return -1
    if (b.refId !== undefined) return 1
    return a.ordinal - b.ordinal
  })
}

function validateTransfer(manifest: unknown): asserts manifest is Transfer {
  shape(manifest, ['format', 'version', 'character', 'thread', 'recap', 'photos'])
  requireValue(manifest.format === 'minx.chat/import', 'Choose a Minx transfer file.')
  requireValue(manifest.version === 1, 'This Minx transfer version is unsupported.')
  shape(manifest.character, ['name', 'age', 'persona'])
  shape(manifest.thread, ['title', 'messages'])
  reviewFields(manifest.character as Transfer['character'], manifest.thread.title, manifest.recap)
  const messages = manifest.thread.messages
  requireValue(Array.isArray(messages) && messages.length >= 1 && messages.length <= 5000, 'Choose from 1 to 5,000 messages.')
  requireValue(Array.isArray(manifest.photos) && manifest.photos.length <= 32, 'Choose up to 32 photo placements.')
  const orderedIds: string[] = []
  for (const message of messages) {
    shape(message, ['role', 'text', 'photoIds'])
    requireValue(message.role === 'user' || message.role === 'assistant', 'Only dialogue can be included.')
    textLimit(message.text, 'A message', 16000)
    requireValue(Array.isArray(message.photoIds) && message.photoIds.length + orderedIds.length <= 32 &&
      strings(message.photoIds), 'Invalid photo placement list (maximum 32).')
    requireValue(message.text.trim().length || message.photoIds.length, 'A selected message needs text or a selected photo.')
    for (const id of message.photoIds) {
      requireValue(id === 'p' + (orderedIds.length + 1), 'Photo IDs must occur once, in reviewed message and placement order.')
      orderedIds.push(id)
    }
  }
  requireValue(orderedIds.length === manifest.photos.length, 'A photo placement is missing or unreferenced.')
  let byteTotal = 0
  const seen = new Map<string, { mime: string; bytes: number }>()
  for (const [index, photo] of manifest.photos.entries()) {
    shape(photo, ['id', 'sha256', 'mime', 'bytes'])
    requireValue(photo.id === orderedIds[index] && typeof photo.sha256 === 'string' && hashPattern.test(photo.sha256) &&
      (photo.mime === 'image/jpeg' || photo.mime === 'image/png'), 'Invalid transfer photo entry or order.')
    requireValue(integer(photo.bytes, 1, 8 * MiB), 'A transfer picture must be at most 8 MiB.')
    byteTotal += photo.bytes
    requireValue(byteTotal <= 64 * MiB, 'Selected photo placements exceed 64 MiB, including repeated pictures.')
    const previous = seen.get(photo.sha256)
    requireValue(!previous || previous.mime === photo.mime && previous.bytes === photo.bytes, 'Repeated photo declarations disagree.')
    seen.set(photo.sha256, { mime: photo.mime, bytes: photo.bytes })
  }
}

function encodeManifest(manifest: Transfer) {
  const bytes = utf8.encode(JSON.stringify(manifest))
  requireValue(bytes.length <= 2 * MiB, 'Selected text and manifest exceed 2 MiB. Select fewer messages.')
  return bytes
}

async function verifyAssets(manifest: Transfer, blobs: Map<string, Blob>, entries?: Map<string, Uint8Array<ArrayBuffer>>) {
  const required = new Map(manifest.photos.map(photo => [photo.sha256, photo]))
  requireValue(blobs.size === required.size, 'The transfer contains missing or undeclared media.')
  for (const [hash, photo] of required) {
    const blob = blobs.get(hash)
    requireValue(blob && blob.size === photo.bytes, 'The declared photo is missing or has an incorrect length.')
    requireValue((await inspectCleanPhoto(blob)).mime === photo.mime, 'The transfer photo format does not match the declared type.')
    const bytes = new Uint8Array(await blob.arrayBuffer())
    requireValue(await digest(bytes) === hash, 'The transfer photo hash did not match.')
    entries?.set('media/' + hash, bytes)
  }
}

export async function buildTransfer(session: Session, selection: Selection): Promise<ReviewedTransfer> {
  const { name, age, persona, title, recap } = selection
  const character = { name, age, persona }
  reviewFields(character, title, recap)
  requireValue(session.chat.solo, 'Choose a verified one-to-one conversation.')
  const speakers = new Map<string, string>()
  for (const turn of session.chat.turns) {
    if (turn.role === 'other') continue
    const previous = speakers.get(turn.role)
    requireValue(turn.name.trim().length && (previous === undefined || previous === turn.name),
      'The conversation contains uncertain or multiple speakers for one role.')
    speakers.set(turn.role, turn.name)
  }
  const turns = new Set(selection.turnIds)
  const slots = new Set(selection.placementIds)
  requireValue(turns.size === selection.turnIds.length && turns.size > 0 && turns.size <= 5000, 'Choose from 1 to 5,000 distinct messages.')
  requireValue(slots.size === selection.placementIds.length && slots.size <= 32, 'Choose up to 32 distinct photo placements.')
  const chosen = session.placements.filter(slot => slots.has(slot.id))
  requireValue(chosen.length === slots.size, 'A selected photo is missing. Review the selection.')
  validateAnchors(session.chat.turns, chosen)
  const messages: Message[] = []
  const ordered: Placement[] = []
  const chosenTurns = session.chat.turns.filter(turn => turns.has(turn.id))
  requireValue(chosenTurns.length === turns.size, 'A selected message is missing.')
  let textBytes = 0
  for (const turn of chosenTurns) {
    requireValue(!turn.hidden && (turn.role === 'user' || turn.role === 'assistant'), 'Choose visible dialogue messages.')
    const text = outgoingText(turn)
    textLimit(text, 'A message', 16000)
    textBytes += utf8.encode(text).length
    requireValue(textBytes <= 2 * MiB, 'Selected text exceeds 2 MiB. Select fewer messages.')
    const photoIds = activePlacements(turn, chosen).map(slot => {
      ordered.push(slot)
      return 'p' + ordered.length
    })
    requireValue(text.trim().length || photoIds.length, 'A selected message needs text or a selected photo.')
    messages.push({ role: turn.role, text, photoIds })
  }
  requireValue(ordered.length === chosen.length, 'A photo belongs to an unselected message or alternate reply. Review the selection.')
  const manifest: Transfer = { format: 'minx.chat/import', version: 1, character, thread: { title, messages }, recap, photos: [] }
  encodeManifest(manifest)
  const assets = new Map<string, Blob>()
  const prepared = new Map<File, Omit<TransferPhoto, 'id'>>()
  let total = 0
  for (const slot of ordered) {
    let info = prepared.get(slot.file)
    if (!info) {
      const blob = await cleanPhoto(slot.file)
      requireValue(blob.type === 'image/png' || blob.type === 'image/jpeg', 'Unsupported cleaned photo format.')
      const sha256 = await digest(new Uint8Array(await blob.arrayBuffer()))
      info = { sha256, mime: blob.type, bytes: blob.size }
      prepared.set(slot.file, info)
      assets.set(sha256, blob)
    }
    total += info.bytes
    requireValue(total <= 64 * MiB, 'Selected photo placements exceed 64 MiB, including repeated pictures.')
    manifest.photos.push({ id: 'p' + (manifest.photos.length + 1), ...info })
  }
  validateTransfer(manifest)
  encodeManifest(manifest)
  return { manifest, assets }
}

export async function saveTransfer(transfer: ReviewedTransfer): Promise<Blob> {
  const json = encodeManifest(transfer.manifest)
  const snapshot = parseManifest(json, 'import.json')
  validateTransfer(snapshot)
  const entries = new Map<string, Uint8Array<ArrayBuffer>>()
  await verifyAssets(snapshot, transfer.assets, entries)
  entries.set('import.json', json)
  return writeZip(entries, 'transfer')
}

export async function openTransfer(file: File): Promise<ReviewedTransfer> {
  const entries = await readZipFiles(file, 'transfer')
  const manifestFile = entries.get('import.json')
  requireValue(manifestFile, 'This file is missing import.json.')
  const manifest = parseManifest(new Uint8Array(await manifestFile.arrayBuffer()), 'import.json')
  validateTransfer(manifest)
  const assets = new Map<string, Blob>()
  const labels = new Map(manifest.photos.map(photo => [photo.sha256, photo.mime]))
  for (const [path, blob] of entries) {
    if (path === 'import.json') continue
    const hash = path.slice('media/'.length)
    requireValue(labels.has(hash), 'The transfer includes undeclared media.')
    assets.set(hash, blob.slice(0, blob.size, labels.get(hash)))
  }
  await verifyAssets(manifest, assets)
  return { manifest, assets }
}
