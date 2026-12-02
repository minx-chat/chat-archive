import { describe, expect, it } from 'vitest'
import { unzipSync, zipSync } from 'fflate'
import { readZip, readZipFiles, streamZip, writeZip } from './zip'

const manifest = new TextEncoder().encode('{"format":"example"}')
const path = 'media/' + 'ab'.repeat(32)
const options = { mtime: new Date(2000, 0, 1) }
const fixture = (entries: Record<string, Uint8Array>) =>
  new Uint8Array(zipSync(entries, { ...options, level: 6 }))
const directory = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset).getUint32(bytes.length - 6, true)

describe('bounded ZIP files', () => {
  it('writes ordinary STORE entries and no account-specific ZIP metadata', async () => {
    const entries = new Map([['import.json', manifest], [path, Uint8Array.of(0, 255)]])
    const archive = writeZip(entries, 'transfer')
    const bytes = new Uint8Array(await archive.arrayBuffer())
    expect(new DataView(bytes.buffer).getUint16(8, true)).toBe(0)
    expect(Object.keys(unzipSync(bytes)).sort()).toEqual(['import.json', path].sort())
    expect(unzipSync(bytes)[path]).toEqual(Uint8Array.of(0, 255))
    expect(await readZip(archive, 'transfer')).toEqual(entries)
    expect(new Uint8Array(await writeZip(entries, 'transfer').arrayBuffer())).toEqual(bytes)
  })

  it('reads an ordinary deflated portable ZIP and retains every original byte', async () => {
    const original = new TextEncoder().encode('Hello 🌻\r\n'.repeat(50))
    const bytes = fixture({ 'manifest.json': manifest, 'originals/o1': original })
    const entries = await readZip(new Blob([bytes]), 'archive')
    expect(entries.get('originals/o1')).toEqual(original)
  })

  it.each(['../manifest.json', 'originals/o1', 'media/../o1', 'media/file.png', 'IMPORT.JSON'])(
    'rejects an unregistered transfer path %s', async (name) => {
      await expect(readZip(new Blob([fixture({ 'import.json': manifest, [name]: manifest })]), 'transfer')).rejects.toThrow()
    })

  it('rejects duplicate directory names and mismatched local names', async () => {
    const entries = { 'manifest.json': manifest, 'originals/o1': manifest, 'originals/o2': manifest }
    const bytes = fixture(entries)
    const byteMarker = new TextEncoder().encode('originals/o2')
    const positions = Array.from(bytes.keys()).filter(i => byteMarker.every((v, j) => bytes[i+j] === v))
    expect(positions).toHaveLength(2)
    bytes[positions[0] + 11] = 49
    await expect(readZip(new Blob([bytes]), 'archive')).rejects.toThrow(/local ZIP name/)
    bytes[positions[1] + 11] = 49
    await expect(readZip(new Blob([bytes]), 'archive')).rejects.toThrow(/Duplicate/)
  })

  it('rejects unsupported methods, flags, non-regular files and inconsistent CRCs', async () => {
    for (const change of ['method', 'encryption', 'crc', 'symlink']) {
      const bytes = fixture({ 'import.json': manifest })
      const view = new DataView(bytes.buffer)
      const central = directory(bytes)
      if (change === 'method') { view.setUint16(8, 99, true); view.setUint16(central + 10, 99, true) }
      if (change === 'encryption') { view.setUint16(6, 1, true); view.setUint16(central + 8, 1, true) }
      if (change === 'crc') { view.setUint32(14, 0, true); view.setUint32(central + 16, 0, true) }
      if (change === 'symlink') { bytes[central + 5] = 3; view.setUint32(central + 38, 0xa1ff0000, true) }
      await expect(readZip(new Blob([bytes]), 'transfer')).rejects.toThrow()
    }
  })

  it('rejects a declared excess before inflating, or an inaccurate expanded length', async () => {
    for (const declared of [1, 2 * 1024 * 1024 + 1]) {
      const bytes = fixture({ 'import.json': manifest })
      const view = new DataView(bytes.buffer)
      view.setUint32(22, declared, true)
      view.setUint32(directory(bytes) + 24, declared, true)
      await expect(readZip(new Blob([bytes]), 'transfer')).rejects.toThrow()
    }
  })

  it('refuses a transfer with no manifest or an over-budget manifest on write', async () => {
    expect(() => writeZip(new Map([[path, manifest]]), 'transfer')).toThrow()
    expect(() => writeZip(new Map([['import.json', new Uint8Array(2 * 1024 * 1024 + 1)]]), 'transfer')).toThrow()
    await expect(readZip(new Blob([fixture({ [path]: manifest })]), 'transfer')).rejects.toThrow()
  })

  it('applies its input, directory and fallback download budgets', async () => {
    const megabyte = new Blob([new Uint8Array(1024 * 1024)])
    await expect(readZip(new Blob(Array(257).fill(megabyte)), 'archive')).rejects.toThrow(/256 MiB/)
    const bytes = fixture({ 'import.json': manifest })
    new DataView(bytes.buffer).setUint32(bytes.length - 10, 1024 * 1024 + 1, true)
    await expect(readZip(new Blob([bytes]), 'transfer')).rejects.toThrow(/1 MiB/)
    const block = new Uint8Array(32 * 1024 * 1024)
    expect(() => writeZip(new Map([['manifest.json', manifest], ['originals/o1', block], ['originals/o2', block]]), 'archive')).toThrow(/64 MiB/)
  })
})

describe('file-handle ZIP saves', () => {
  const files = new Map([['manifest.json', new Blob([manifest])], ['originals/o1', new Blob(['Indoor picnic\r\n'])]])

  it('produces standard STORE descriptors, verifies file slices and closes the sink', async () => {
    const chunks: Blob[] = []
    let closed = false
    const sink = new WritableStream<Uint8Array>({ write(bytes) { chunks.push(new Blob([new Uint8Array(bytes)])) }, close() { closed = true } })
    await streamZip(files, 'archive', sink)
    expect(closed).toBe(true)
    const zip = new Blob(chunks)
    expect(unzipSync(new Uint8Array(await zip.arrayBuffer()))['manifest.json']).toEqual(manifest)
    const entries = await readZipFiles(zip, 'archive')
    expect(await entries.get('originals/o1')?.text()).toBe('Indoor picnic\r\n')
    const deflated = await readZipFiles(new Blob([fixture({ 'manifest.json': manifest })]), 'archive')
    expect(await deflated.get('manifest.json')?.text()).toBe('{"format":"example"}')
  })

  it('streams more than 64 MiB without buffering the complete download', async () => {
    const megabyte = new Blob([new Uint8Array(1024 * 1024)])
    const original = new Blob(Array(32).fill(megabyte))
    let total = 0
    let largestWrite = 0
    const sink = new WritableStream<Uint8Array>({ write(bytes) {
      total += bytes.length
      largestWrite = Math.max(largestWrite, bytes.length)
    } })
    await streamZip(new Map([['manifest.json', files.get('manifest.json')!], ['originals/o1', original], ['originals/o2', original]]), 'archive', sink)
    expect(total).toBeGreaterThan(64 * 1024 * 1024)
    expect(largestWrite).toBeLessThan(2 * 1024 * 1024)
  })

  it('rejects an oversized wire length before writing any bytes', async () => {
    const megabyte = new Blob([new Uint8Array(1024 * 1024)])
    const original = new Blob(Array(32).fill(megabyte))
    const oversized = new Map([['manifest.json', new Blob()]])
    for (let n = 0; n < 8; n++) oversized.set('originals/o'+n, original)
    let wrote = false
    const sink = new WritableStream<Uint8Array>({ write() { wrote = true } })
    await expect(streamZip(oversized, 'archive', sink)).rejects.toThrow(/256 MiB/)
    expect(wrote).toBe(false)
  })

  it('aborts on cancellation and reports a late write failure', async () => {
    const control = new AbortController()
    let aborted = false
    let closed = false
    const sink = new WritableStream<Uint8Array>({
      write() { control.abort(new Error('cancelled')) },
      abort() { aborted = true },
      close() { closed = true }
    })
    await expect(streamZip(files, 'archive', sink, control.signal)).rejects.toThrow(/cancelled/)
    expect(aborted).toBe(true)
    expect(closed).toBe(false)
    let writes = 0
    const failingSink = new WritableStream<Uint8Array>({ write() { if (++writes === 3) throw new Error('disk full') } })
    await expect(streamZip(files, 'archive', failingSink)).rejects.toThrow(/disk full/)
    expect(writes).toBe(3)
  })

  it('aborts the sink when a later source cannot be read', async () => {
    class Unreadable extends Blob {
      override slice(): Blob { throw new Error('source disconnected') }
    }
    let writes = 0
    let aborted = false
    const disconnected = new Map(files)
    disconnected.set('originals/o2', new Unreadable(['lost']))
    const sink = new WritableStream<Uint8Array>({ write() { writes++ }, abort() { aborted = true } })
    await expect(streamZip(disconnected, 'archive', sink)).rejects.toThrow(/source disconnected/)
    expect(writes).toBeGreaterThan(0)
    expect(aborted).toBe(true)
  })
})
