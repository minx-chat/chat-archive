import { Zip, ZipPassThrough, zipSync } from 'fflate'

type Format = 'archive' | 'transfer'
type Bytes = Uint8Array<ArrayBuffer>
const MiB = 1024 * 1024
const MAX_ZIP = 256 * MiB
const MAX_DOWNLOAD = 64 * MiB
const MAX_DIRECTORY = MiB
const MAX_ENTRIES = 2048
const IO_CHUNK = 256 * 1024
const manifestName = (format: Format) => format === 'archive' ? 'manifest.json' : 'import.json'

function requireZip(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function checkEntry(name: string, size: number, format: Format) {
  let limit: number
  if (name === manifestName(format)) limit = format === 'archive' ? 64 : 2
  else if (/^media\/[a-f0-9]{64}$/.test(name)) limit = format === 'archive' ? 16 : 8
  else if (format === 'archive' && /^originals\/[a-zA-Z0-9_-]{1,128}$/.test(name)) limit = 32
  else throw new Error('The ZIP contains an unexpected file name for this format.')

  requireZip(size <= limit * MiB, `A ZIP entry exceeds its ${limit} MiB limit (${name.split('/')[0]}).`)
}

function checkTotals(count: number, expanded: number, format: Format) {
  const maxCount = format === 'archive' ? MAX_ENTRIES : 33
  const maxExpanded = format === 'archive' ? MAX_ZIP : 66 * MiB
  requireZip(count >= 1 && count <= maxCount, `The ZIP must contain between 1 and ${maxCount} files.`)
  requireZip(expanded <= maxExpanded, `The expanded ZIP exceeds ${maxExpanded / MiB} MiB.`)
}

/** STORE makes wire size exact. Streamed entries each end in a 16-byte signed descriptor. */
function storedSize(entries: ReadonlyMap<string, Bytes | Blob>, format: Format, descriptorBytes: number) {
  requireZip(entries.has(manifestName(format)), 'The required manifest is missing from the ZIP.')
  let expanded = 0
  let indexBytes = 0
  let localBytes = 0
  for (const [name, payload] of entries) {
    const size = 'byteLength' in payload ? payload.byteLength : payload.size
    checkEntry(name, size, format)
    expanded += size
    indexBytes += 46 + name.length
    localBytes += 30 + name.length + size + descriptorBytes
  }
  checkTotals(entries.size, expanded, format)
  requireZip(indexBytes <= MAX_DIRECTORY, 'The ZIP directory exceeds 1 MiB.')
  return localBytes + indexBytes + 22
}

export function writeZip(entries: Map<string, Bytes>, format: Format): Blob {
  const wireSize = storedSize(entries, format, 0)
  requireZip(wireSize <= MAX_DOWNLOAD, `This download needs ${(wireSize / MiB).toFixed(2)} MiB. The in-memory download limit is 64 MiB.`)
  // DOS dates use local wall time. A constant local date is stable across user time zones.
  const bytes = zipSync(Object.fromEntries(entries), { level: 0, mtime: new Date(1980, 0, 1), os: 0 })
  return new Blob([bytes as Bytes], { type: 'application/zip' })
}

export async function streamZip(entries: Map<string, Blob>, format: Format, sink: WritableStream<Uint8Array>, signal?: AbortSignal): Promise<void> {
  // Freeze the list before the first await so callbacks cannot change the validated inventory.
  const files = new Map(entries)
  const writer = sink.getWriter()
  const pending: Uint8Array[] = []
  const zip = new Zip((error, bytes) => {
    if (error) throw error
    if (bytes.length) pending.push(bytes)
  })
  const abort = () => { void writer.abort(signal?.reason).catch(() => {}) }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    signal?.throwIfAborted()
    const expectedSize = storedSize(files, format, 16)
    requireZip(expectedSize <= MAX_ZIP, 'This streamed ZIP exceeds the 256 MiB limit including its directory.')
    let written = 0
    // ZipPassThrough emits synchronously. Drain each bounded batch before reading the next chunk.
    async function flush() {
      for (const bytes of pending) {
        signal?.throwIfAborted()
        written += bytes.length
        requireZip(written <= expectedSize, 'The ZIP writer produced more data than expected.')
        await writer.write(bytes)
      }
      pending.length = 0
    }
    for (const [name, blob] of files) {
      const entry = new ZipPassThrough(name)
      entry.mtime = new Date(1980, 0, 1)
      entry.os = 0
      zip.add(entry)
      for (let at = 0; at < blob.size; at += IO_CHUNK) {
        signal?.throwIfAborted()
        const size = Math.min(IO_CHUNK, blob.size - at)
        const bytes = await readPart(blob, at, size)
        requireZip(bytes.length === size, 'A selected source file changed or could not be read.')
        entry.push(bytes)
        await flush()
      }
      entry.push(new Uint8Array(), true)
      await flush()
    }
    zip.end()
    await flush()
    requireZip(written === expectedSize, 'The ZIP writer produced an incomplete archive.')
    signal?.throwIfAborted()
    await writer.close()
  } catch (error) {
    zip.terminate()
    await writer.abort(error).catch(() => {})
    throw error
  } finally {
    signal?.removeEventListener('abort', abort)
    writer.releaseLock()
  }
}

const CRC_TABLE = new Uint32Array(256)
for (let i = 0; i < CRC_TABLE.length; i++) {
  let value = i
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0)
  CRC_TABLE[i] = value
}

function updateCRC(value: number, bytes: Bytes): number {
  for (const byte of bytes) value = (value >>> 8) ^ CRC_TABLE[(value ^ byte) & 255]
  return value
}

function view(bytes: Bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

async function readPart(file: Blob, offset: number, length: number): Promise<Bytes> {
  requireZip(offset >= 0 && length >= 0 && offset + length <= file.size, 'A ZIP entry extends beyond the file.')
  return new Uint8Array(await file.slice(offset, offset + length).arrayBuffer())
}

interface Entry {
  name: string
  flags: number
  method: number
  crc: number
  packed: number
  size: number
  localOffset: number
  dataOffset: number
}

function entryName(bytes: Bytes) {
  // No encodings, path aliases, NULs or Unicode lookalikes in v1 physical paths.
  requireZip(bytes.length > 0 && bytes.length <= 137 && bytes.every(b => b >= 0x21 && b <= 0x7e), 'Invalid physical file name in ZIP.')
  return String.fromCharCode(...bytes)
}

function checkExtra(bytes: Bytes) {
  const v = view(bytes)
  for (let at = 0; at < bytes.length;) {
    requireZip(at + 4 <= bytes.length, 'A ZIP extra field is truncated.')
    const id = v.getUint16(at, true)
    // Allow ordinary extended timestamps and Unix ownership hints. No alternate
    // names, ZIP64 sizes, encryption fields or other structural extensions.
    requireZip([0x5455, 0x000a, 0x7875, 0x7855].includes(id), 'Unsupported ZIP extra field.')
    at += 4 + v.getUint16(at + 2, true)
    requireZip(at <= bytes.length, 'A ZIP extra field extends beyond the header.')
  }
}

async function readDirectory(file: Blob, format: Format) {
  requireZip(file.size >= 22 && file.size <= MAX_ZIP, 'Choose a complete ZIP file of at most 256 MiB.')
  const tailOffset = Math.max(0, file.size - 65557)
  const tail = await readPart(file, tailOffset, file.size - tailOffset)
  const end = view(tail)
  let eocd = tail.length - 22
  while (eocd >= 0) {
    if (end.getUint32(eocd, true) === 0x06054b50 && eocd + 22 + end.getUint16(eocd + 20, true) === tail.length) break
    eocd--
  }
  requireZip(eocd >= 0, 'The ZIP directory is missing or incomplete.')
  const count = end.getUint16(eocd + 10, true)
  requireZip(end.getUint32(eocd + 4, true) === 0 && end.getUint16(eocd + 8, true) === count, 'Split ZIP files are unsupported.')
  checkTotals(count, 0, format)
  const size = end.getUint32(eocd + 12, true)
  const offset = end.getUint32(eocd + 16, true)
  requireZip(size <= MAX_DIRECTORY && offset + size === tailOffset + eocd, 'Invalid ZIP directory extent or directory exceeds 1 MiB.')
  const bytes = await readPart(file, offset, size)
  const v = view(bytes)
  const entries: Entry[] = []
  const names = new Set<string>()
  let at = 0
  let expanded = 0
  for (let i = 0; i < count; i++) {
    requireZip(at + 46 <= size && v.getUint32(at, true) === 0x02014b50, 'Invalid ZIP directory entry.')
    const flags = v.getUint16(at + 8, true)
    const method = v.getUint16(at + 10, true)
    const packed = v.getUint32(at + 20, true)
    const length = v.getUint32(at + 24, true)
    const nameLength = v.getUint16(at + 28, true)
    const extraLength = v.getUint16(at + 30, true)
    const commentLength = v.getUint16(at + 32, true)
    const next = at + 46 + nameLength + extraLength + commentLength
    requireZip(next <= size, 'A ZIP directory entry is truncated.')
    const name = entryName(bytes.subarray(at + 46, at + 46 + nameLength))
    requireZip(!names.has(name), 'Duplicate physical file name in ZIP.')
    names.add(name)
    checkEntry(name, length, format)
    expanded += length
    checkTotals(count, expanded, format)
    requireZip(method === 0 || method === 8, 'Unsupported ZIP compression. Choose a stored or deflated ZIP.')
    const allowedFlags = method === 8 ? 0x080e : 0x0808
    requireZip((flags & ~allowedFlags) === 0 && v.getUint16(at + 6, true) <= 20 && v.getUint16(at + 34, true) === 0,
      'Encrypted, split and extended ZIP formats are unsupported.')
    requireZip(method !== 0 || packed === length, 'Stored ZIP entry lengths disagree.')
    const attrs = v.getUint32(at + 38, true)
    const unixType = attrs >>> 28
    requireZip((attrs & 0x0458) === 0 && (unixType === 0 || unixType === 8), 'The ZIP must contain regular files only.')
    checkExtra(bytes.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength))
    entries.push({ name, flags, method, packed, size: length, crc: v.getUint32(at + 16, true), localOffset: v.getUint32(at + 42, true), dataOffset: 0 })
    at = next
  }
  requireZip(at === size, 'Unlisted data in the ZIP directory.')
  requireZip(names.has(manifestName(format)), 'The required manifest is missing from the ZIP.')
  return { entries, offset }
}

async function checkLocal(file: Blob, entry: Entry, nextOffset: number) {
  const header = view(await readPart(file, entry.localOffset, 30))
  requireZip(header.getUint32(0, true) === 0x04034b50 && header.getUint16(4, true) <= 20 &&
    header.getUint16(6, true) === entry.flags && header.getUint16(8, true) === entry.method,
    'A local ZIP header differs from the directory.')
  const descriptor = Boolean(entry.flags & 8)
  for (const [at, expected] of [[14, entry.crc], [18, entry.packed], [22, entry.size]]) {
    const actual = header.getUint32(at, true)
    requireZip(actual === expected || (descriptor && actual === 0), 'A local ZIP length or checksum differs from the directory.')
  }
  const nameLength = header.getUint16(26, true)
  const extraLength = header.getUint16(28, true)
  requireZip(nameLength === entry.name.length, 'A local ZIP name differs from the directory.')
  const fields = await readPart(file, entry.localOffset + 30, nameLength + extraLength)
  requireZip(entryName(fields.subarray(0, nameLength)) === entry.name, 'A local ZIP name differs from the directory.')
  checkExtra(fields.subarray(nameLength))
  entry.dataOffset = entry.localOffset + 30 + fields.length
  const end = entry.dataOffset + entry.packed
  const gap = nextOffset - end
  requireZip(descriptor ? gap === 12 || gap === 16 : gap === 0, 'ZIP entries overlap, are truncated, or contain unlisted data.')
  if (descriptor) {
    const values = view(await readPart(file, end, gap))
    const base = gap - 12
    requireZip((base === 0 || values.getUint32(0, true) === 0x08074b50) &&
      values.getUint32(base, true) === entry.crc && values.getUint32(base + 4, true) === entry.packed &&
      values.getUint32(base + 8, true) === entry.size, 'Invalid ZIP data descriptor.')
  }
}

async function verifiedBlob(file: Blob, entry: Entry): Promise<Blob> {
  const part = file.slice(entry.dataOffset, entry.dataOffset + entry.packed)
  let crc = -1
  if (entry.method === 0) {
    // A stored entry can remain a slice of the selected local file for the entire session.
    for (let at = 0; at < part.size; at += IO_CHUNK) {
      crc = updateCRC(crc, await readPart(part, at, Math.min(IO_CHUNK, part.size - at)))
    }
    requireZip(((crc ^ -1) >>> 0) === entry.crc, 'A ZIP entry failed its checksum.')
    return part
  }
  let decoder: DecompressionStream
  try {
    decoder = new DecompressionStream('deflate-raw')
  } catch {
    throw new Error('This browser cannot open deflated ZIP files. Use a current browser or a ZIP saved with STORE compression.')
  }
  // A browser may feed a large Blob chunk into its native inflater in one go.
  // Split the compressed input so a falsely tiny declared length can only
  // expand a bounded chunk before the consumer can cancel the pipeline.
  const smallChunks = new TransformStream<Bytes, Bytes>({
    transform(bytes, controller) {
      for (let at = 0; at < bytes.length; at += 4096) {
        controller.enqueue(bytes.subarray(at, at + 4096))
      }
    }
  })
  const reader = part.stream().pipeThrough(smallChunks).pipeThrough(decoder).getReader()
  const result = new Uint8Array(entry.size)
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      requireZip(total + value.length <= entry.size, 'An expanded ZIP entry exceeds its declared length.')
      crc = updateCRC(crc, value)
      result.set(value, total)
      total += value.length
    }
    requireZip(total === entry.size, 'An expanded ZIP entry is shorter than declared.')
    requireZip(((crc ^ -1) >>> 0) === entry.crc, 'A ZIP entry failed its checksum.')
    return new Blob([result])
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
}

/** Validate all names, limits and byte ranges before expanding the first member. */
export async function readZipFiles(file: Blob, format: Format): Promise<Map<string, Blob>> {
  const { entries, offset } = await readDirectory(file, format)
  entries.sort((a, b) => a.localOffset - b.localOffset)
  requireZip(entries[0].localOffset === 0, 'The ZIP contains unlisted leading data.')
  for (let i = 0; i < entries.length; i++) {
    await checkLocal(file, entries[i], entries[i + 1]?.localOffset ?? offset)
  }
  const result = new Map<string, Blob>()
  for (const entry of entries) {
    result.set(entry.name, await verifiedBlob(file, entry))
  }
  return result
}

export async function readZip(file: Blob, format: Format): Promise<Map<string, Bytes>> {
  const files = await readZipFiles(file, format)
  const result = new Map<string, Bytes>()
  for (const [name, blob] of files) {
    result.set(name, new Uint8Array(await blob.arrayBuffer()))
    files.delete(name)
  }
  return result
}
