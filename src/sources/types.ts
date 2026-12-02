export interface PhotoRef {
  id: string
  label: string
  variant?: number
  start?: number
  end?: number
  kind?: 'image' | 'audio' | 'video' | 'file'
  locator?: string
  galleryIndex?: number
  selected?: boolean
  placement?: 'inline' | 'attachment' | 'gallery'
}

export interface Turn {
  id: string
  role: 'user' | 'assistant' | 'other'
  name: string
  text: string
  photos: PhotoRef[]
  variant?: number
  variants?: string[]
  hidden?: boolean
  time?: string
  attachments?: PhotoRef[]
  sourceIndex?: number
  sourceRecordId?: string
  sourceRole?: string
  sourceSwipeId?: number
  variantTimes?: (string | null)[]
  displayText?: string
}

export interface Chat {
  title: string
  source: string
  turns: Turn[]
  warnings: string[]
  solo: boolean
  experimental?: boolean
  sourceId?: string
  adapterId?: SourceId | 'candy-copied-text' | 'ourdream-copied-text' | 'manual-copied-text'
  adapterVersion?: string
  ordering?: 'source' | 'chronological'
  links?: { label: string; kind: 'checkpoint' | 'parent'; turnId?: string }[]
  profileRefs?: { role: 'user' | 'assistant'; locator: string }[]
}

export interface CharacterSummary {
  name: string
  persona: string
}

export type SourceId = 'sillytavern-jsonl' | 'berry-janitor-raw' | 'candy-turbo-text' | 'ourdream-generdio-txt'
export type Detection =
  | { kind: 'chat'; adapter: SourceId; experimental: boolean; instructions: string }
  | { kind: 'card' | 'zip' | 'unknown' | 'ambiguous'; instructions: string }

export interface ImportIssue {
  code: string
  severity: 'warning' | 'error'
  message: string
  line?: number
  row?: number
}

export type ReadResult =
  | { status: 'ok' | 'needs-review'; detection: Detection; chat: Chat; issues: ImportIssue[] }
  | { status: 'needs-review' | 'rejected'; detection: Detection; issues: ImportIssue[]; chat?: never }
