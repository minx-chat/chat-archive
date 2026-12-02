import type { Chat } from '../sources/index'

export interface Placement {
  id: string
  turnId: string
  refId?: string
  variant?: number
  ordinal: number
  file: File
}

export interface Session {
  chat: Chat
  card?: { name: string; persona: string }
  originals: File[]
  placements: Placement[]
}

export const MiB = 1024 * 1024
export const hashPattern = /^[a-f0-9]{64}$/
export const utf8 = new TextEncoder()

export function requireValue(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

export function record(item: unknown): item is Record<string, unknown> {
  return typeof item === 'object' && item !== null && !Array.isArray(item)
}

export function shape(item: unknown, required: string[], optional: string[] = []): asserts item is Record<string, unknown> {
  requireValue(record(item) && required.every(key => Object.hasOwn(item, key)) &&
    Object.keys(item).every(key => required.includes(key) || optional.includes(key)),
  'The manifest contains missing or unrecognized fields.')
}

export function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
}

export function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

export function parseManifest(bytes: Uint8Array | undefined, filename: string): unknown {
  requireValue(bytes, 'This file is missing ' + filename + '.')
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new Error(filename + ' must contain valid UTF-8 JSON.')
  }
}

export async function digest(bytes: Uint8Array<ArrayBuffer>) {
  const raw = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(raw, byte => byte.toString(16).padStart(2, '0')).join('')
}
