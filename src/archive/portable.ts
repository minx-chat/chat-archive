import { inspectPhoto } from './raster'
import { digest, hashPattern, integer, MiB, parseManifest, requireValue, shape, utf8, type Session, type Placement } from './shared'
import { validateAnchors, validateChat } from './transcript'
import { readZipFiles, streamZip, writeZip } from './zip'

interface FileInfo {
  name: string
  type: string
  lastModified: number
  sha256: string
  bytes: number
}
type Original = FileInfo & { path: string }
type SavedPlacement = Omit<Placement, 'file'> & { file: FileInfo }

// A File is immutable. A repeated placement can reuse a verified digest without
// keeping any file alive once its local session and download have been closed.
const verifiedPhotos = new WeakMap<File, string>()

function checkCard(card: unknown): asserts card is Session['card'] {
  if (card === undefined) return
  shape(card, ['name', 'persona'])
  requireValue(typeof card.name === 'string' && typeof card.persona === 'string', 'Invalid paired character.')
}

function checkFileInfo(value: unknown, original: boolean): asserts value is FileInfo {
  shape(value, ['name', 'type', 'lastModified', 'sha256', 'bytes', ...(original ? ['path'] : [])])
  requireValue(typeof value.name === 'string' && typeof value.type === 'string' &&
    Number.isSafeInteger(value.lastModified) && typeof value.sha256 === 'string' && hashPattern.test(value.sha256) &&
    integer(value.bytes, 0, (original ? 32 : 16) * MiB), 'Invalid file inventory or file size.')
  if (original) requireValue(typeof value.path === 'string' && /^originals\/[a-zA-Z0-9_-]+$/.test(value.path), 'Invalid original file path.')
}

function fileInfo(file: File, sha256: string): FileInfo {
  return { name: file.name, type: file.type, lastModified: file.lastModified, sha256, bytes: file.size }
}

function checkSourceOriginal(chat: Session['chat'], originals: FileInfo[]) {
  if (chat.adapterId !== undefined) {
    requireValue(originals.some(file => file.sha256 === chat.sourceId), 'The source digest does not match any archived original.')
  }
}

async function prepareArchive(session: Session, limitMiB: number, signal?: AbortSignal) {
  signal?.throwIfAborted()
  validateChat(session.chat)
  checkCard(session.card)
  validateAnchors(session.chat.turns, session.placements)
  requireValue(session.originals.length > 0 && session.originals.length < 2048, 'The archive must contain its source file.')
  const entries = new Map<string, Blob>()
  const originals: Original[] = []
  const placements: SavedPlacement[] = []
  let size = 0
  function add(path: string, blob: Blob) {
    if (entries.has(path)) return
    size += blob.size
    requireValue(size <= limitMiB * MiB, 'This archive exceeds the ' + limitMiB + ' MiB save limit.')
    entries.set(path, blob)
  }
  for (const file of session.originals) {
    signal?.throwIfAborted()
    requireValue(file.size <= 32 * MiB, 'An original exceeds the 32 MiB limit.')
    requireValue(file.size + size <= limitMiB * MiB, 'This archive exceeds the ' + limitMiB + ' MiB save limit.')
    const bytes = new Uint8Array(await file.arrayBuffer())
    const path = 'originals/o' + (originals.length + 1)
    originals.push({ path, ...fileInfo(file, await digest(bytes)) })
    add(path, file)
  }
  checkSourceOriginal(session.chat, originals)
  for (const {file, id, turnId, refId, variant, ordinal} of session.placements) {
    signal?.throwIfAborted()
    let sha256 = verifiedPhotos.get(file)
    if (!sha256) {
      await inspectPhoto(file)
      const bytes = new Uint8Array(await file.arrayBuffer())
      sha256 = await digest(bytes)
      verifiedPhotos.set(file, sha256)
    }
    add('media/' + sha256, file)
    placements.push({ id, turnId, refId, variant, ordinal, file: fileInfo(file, sha256) })
  }
  const manifest = { format: 'chat-archive', version: 1, chat: session.chat, card: session.card, originals, placements }
  const manifestBytes = new Blob([utf8.encode(JSON.stringify(manifest))])
  requireValue(manifestBytes.size <= 64 * MiB, 'The archive manifest exceeds 64 MiB.')
  add('manifest.json', manifestBytes)
  return { entries, manifest }
}

export async function saveArchive(session: Session): Promise<Blob> {
  const { entries } = await prepareArchive(session, 64)
  const bytes = new Map<string, Uint8Array<ArrayBuffer>>()
  for (const [path, blob] of entries) bytes.set(path, new Uint8Array(await blob.arrayBuffer()))
  return writeZip(bytes, 'archive')
}

/** Owns and closes the chosen destination, or aborts it on cancellation or failure. */
export async function saveArchiveTo(session: Session, sink: WritableStream<Uint8Array>, signal?: AbortSignal): Promise<void> {
  let archive
  try {
    archive = await prepareArchive(session, 256, signal)
  } catch (error) {
    await sink.abort(error).catch(() => {})
    throw error
  }
  await streamZip(archive.entries, 'archive', sink, signal)
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item) => {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
    }
    return item
  })
}

export async function compareArchive(expected: Session, actual: Session): Promise<boolean> {
  const original = await prepareArchive(expected, 256)
  const reopened = await prepareArchive(actual, 256)
  return canonical(original.manifest) === canonical(reopened.manifest)
}

export async function openArchive(file: File): Promise<Session> {
  const entries = await readZipFiles(file, 'archive')
  const manifestFile = entries.get('manifest.json')
  requireValue(manifestFile, 'This file is missing manifest.json.')
  const value = parseManifest(new Uint8Array(await manifestFile.arrayBuffer()), 'manifest.json')
  shape(value, ['format', 'version', 'chat', 'originals', 'placements'], ['card'])
  requireValue(value.format === 'chat-archive', 'Choose a portable chat archive.')
  requireValue(value.version === 1, 'This archive version is unsupported.')
  validateChat(value.chat)
  checkCard(value.card)
  requireValue(Array.isArray(value.originals) && value.originals.length > 0 &&
    Array.isArray(value.placements), 'Invalid archive inventory.')
  for (const original of value.originals) checkFileInfo(original, true)
  checkSourceOriginal(value.chat, value.originals)
  for (const slot of value.placements) {
    shape(slot, ['id', 'turnId', 'ordinal', 'file'], ['refId', 'variant'])
    checkFileInfo(slot.file, false)
  }
  const saved = value.placements as SavedPlacement[]
  validateAnchors(value.chat.turns, saved)
  const used = new Set(['manifest.json'])
  const verifiedMedia = new Map<string, Blob>()
  const mediaFiles = new Map<string, File>()
  async function verify(path: string, info: FileInfo, media: boolean) {
    const source = entries.get(path)
    requireValue(source && source.size === info.bytes, 'Archive integrity check failed. A declared file is missing or has the wrong length.')
    let blob = media ? verifiedMedia.get(path) : undefined
    if (!blob) {
      requireValue(await digest(new Uint8Array(await source.arrayBuffer())) === info.sha256, 'Archive integrity check failed. A file hash did not match.')
      blob = source
      if (media) {
        await inspectPhoto(blob)
        verifiedMedia.set(path, blob)
      }
    }
    used.add(path)
    const key = JSON.stringify([info.sha256, info.name, info.type, info.lastModified])
    const previous = media ? mediaFiles.get(key) : undefined
    if (previous) return previous
    const restored = new File([blob], info.name, { type: info.type, lastModified: info.lastModified })
    if (media) {
      mediaFiles.set(key, restored)
      verifiedPhotos.set(restored, info.sha256)
    }
    return restored
  }
  const originals: File[] = []
  for (const info of value.originals as Original[]) {
    requireValue(!used.has(info.path), 'Duplicate original file path.')
    originals.push(await verify(info.path, info, false))
  }
  const placements: Placement[] = []
  for (const {file: info, ...anchor} of saved) {
    placements.push({ ...anchor, file: await verify('media/' + info.sha256, info, true) })
  }
  requireValue(entries.size === used.size, 'The archive includes an undeclared file.')
  return { chat: value.chat, ...(value.card && {card: value.card}), originals, placements }
}
