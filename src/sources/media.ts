import type { PhotoRef } from './types'

type MediaKind = NonNullable<PhotoRef['kind']>
type Extra = Record<string, unknown>
type Token = { start: number; end: number; locator: string; label: string }
type Attachment = { locator?: string; label: string; kind: MediaKind }

function record(value: unknown): Extra {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Extra : {}
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function isSpace(ch: string | undefined) {
  return ch === ' ' || ch === '\t'
}

function unescapePunctuation(value: string) {
  return value.replace(/\\([!-/:-@[-`{-~])/g, '$1')
}

// Accept single-line inline destinations only. A nested bracket, tag, control
// character or malformed title makes the source text ambiguous and stays intact.
function readImage(text: string, start: number, lineEnd: number): Token | undefined {
  const limit = Math.min(lineEnd, start + 8192)
  let i = start + 2
  while (i < limit && text[i] !== ']') {
    if (text[i] === '[' || text[i] === '<' || text[i] === '`') return
    if (text[i] === '\\') i++
    i++
  }
  if (i >= limit || text[i + 1] !== '(') return
  const label = unescapePunctuation(text.slice(start + 2, i))
  i += 2
  while (i < limit && isSpace(text[i])) i++
  const angle = text[i] === '<'
  if (angle) i++
  const destStart = i
  let depth = 0
  while (i < limit) {
    const ch = text[i]
    if (ch === '\\') {
      if (!text[i + 1] || !/[!-/:-@[-`{-~]/.test(text[i + 1])) return
      i += 2
      continue
    }
    if (angle && ch === '>') break
    if (ch === '[' || ch === ']' || ch === '<' || ch === '>' || text.charCodeAt(i) < 32) return
    if (!angle) {
      if (!depth && (ch === ')' || isSpace(ch))) break
      if (ch === '(') depth++
      if (ch === ')') depth--
      if (isSpace(ch) || ch === '"' || ch === "'") return
    }
    i++
  }
  if (i >= limit || depth || i === destStart) return
  const locator = unescapePunctuation(text.slice(destStart, i))
  if (angle) i++
  const afterDestination = i
  while (i < limit && isSpace(text[i])) i++
  if (i > afterDestination && (text[i] === '"' || text[i] === "'")) {
    const quote = text[i++]
    while (i < limit && text[i] !== quote) {
      if (text[i] === '[' || text[i] === '<') return
      if (text[i] === '\\') i++
      i++
    }
    if (i >= limit) return
    i++
    while (i < limit && isSpace(text[i])) i++
  }
  if (i >= limit || text[i] !== ')') return
  return { start, end: i + 1, label: label || 'Photo', locator }
}

/** Locations are UTF-16 offsets in the unmodified source, suitable for slice(). */
export function inlinePhotoTokens(text: string): Token[] {
  const tokens: Token[] = []
  if (!text.includes('![')) return tokens
  let fence = ''
  let codeTicks = 0
  let rawUntil = ''
  let linkDepth = 0
  let linkQuote = ''
  const formatTag = /<\/?(?:em|strong|b|i|u|s|del|ins|mark|small|sup|sub|span|br)(?:[ \t]+[\w:-]+(?:[ \t]*=[ \t]*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"'`=<>]+))?)*[ \t]*\/?>/iy
  for (const match of text.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
    const line = match[0].replace(/[\r\n]+$/, '')
    const lineStart = match.index!
    const lineEnd = lineStart + line.length
    if (rawUntil) {
      if (rawUntil === '\n' ? !line.trim() : line.toLowerCase().includes(rawUntil)) rawUntil = ''
      continue
    }
    const marker = /^ {0,3}(?:> ?)* {0,3}(?:(?:[-+*]|\d{1,9}[.)]) {1,4})?(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = ''
      continue
    }
    if (marker) {
      fence = marker[1]
      codeTicks = 0
      continue
    }
    if (!line.trim()) {
      codeTicks = 0
      linkDepth = 0
      linkQuote = ''
    }
    if (/^(?: {4}| {0,3}\t)/.test(line)) continue
    if (/^ {0,3}\[(?:\\.|[^\]\\]){1,999}\]:/.test(line)) continue
    for (let i = lineStart; i < lineEnd;) {
      const ch = text[i]
      if (linkDepth) {
        if (ch === '\\') { i += 2; continue }
        if (linkQuote) {
          if (ch === linkQuote) linkQuote = ''
        } else if (ch === '"' || ch === "'" || ch === '<') {
          linkQuote = ch === '<' ? '>' : ch
        } else if (ch === '(') linkDepth++
        else if (ch === ')') linkDepth--
        i++
      } else if (ch === '`') {
        const from = i++
        while (i < lineEnd && text[i] === '`') i++
        const run = i - from
        if (!codeTicks) codeTicks = run
        else if (codeTicks === run) codeTicks = 0
      } else if (codeTicks) {
        i++
      } else if (ch === '\\' && /[!-/:-@[-`{-~]/.test(text[i + 1] ?? '')) {
        i += 2
      } else if (ch === ']' && text[i + 1] === '(') {
        linkDepth = 1
        i += 2
      } else if (ch === '<' && /[a-z/!?]/i.test(text[i + 1] ?? '')) {
        // Inline formatting tags end before the surrounding Markdown resumes.
        formatTag.lastIndex = i
        if (formatTag.test(text)) {
          i = formatTag.lastIndex
          continue
        }
        // Skip ambiguous HTML, including text resembling Markdown in attributes.
        const tail = text.slice(i, lineEnd).toLowerCase()
        const block = /^<(pre|code|script|style|textarea)(?=[\s>])/.exec(tail)
        const end = tail.startsWith('<!--') ? '-->' : block ? '</' + block[1] + '>' : '\n'
        if (!tail.includes(end)) rawUntil = end
        break
      } else if (ch === '!' && text[i + 1] === '[') {
        const token = readImage(text, i, lineEnd)
        if (token) tokens.push(token)
        i = token?.end ?? i + 1
      } else {
        i++
      }
    }
  }
  return tokens
}

function attachment(value: unknown, fallback: MediaKind): Attachment | undefined {
  const item = record(value)
  const locator = string(value) ?? string(item.url)
  const title = string(item.title) ?? string(item.name)
  if (!locator && !title) return
  const type = string(item.type)?.toLowerCase().split('/')[0]
  const kind = type === 'image' || type === 'video' || type === 'audio' ? type : fallback
  const filename = locator && !/^data:/i.test(locator) ? locator.split(/[?#]/, 1)[0].split(/[/\\]/).pop() : undefined
  return { kind, label: title ?? (filename || (kind === 'image' ? 'Photo' : 'Attachment')), ...(locator && { locator }) }
}

function entryKey(entry: Attachment): string {
  return entry.kind + ':' + (entry.locator ?? entry.label)
}

/**
 * Each source position gets its own ID. Legacy and current fields can encode
 * the same placements; their multiplicities are reconciled only across fields.
 */
export function mediaRefs(text: string, extra: unknown, turnId: string, variant?: number): PhotoRef[] {
  const meta = record(extra)
  const owner = variant === undefined ? {} : { variant }
  const prefix = turnId + (variant === undefined ? ':saved:' : ':v' + variant + ':')
  const refs: PhotoRef[] = inlinePhotoTokens(text).map(token => ({
    ...token, ...owner, id: prefix + 'inline:' + token.start, kind: 'image', placement: 'inline',
  }))
  const seen = new Map<string, number>()
  function addField(field: string, values: unknown[], kind: MediaKind, gallery = false, selected?: number) {
    const previous = new Map(seen)
    values.forEach((value, index) => {
      const entry = attachment(value, kind)
      if (!entry) return
      const key = entryKey(entry)
      const count = previous.get(key) ?? 0
      if (count > 0) {
        previous.set(key, count - 1)
        return
      }
      seen.set(key, (seen.get(key) ?? 0) + 1)
      refs.push({
        ...owner, ...entry, id: prefix + field + ':' + index,
        placement: gallery ? 'gallery' : 'attachment',
        ...(gallery && { galleryIndex: index }),
        ...(gallery && selected !== undefined && { selected: index === selected }),
      })
    })
  }
  const media = Array.isArray(meta.media) ? meta.media : []
  const gallery = meta.media_display === 'gallery'
  const index = Number.isInteger(meta.media_index) ? meta.media_index as number : -1
  addField('media', media, 'file', gallery, index >= 0 && index < media.length ? index : undefined)
  const swipes = Array.isArray(meta.image_swipes) ? meta.image_swipes : []
  const active = string(meta.image)
  const activeIndex = active ? swipes.indexOf(active) : -1
  const uniqueActive = activeIndex >= 0 && swipes.lastIndexOf(active) === activeIndex
  addField('image_swipes', swipes, 'image', true, uniqueActive ? activeIndex : undefined)
  addField('image', [meta.image], 'image')
  addField('video', [meta.video], 'video')
  // Files are a separate collection. Only extra.file aliases extra.files.
  seen.clear()
  addField('files', Array.isArray(meta.files) ? meta.files : [], 'file')
  addField('file', [meta.file], 'file')
  return refs
}
