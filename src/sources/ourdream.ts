import { SourceError } from './bytes'
import type { Chat, Turn } from './types'

// Exporter 1.0 writes a blank line between labeled paragraphs. Its inner
// dialogue prefix replaces a source prefix and may have no space after it.
const paragraphs = /(^|\r?\n\r?\n)(?:\[(User|Character|Narrative)\]: |\[(Inner Dialogue)\]: ?)/g
const defaultName = /^ourdream_chat_export(?: \(\d+\))?\.txt$/i
const maxParagraphs = 100_000

export function isOurDreamExport(text: string, filename: string): boolean {
  if (!/\.txt$/i.test(filename) || text.includes('\0')) return false
  const matches = text.matchAll(paragraphs)
  const first = matches.next().value
  if (!first || first.index !== 0 || first[1] !== '') return false
  if (defaultName.test(filename)) return true

  // A renamed file with only ordinary speaker labels also fits manually
  // copied dialogue. Leave that case to the speaker-review workflow.
  const labels = new Set([first[2] ?? first[3]])
  for (const match of matches) {
    labels.add(match[2] ?? match[3])
    if (labels.size > 1 && (labels.has('Narrative') || labels.has('Inner Dialogue'))) return true
  }
  return false
}

export function parseOurDream(text: string, file: File, identity: string): Chat {
  if (text.includes('\0')) throw new SourceError('ourdream-binary', 'Select the plain-text file from Download Chat as File.')
  const matches = text.matchAll(paragraphs)
  let current = matches.next().value
  if (!current || current.index !== 0 || current[1] !== '') {
    throw new SourceError('ourdream-label', 'The file needs a leading role label from OurDream Chat Exporter. Choose its original TXT download.')
  }

  const turns: Turn[] = []
  while (current) {
    const index = turns.length
    if (index >= maxParagraphs) {
      throw new SourceError('ourdream-too-many-paragraphs', 'This file exceeds the reader limit of 100,000 labeled paragraphs.')
    }
    const next = matches.next().value
    const label = current[2] ?? current[3]
    const isUser = label === 'User'
    const retainLabel = label === 'Narrative' || label === 'Inner Dialogue'
    const start = current.index + (retainLabel ? current[1].length : current[0].length)
    turns.push({
      id: `${identity}-r${index}`, sourceIndex: index, sourceRole: label,
      role: isUser ? 'user' : 'assistant', name: isUser ? 'You' : 'Character',
      text: text.slice(start, next?.index ?? text.length), photos: [],
    })
    current = next
  }
  return {
    title: defaultName.test(file.name) ? 'OurDream conversation' : file.name.replace(/\.txt$/i, ''),
    source: 'OurDream Chat Exporter TXT', sourceId: identity, adapterId: 'ourdream-generdio-txt',
    adapterVersion: '1.0', experimental: true, ordering: 'source', turns, solo: false,
    warnings: [
      'The exporter saves each character paragraph separately and only the first paragraph of each user message. Check the beginning and end against your chat.',
      'The file has no participant names, dates or photos. Confirm who spoke before sending a one-to-one chat to Minx.',
      'A role label typed after a blank line can look like a new paragraph from that speaker. Check any quoted dialogue.',
    ],
  }
}
