const ambiguous = 'This reply still contains an ambiguous photo address. Omit the message from the transfer or correct its image markup in the source.'
const escapedPunctuation = /\\([!-/:-@[-\x60{-~])/g
const entityValues: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' }

function knownAddress(raw: string, locators: Set<string>) {
  if (locators.has(raw)) return true
  const normalized = raw.replace(escapedPunctuation, '$1').replace(/&(amp|quot|apos|lt|gt|#\d{1,8}|#x[\da-f]{1,6});/gi, (entity, key: string) => {
    if (key[0] !== '#') return entityValues[key.toLowerCase()]
    const hex = key[1]?.toLowerCase() === 'x'
    const point = Number.parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10)
    return point <= 0x10ffff ? String.fromCodePoint(point) : entity
  })
  return locators.has(normalized)
}

function maskCodeBlocks(text: string) {
  let fence = ''
  let canIndent = true
  return text.replace(/[^\r\n]+|(?:\r\n|\r|\n){2,}/g, line => {
    if (/^[\r\n]/.test(line)) {
      canIndent = true
      return line
    }
    const marker = /^ {0,3}(?:> ?)* {0,3}(?:(?:[-+*]|\d{1,9}[.)]) {1,4})?(\x60{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = ''
      return ' '.repeat(line.length)
    }
    if (marker) {
      fence = marker[1]
      canIndent = true
      return ' '.repeat(line.length)
    }
    if (canIndent && /^(?: {4}| {0,3}\t)/.test(line)) return ' '.repeat(line.length)
    canIndent = !line.trim()
    return line
  })
}

/** Closing delimiter lookup avoids treating an unmatched tick as the beginning of a code example. */
function codeSpanEnds(text: string) {
  const ends = new Map<number, number>()
  const previous = new Map<number, number>()
  for (const match of text.matchAll(/\x60+|(?:\r\n|\r|\n)[ \t]*(?:\r\n|\r|\n)/g)) {
    if (match[0].charCodeAt(0) !== 96) {
      previous.clear()
    } else {
      const length = match[0].length
      const open = previous.get(length)
      if (open !== undefined) ends.set(open, match.index + length)
      previous.set(length, match.index)
    }
  }
  return ends
}

// Read only the destination. An unusual or incomplete title still leaves the
// address exposed in the outgoing text. No URL is resolved or opened.
function destination(text: string, from: number) {
  let at = from
  while (at < text.length && /\s/.test(text[at])) at++
  const angle = text[at] === '<'
  if (angle) at++
  const start = at
  let depth = 0
  while (at < text.length) {
    const ch = text[at]
    if (ch === '\\' && at + 1 < text.length) { at += 2; continue }
    if (angle ? ch === '>' || /[\r\n]/.test(ch) : /\s/.test(ch) || ch === ')' && depth === 0) break
    if (ch === '(') depth++
    if (ch === ')') depth--
    at++
  }
  const raw = text.slice(start, at)
  return { raw, end: angle && text[at] === '>' ? at + 1 : at }
}

// Skip a complete link title so an example in ordinary link metadata remains ordinary text.
const titleAndClose = /[ \t\r\n]*(?:(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\((?:\\[\s\S]|[^)\\])*\))[ \t\r\n]*)?\)/y
const definitionTitle = /[ \t]+(?:"(?:\\[^\n]|[^"\\\n])*"|'(?:\\[^\n]|[^'\\\n])*'|\((?:\\[^\n]|[^)\\\n])*\))[ \t]*(?=\n|$)/y
const otherLabel = /\[((?:\\[^\r\n]|[^[\]\\]){0,999})\]/y

function labelKey(value: string) {
  return value.length <= 999 ? value.replace(escapedPunctuation, '$1').trim().replace(/\s+/g, ' ').toLowerCase() : ''
}

function htmlTag(text: string, start: number, locators: Set<string>) {
  const name = /<\/?([a-z][\w:-]*)(?=[\s/>])/iy
  name.lastIndex = start
  const tag = name.exec(text)
  if (!tag) return start + 1
  const element = tag[1].toLowerCase()
  const attrs = /[^\s=/>]+/y
  let at = name.lastIndex
  while (at < text.length) {
    if (text[at] === '>') return at + 1
    if (text[at] === '<') return at
    if (/\s|\//.test(text[at])) { at++; continue }
    attrs.lastIndex = at
    const attribute = attrs.exec(text)
    if (!attribute) { at++; continue }
    at = attrs.lastIndex
    while (at < text.length && /\s/.test(text[at])) at++
    if (text[at] !== '=') continue
    at++
    while (at < text.length && /\s/.test(text[at])) at++
    const quote = text[at] === "'" || text[at] === '"' ? text[at++] : undefined
    const from = at
    while (at < text.length && (quote ? text[at] !== quote : !/[\s>]/.test(text[at]))) at++
    const raw = text.slice(from, at).trim()
    if (quote && text[at] === quote) at++
    const key = attribute[0].toLowerCase()
    if ((element === 'img' || element === 'source') && (key === 'src' || key === 'data-src') && knownAddress(raw, locators)) throw new Error(ambiguous)
    if ((element === 'img' || element === 'source') && (key === 'srcset' || key === 'data-srcset')) {
      if (knownAddress(raw, locators)) throw new Error(ambiguous)
      for (const item of raw.split(',')) {
        const address = /^\s*(\S+)/.exec(item)?.[1]
        if (address && knownAddress(address, locators)) throw new Error(ambiguous)
      }
    }
  }
  return at
}

/** Check only image positions against exact source addresses. Ordinary URLs may be authored dialogue. */
export function checkResidualPhotoMarkup(text: string, locators: Set<string>): void {
  if (text.length > 16000) throw new Error('A message exceeds the 16,000 character limit.')
  if (!locators.size || !text.includes('<') && !text.includes('![')) return
  const input = maskCodeBlocks(text.replace(/\r\n?/g, '\n'))
  const codeEnds = codeSpanEnds(input)
  const possibleDefinitions = new Set<number>()
  for (const match of input.matchAll(/^(?: {0,3}>[ \t]?)* {0,3}(?=\[)/gm)) possibleDefinitions.add(match.index + match[0].length)
  const imageLabels = new Set<string>()
  const privateDefinitions = new Set<string>()
  const brackets: { start: number; image: boolean }[] = []
  for (let at = 0; at < input.length;) {
    const ch = input[at]
    if (ch === '\\' && /[!-/:-@[-\x60{-~]/.test(input[at + 1] ?? '')) { at += 2; continue }
    if (input.charCodeAt(at) === 96) {
      const end = codeEnds.get(at)
      if (end) at = end
      else while (input.charCodeAt(at) === 96) at++
      continue
    }
    if (ch === '<') {
      if (input.startsWith('<!--', at)) {
        const end = input.indexOf('-->', at + 4)
        if (end >= 0) { at = end + 3; continue }
      }
      at = htmlTag(input, at, locators)
      continue
    }
    const image = ch === '!' && input[at + 1] === '['
    if (ch === '[' || image) {
      if (image) at++
      brackets.push({ start: at, image })
      at++
      continue
    }
    if (ch !== ']') { at++; continue }
    const opener = brackets.pop()
    const close = at++
    if (!opener) continue
    if (input[at] === '(') {
      const address = destination(input, at + 1)
      if (opener.image && knownAddress(address.raw, locators)) throw new Error(ambiguous)
      titleAndClose.lastIndex = address.end
      at = titleAndClose.test(input) ? titleAndClose.lastIndex : address.end
      continue
    }
    const key = close - opener.start <= 1000 ? labelKey(input.slice(opener.start + 1, close)) : ''
    if (!opener.image && input[at] === ':' && possibleDefinitions.has(opener.start)) {
      const address = destination(input, at + 1)
      if (key && knownAddress(address.raw, locators)) privateDefinitions.add(key)
      at = address.end
      definitionTitle.lastIndex = at
      if (definitionTitle.test(input)) at = definitionTitle.lastIndex
    } else if (opener.image) {
      otherLabel.lastIndex = at
      const explicit = otherLabel.exec(input)
      const imageKey = explicit?.[1] ? labelKey(explicit[1]) : key
      if (imageKey) imageLabels.add(imageKey)
      if (explicit) at = otherLabel.lastIndex
    }
  }
  for (const key of privateDefinitions) if (imageLabels.has(key)) throw new Error(ambiguous)
}
