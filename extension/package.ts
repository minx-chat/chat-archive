import { saveArchive } from '../src/archive/portable'
import { inspectPhoto } from '../src/archive/raster'
import { digest, MiB, requireValue, type Session } from '../src/archive/shared'
import type { Chat, Turn } from '../src/sources/types'

export type CandyCapture = {
  title: string
  solo?: boolean
  turns: Array<{ role: 'user' | 'assistant'; name: string; text: string; photos: Array<{ url: string | null }> }>
}
type PhotoReader = (url: string) => Promise<Blob | null>

export const CANDY_CAPTURE_LIMITS = {
  turns: 5_000, photos: 1_000, photoBytes: 16 * MiB, snapshotBytes: 32 * MiB, archiveBytes: 64 * MiB,
} as const

const limits = CANDY_CAPTURE_LIMITS
const tooLarge = 'This conversation exceeds the 64 MiB archive limit. Load fewer messages or photos and try again.'

function prepareSnapshot(capture: CandyCapture) {
  requireValue(capture && typeof capture.title === 'string' && Array.isArray(capture.turns) &&
    capture.turns.length > 0, 'Open a Candy.ai conversation with visible messages first.')
  requireValue(capture.turns.length <= limits.turns, 'The capture supports up to 5,000 messages at a time.')
  const largeText = 'The captured text exceeds the 32 MiB source limit. Load fewer messages and try again.'
  requireValue(capture.title.length <= limits.snapshotBytes, largeText)
  const start = '{"title":' + JSON.stringify(capture.title) + ',"turns":['
  const parts: BlobPart[] = [start]
  let size = new Blob([start, ']}']).size
  let count = 0
  const turns = capture.turns.map((item, index) => {
    requireValue(item && (item.role === 'user' || item.role === 'assistant') && typeof item.name === 'string' &&
      typeof item.text === 'string' && Array.isArray(item.photos), 'A visible message could not be identified. Reload the chat and try again.')
    count += item.photos.length
    requireValue(count <= limits.photos, 'The capture supports up to 1,000 photo positions at a time.')
    requireValue(item.name.length + item.text.length + size <= limits.snapshotBytes, largeText)
    const { role, name, text } = item
    // This is the entire persisted source. DOM attributes, photo URLs, headers and page identifiers stay out.
    const part = new Blob([index ? ',' : '', JSON.stringify({ role, name, text, photoCount: item.photos.length })])
    size += part.size
    requireValue(size <= limits.snapshotBytes, largeText)
    parts.push(part)
    const urls = item.photos.map(photo => typeof photo?.url === 'string' && photo.url.length ? photo.url : null)
    return { role, name, text, urls }
  })
  parts.push(']}')
  const original = new File(parts, 'candy-conversation.json', { type: 'application/json', lastModified: 0 })
  requireValue(original.size <= limits.snapshotBytes, largeText)
  const soloAllowed = capture.solo === undefined || capture.solo === true
  return { title: capture.title, turns, original, count, soloAllowed }
}

/** Only the caller reads permitted photos. This writer never requests a URL or persists a locator. */
export async function makeCandyArchive(capture: CandyCapture, readPhoto: PhotoReader): Promise<{
  blob: Blob; messageCount: number; photoCount: number; missingCount: number
}> {
  const snapshot = prepareSnapshot(capture)
  const identity = await digest(new Uint8Array(await snapshot.original.arrayBuffer()))
  const names = { user: new Set<string>(), assistant: new Set<string>() }
  const turns = snapshot.turns.map((item, index): Turn => {
    const id = identity + '-turn-' + (index + 1)
    names[item.role].add(item.name)
    return {
      id, role: item.role, name: item.name || (item.role === 'user' ? 'You' : 'Character'), text: item.text,
      sourceIndex: index, sourceRole: item.role,
      photos: item.urls.map((_url, ordinal) => ({
        id: id + '-photo-' + (ordinal + 1), label: 'Photo ' + (ordinal + 1), kind: 'image', placement: 'attachment',
      })),
    }
  })
  const solo = snapshot.soloAllowed && names.assistant.size === 1 && names.user.size <= 1 &&
    snapshot.turns.every(turn => turn.name.trim().length > 0)
  const chat: Chat = {
    title: snapshot.title || 'Candy.ai conversation', source: 'Candy.ai browser capture', sourceId: identity,
    ordering: 'source', turns, solo, warnings: [],
  }
  const session: Session = { chat, originals: [snapshot.original], placements: [] }
  let archiveBytes = snapshot.original.size + new Blob([JSON.stringify(chat)]).size
  requireValue(archiveBytes <= limits.archiveBytes, tooLarge)
  const filesByHash = new Map<string, File>()
  const filesByUrl = new Map<string, File | null>()
  let suppliedBytes = 0

  async function resolvePhoto(url: string): Promise<File | null> {
    let blob: Blob | null
    try {
      blob = await readPhoto(url)
    } catch {
      // An inaccessible photo stays at its source position. Transport errors can contain private URLs.
      return null
    }
    if (!blob || !blob.size || blob.size > limits.photoBytes) return null
    suppliedBytes += blob.size
    requireValue(suppliedBytes <= limits.archiveBytes, 'The selected photo downloads exceed 64 MiB. Load fewer photos and try again.')
    let mime: 'image/png' | 'image/jpeg' | 'image/webp'
    let bytes: Uint8Array<ArrayBuffer>
    try {
      mime = (await inspectPhoto(blob)).mime
      bytes = new Uint8Array(await blob.arrayBuffer())
    } catch {
      return null
    }
    const hash = await digest(bytes)
    const existing = filesByHash.get(hash)
    if (existing) return existing
    archiveBytes += blob.size
    requireValue(archiveBytes <= limits.archiveBytes, tooLarge)
    const extension = mime === 'image/jpeg' ? 'jpg' : mime.slice('image/'.length)
    const file = new File([bytes], 'photo-' + hash + '.' + extension, { type: mime, lastModified: 0 })
    filesByHash.set(hash, file)
    return file
  }

  for (const [index, item] of snapshot.turns.entries()) {
    const turn = turns[index]
    for (const [ordinal, url] of item.urls.entries()) {
      if (url === null) continue
      if (!filesByUrl.has(url)) filesByUrl.set(url, await resolvePhoto(url))
      const file = filesByUrl.get(url)
      if (file) {
        const refId = turn.photos[ordinal].id
        session.placements.push({ id: refId + '-placement', refId, turnId: turn.id, ordinal, file })
      }
    }
  }
  // The shared writer verifies final inventory, original hashes, unique bytes and exact ZIP framing.
  const blob = await saveArchive(session)
  return { blob, messageCount: turns.length, photoCount: session.placements.length, missingCount: snapshot.count - session.placements.length }
}
