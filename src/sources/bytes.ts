export const TEXT_LIMIT = 32 * 1024 * 1024
export const IMAGE_LIMIT = 16 * 1024 * 1024

export class SourceError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly location: { line?: number; row?: number } = {},
  ) {
    super(message)
    this.name = 'SourceError'
  }
}

export function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('Opening the local file was cancelled.', 'AbortError')
}

export async function readBytes(file: Blob, limit: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  checkAbort(signal)
  if (file.size > limit) {
    throw new SourceError('file-too-large', `Choose a file no larger than ${limit / 1024 / 1024} MiB.`)
  }
  let bytes: ArrayBuffer
  try {
    bytes = await file.arrayBuffer()
  } catch {
    throw new SourceError('file-unavailable', 'This file could not be read. Select the local file again.')
  }
  checkAbort(signal)
  return new Uint8Array(bytes)
}

export function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export async function sourceHash(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new SourceError('secure-context', 'Open the viewer using HTTPS or localhost to verify the original file.')
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
}
