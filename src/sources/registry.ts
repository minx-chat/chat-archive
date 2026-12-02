import { isBerryExport, parseBerry } from './berry'
import { checkAbort, readBytes, SourceError, TEXT_LIMIT } from './bytes'
import { parseCard } from './card'
import { isSillyTavernHeader, parseSillyTavern } from './sillytavern'
import type { Chat, Detection, ImportIssue, ReadResult, SourceId } from './types'

const exportSteps = {
  'sillytavern-jsonl': 'In SillyTavern, open Manage chat files and choose Export JSONL.',
  'berry-janitor-raw': 'In the Berry JanitorAI extension, choose Download Chat Archive (.json).',
}
const unknown: Detection = {
  kind: 'unknown',
  instructions: `Choose a recognized local chat export. ${Object.values(exportSteps).join(' ')}`,
}
type Row = { value: unknown; line: number }
type Source = { detection: Detection; rows?: Iterable<Row>; berry?: Record<string, unknown> }

function chatFormat(adapter: SourceId): Detection {
  return { kind: 'chat', adapter, experimental: true, instructions: exportSteps[adapter] }
}

function* jsonLines(raw: string): Generator<Row> {
  let foundHeader = false
  let line = 1
  let offset = 0
  while (offset < raw.length) {
    const newline = raw.indexOf('\n', offset)
    const end = newline < 0 ? raw.length : newline
    const content = raw.slice(offset, end).trim()
    if (content) {
      let value: unknown
      try {
        value = JSON.parse(content)
      } catch {
        if (foundHeader) {
          throw new SourceError('invalid-json-line', `Line ${line} is incomplete or invalid JSON. ${exportSteps['sillytavern-jsonl']}`, { line })
        }
        throw new SourceError('unreadable-source', `The file could not be read as a JSON document or JSON lines. ${unknown.instructions}`)
      }
      if (!foundHeader) {
        if (!isSillyTavernHeader(value)) return
        foundHeader = true
      }
      yield { line, value }
    }
    line++
    offset = end + 1
  }
}

function* withHeader(header: Row, messages: Generator<Row>) {
  yield header
  yield* messages
}

function inspectText(raw: string): Source {
  if (!raw.trim()) throw new SourceError('empty', 'The selected chat export is empty.')
  let doc: unknown
  let whole = true
  try {
    doc = JSON.parse(raw)
  } catch {
    whole = false
  }
  if (whole) {
    const berry = isBerryExport(doc) ? doc : undefined
    if (berry && isSillyTavernHeader(doc)) {
      return { detection: { kind: 'ambiguous', instructions: `The file contains a SillyTavern header and a Berry chatMessages list. ${unknown.instructions}` } }
    }
    if (berry) return { detection: chatFormat('berry-janitor-raw'), berry }
    if (isSillyTavernHeader(doc)) {
      const firstText = raw.search(/\S/)
      let line = 1
      for (let i = 0; i < firstText; i++) if (raw[i] === '\n') line++
      return { detection: chatFormat('sillytavern-jsonl'), rows: [{ value: doc, line }] }
    }
    return { detection: unknown }
  }
  const rows = jsonLines(raw)
  const first = rows.next()
  if (!first.done) {
    return { detection: chatFormat('sillytavern-jsonl'), rows: withHeader(first.value, rows) }
  }
  return { detection: unknown }
}

async function hash(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new SourceError('secure-context', 'Open the viewer using HTTPS or localhost to verify the original file.')
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
}

export interface SourceRequest {
  file: File
  detectOnly: boolean
  allowExperimental: boolean
}

const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10]

async function readBinaryHeader(file: File, detectOnly: boolean, signal?: AbortSignal): Promise<Detection | undefined> {
  const head = await readBytes(file.slice(0, 8), 8, signal)
  if (head[0] === 80 && head[1] === 75 &&
      ((head[2] === 3 && head[3] === 4) || (head[2] === 5 && head[3] === 6) || (head[2] === 7 && head[3] === 8))) {
    return { kind: 'zip', instructions: 'Choose Open saved archive to read a Chat Archive ZIP.' }
  }
  if (pngSignature.every((byte, index) => head[index] === byte)) {
    if (detectOnly) {
      try {
        await parseCard(file, signal)
        return { kind: 'card', instructions: 'Open the chat export, then pair the character card separately.' }
      } catch {
        checkAbort(signal)
      }
    }
    return { kind: 'unknown', instructions: 'This is a PNG image. Choose a chat export to read dialogue. A character card can be paired separately.' }
  }
}

export async function processSource(request: SourceRequest, signal?: AbortSignal): Promise<ReadResult> {
  let detection = unknown
  try {
    const binary = await readBinaryHeader(request.file, request.detectOnly, signal)
    if (binary) return { status: 'rejected', detection: binary, issues: [{ code: 'binary-file', severity: 'error', message: binary.instructions }] }
    const bytes = await readBytes(request.file, TEXT_LIMIT, signal)
    let raw: string
    try {
      raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      throw new SourceError('encoding', 'The chat file contains invalid UTF-8 text. Export the chat again as UTF-8.')
    }
    const source = inspectText(raw)
    detection = source.detection
    if (detection.kind !== 'chat') throw new SourceError(detection.kind, detection.instructions)
    // Current group, solo and older files can share a header. Determine the
    // exercised capability set from the turns before claiming tested support.
    const needsTranscript = !!source.rows || (!request.detectOnly && request.allowExperimental)
    const identity = needsTranscript && !request.detectOnly ? await hash(bytes) : ''
    checkAbort(signal)
    let chat: Chat | undefined
    if (source.rows) {
      chat = parseSillyTavern(source.rows, request.file, identity)
      detection = { ...detection, experimental: chat.experimental === true }
    }
    if (detection.experimental && !request.allowExperimental) {
      return { status: 'needs-review', detection, issues: [{ code: 'experimental', severity: 'warning', message: 'Choose to preview this experimental source reader.' }] }
    }
    if (request.detectOnly) return { status: 'needs-review', detection, issues: [] }
    if (!chat && source.berry) chat = parseBerry(source.berry, request.file, identity)
    if (!chat) throw new SourceError('unknown', unknown.instructions)
    const issues: ImportIssue[] = chat.warnings.map(message => ({ code: 'source-warning', severity: 'warning', message }))
    return { status: issues.length ? 'needs-review' : 'ok', detection, chat, issues }
  } catch (error) {
    checkAbort(signal)
    const issue: ImportIssue = error instanceof SourceError
      ? { code: error.code, message: error.message, severity: 'error', ...error.location }
      : { code: 'read-failed', message: 'This export could not be read. Select a fresh local export.', severity: 'error' }
    return { status: 'rejected', detection, issues: [issue] }
  }
}
