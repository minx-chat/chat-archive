import { checkAbort } from './bytes'
import { parseCard as readCard } from './card'
import { processSource, type SourceRequest } from './registry'
import SourceWorker from './source-worker?worker&inline'
import type { CharacterSummary, Chat, Detection, ReadResult } from './types'

export * from './types'
export { buildCopiedChat, parseCopiedText, type CopiedProvider, type CopiedTurn } from './copied'

function inLocalWorker<T>(
  request: SourceRequest | { card: File },
  fallback: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  checkAbort(signal)
  if (typeof Worker === 'undefined') return fallback()
  return new Promise((resolve, reject) => {
    const worker = new SourceWorker({ name: 'local-chat-reader' })
    function release() {
      signal?.removeEventListener('abort', abort)
      worker.terminate()
    }
    function abort() {
      release()
      reject(new DOMException('Opening the local file was cancelled.', 'AbortError'))
    }
    worker.onmessage = (event: MessageEvent<{ result: T } | { error: string }>) => {
      release()
      if ('error' in event.data) reject(new Error(event.data.error))
      else resolve(event.data.result)
    }
    worker.onerror = () => {
      release()
      reject(new Error('The local reader could not start. Reopen the viewer and select the file again.'))
    }
    worker.onmessageerror = () => {
      release()
      reject(new Error('The local reader could not return this chat. Select the file again.'))
    }
    signal?.addEventListener('abort', abort, { once: true })
    try {
      worker.postMessage(request)
    } catch {
      release()
      reject(new Error('The local reader could not open this file.'))
    }
  })
}

function openSource(request: SourceRequest, signal?: AbortSignal): Promise<ReadResult> {
  return inLocalWorker(request, () => processSource(request, signal), signal)
}

export async function parseCard(file: File, signal?: AbortSignal): Promise<CharacterSummary> {
  return inLocalWorker({ card: file }, () => readCard(file, signal), signal)
}

export async function detectFormat(file: File, signal?: AbortSignal): Promise<Detection> {
  const result = await openSource({ file, detectOnly: true, allowExperimental: false }, signal)
  return result.detection
}

export async function readSource(file: File, options: { signal?: AbortSignal; allowExperimental?: boolean } = {}): Promise<ReadResult> {
  return openSource({ file, detectOnly: false, allowExperimental: options.allowExperimental === true }, options.signal)
}

export async function parseChat(file: File, signal?: AbortSignal): Promise<Chat> {
  const result = await readSource(file, { allowExperimental: true, signal })
  if (!result.chat) throw new Error(result.issues[0].message)
  return result.chat
}
