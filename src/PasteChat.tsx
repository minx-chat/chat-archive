import { useEffect, useRef, useState } from 'react'
import { buildCopiedChat, parseCopiedText, type CopiedProvider, type CopiedTurn } from './sources/copied'
import { readBytes, TEXT_LIMIT } from './sources/bytes'
import { readSource } from './sources'
import { isOurDreamExport } from './sources/ourdream'
import type { Session } from './archive'
import { candySaverGuide, Icon, Modal } from './ViewerChrome'
import './paste-chat.css'

export type CopyEntry = { provider: CopiedProvider; file?: File; manual?: boolean }
type Row = CopiedTurn & { key: number; assigned: boolean }
type Props = {
  entry: CopyEntry
  onOpen: (session: Session) => void
  onDirty: () => void
  onBack: () => void
}
const pageSize = 20
const plainType = 'text/plain;charset=utf-8'
const textFile = (text: string, name: string) => new File([text], name, { type: plainType })
// DOM selection offsets count CRLF as one character. Keep the source's line endings in the archive.
function sourceOffset(raw: string, visibleOffset: number) {
  let offset = visibleOffset
  for (let index = raw.indexOf('\r\n'); index >= 0 && index < offset; index = raw.indexOf('\r\n', index + 2))
    offset++
  return offset
}
function preserveLineEndings(raw: string, edited: string) {
  if (!raw.includes('\r')) return edited
  const before = raw.replace(/\r\n?/g, '\n')
  let start = 0
  while (start < before.length && start < edited.length && before[start] === edited[start]) start++
  let tail = 0
  while (
    tail < before.length - start &&
    tail < edited.length - start &&
    before[before.length - tail - 1] === edited[edited.length - tail - 1]
  )
    tail++
  return (
    raw.slice(0, sourceOffset(raw, start)) +
    edited.slice(start, edited.length - tail) +
    raw.slice(sourceOffset(raw, before.length - tail))
  )
}
const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'The transcript could not be opened.'

export default function PasteChat({ entry, onOpen, onDirty, onBack }: Props) {
  const [provider, setProvider] = useState(entry.provider)
  const [mineName, setMineName] = useState('You')
  const [characterName, setCharacterName] = useState('')
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [original, setOriginal] = useState<File | null>(null)
  const [fromDisk, setFromDisk] = useState(false)
  const [rows, setRows] = useState<Row[]>([])
  const [step, setStep] = useState<'setup' | 'review'>('setup')
  const [sourceChanged, setSourceChanged] = useState(true)
  const [reviewChanged, setReviewChanged] = useState(false)
  const [rebuild, setRebuild] = useState<'copy' | 'manual' | null>(null)
  const [manual, setManual] = useState(!!entry.manual)
  const [pairConfirmed, setPairConfirmed] = useState(false)
  const [page, setPage] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const nextKey = useRef(1)
  const filePicker = useRef<HTMLInputElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const mounted = useRef(false)
  const loadRevision = useRef(0)
  const locked = useRef(false)
  const readAbort = useRef<AbortController | null>(null)
  const reviewedSource = useRef<{
    provider: CopiedProvider
    mineName: string
    characterName: string
    text: string
    original: File | null
    fromDisk: boolean
    manual: boolean
  } | null>(null)
  const fallbackTitle = characterName.trim() ? 'Conversation with ' + characterName.trim() : 'Copied conversation'
  const unresolved = rows.filter(
    (row) => !row.assigned || !row.text.trim() || (row.role === 'other' && !row.label.trim()),
  ).length
  const hasOther = rows.some((row) => row.role === 'other')
  const pages = Math.max(1, Math.ceil(rows.length / pageSize))

  function changed() {
    setSourceChanged(true)
    setPairConfirmed(false)
    setError('')
    onDirty()
  }
  async function readTextFile(file: File) {
    const revision = ++loadRevision.current
    readAbort.current?.abort()
    const controller = new AbortController()
    readAbort.current = controller
    setBusy(true)
    setError('')
    try {
      if (file !== entry.file) {
        const result = await readSource(file, { allowExperimental: true, signal: controller.signal })
        if (!mounted.current || revision !== loadRevision.current) return
        if (result.chat) {
          onOpen({ chat: result.chat, originals: [file], placements: [] })
          return
        }
        if (!result.issues.some((issue) => issue.code === 'unrecognized-text')) {
          throw new Error(result.issues[0]?.message || result.detection.instructions)
        }
      }
      const bytes = await readBytes(file, TEXT_LIMIT, controller.signal)
      let contents: string
      try {
        contents = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      } catch {
        throw new Error('This file is not UTF-8. Save a UTF-8 plain text copy and choose it again.')
      }
      if (contents.includes('\0'))
        throw new Error('This file contains binary data. Choose a plain text transcript.')
      if (!mounted.current || revision !== loadRevision.current) return
      changed()
      setText(contents)
      setOriginal(file)
      setFromDisk(true)
      setManual(false)
    } catch (cause) {
      if (mounted.current && revision === loadRevision.current) setError(errorMessage(cause))
    } finally {
      if (mounted.current && revision === loadRevision.current) setBusy(false)
    }
  }
  useEffect(() => {
    mounted.current = true
    if (entry.file) void readTextFile(entry.file)
    return () => {
      mounted.current = false
      loadRevision.current++
      readAbort.current?.abort()
    }
    // The entry is immutable until this editor closes.
  }, [entry])
  useEffect(() => {
    heading.current?.focus()
  }, [step])

  function blankRow(): Row {
    return { key: nextKey.current++, label: '', role: 'other', text: '', assigned: false }
  }
  function validNames() {
    if (!mineName.trim() || !characterName.trim()) {
      setError('Enter your name and the character’s name before reviewing messages.')
      return false
    }
    if (mineName.trim().toLowerCase() === characterName.trim().toLowerCase()) {
      setError('Give each speaker a distinct name so their messages can be reviewed separately.')
      return false
    }
    return true
  }
  async function preview(mode: 'copy' | 'manual', overwrite = false) {
    setError('')
    if (rows.length && !sourceChanged && (mode === 'manual') === manual) {
      setStep('review')
      return
    }
    if (mode === 'manual' && manual && rows.length) {
      if (!validNames()) return
      setSourceChanged(false)
      setStep('review')
      return
    }
    if (rows.length && reviewChanged && !overwrite) {
      setRebuild(mode)
      return
    }
    try {
      let result: Row[]
      let sourceFile = original
      if (mode === 'manual') {
        if (!validNames()) return
        result = [blankRow()]
      } else {
        if (!text.trim()) throw new Error('Paste the messages or choose a text file to preview.')
        const file = original ?? textFile(text, 'copied-conversation.txt')
        sourceFile = file
        if (file.size > TEXT_LIMIT) throw new Error('Choose a transcript no larger than 32 MiB.')
        if (!fromDisk && isOurDreamExport(text, file.name)) {
          setBusy(true)
          const parsed = await readSource(file, { allowExperimental: true })
          if (!mounted.current) return
          if (!parsed.chat) throw new Error(parsed.issues[0]?.message || parsed.detection.instructions)
          onOpen({ chat: parsed.chat, originals: [file], placements: [] })
          return
        }
        if (!validNames()) return
        result = parseCopiedText(text, { mineName, characterName }).map((turn) => ({
          ...turn,
          key: nextKey.current++,
          assigned: turn.role !== 'other',
        }))
        if (!result.length)
          throw new Error('No messages were found. Enter a message manually or choose a different transcript.')
        setOriginal(file)
      }
      setRows(result)
      reviewedSource.current = {
        provider,
        mineName,
        characterName,
        text,
        original: sourceFile,
        fromDisk,
        manual: mode === 'manual',
      }
      setPage(0)
      setStep('review')
      setManual(mode === 'manual')
      setSourceChanged(false)
      setReviewChanged(false)
      setPairConfirmed(false)
      setRebuild(null)
      onDirty()
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }
  function restoreReview() {
    const snapshot = reviewedSource.current
    if (snapshot) {
      setProvider(snapshot.provider)
      setMineName(snapshot.mineName)
      setCharacterName(snapshot.characterName)
      setText(snapshot.text)
      setOriginal(snapshot.original)
      setFromDisk(snapshot.fromDisk)
      setManual(snapshot.manual)
    }
    setSourceChanged(false)
    setRebuild(null)
    setStep('review')
  }
  function editRows(next: Row[]) {
    setRows(next)
    setReviewChanged(true)
    setPairConfirmed(false)
    setError('')
    onDirty()
  }
  function edit(index: number, fields: Partial<Row>) {
    editRows(rows.map((row, i) => (i === index ? { ...row, ...fields } : row)))
  }
  function addMessage() {
    editRows([...rows, blankRow()])
    setPage(Math.floor(rows.length / pageSize))
  }
  function move(index: number, delta: number) {
    const next = [...rows]
    const to = index + delta
    if (to < 0 || to >= rows.length) return
    const previous = next[to]
    next[to] = next[index]
    next[index] = previous
    editRows(next)
    setPage(Math.floor(to / pageSize))
  }
  function remove(index: number) {
    const next = rows.filter((_, i) => i !== index)
    editRows(next)
    setPage(Math.min(page, Math.max(0, Math.floor((next.length - 1) / pageSize))))
  }
  async function finish() {
    if (locked.current || !rows.length || unresolved || !validNames()) return
    locked.current = true
    setBusy(true)
    setError('')
    try {
      const turns = rows.map(({ label, role, text }) => ({ label, role, text }))
      const name = (row: CopiedTurn) =>
        row.role === 'user' ? mineName.trim() : row.role === 'assistant' ? characterName.trim() : row.label
      const source =
        original ?? textFile(turns.map((row) => name(row) + ': ' + row.text).join('\n'), 'entered-messages.txt')
      const chat = await buildCopiedChat({
        provider,
        mineName,
        characterName,
        title: title.trim() || fallbackTitle,
        turns,
        confirmedOneToOne: pairConfirmed,
        original: source,
      })
      if (mounted.current)
        onOpen({
          chat: { ...chat, solo: chat.solo && pairConfirmed && !hasOther },
          originals: [source],
          placements: [],
        })
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause))
    } finally {
      locked.current = false
      if (mounted.current) setBusy(false)
    }
  }

  const providerName = provider === 'Other' ? '' : provider + ' '
  return (
    <main className="ca-work ca-paste">
      <button
        type="button"
        disabled={busy}
        className="ca-back"
        onClick={
          step === 'setup'
            ? onBack
            : () => {
                setStep('setup')
                setError('')
              }
        }
      >
        <Icon name="back" size={16} />
        {step === 'setup' ? 'Back to file guide' : 'Edit source and names'}
      </button>
      {provider === 'Candy.ai' && step === 'setup' && !manual && (
        <p className="ca-saver-link">Want to save the photos too? <a href={candySaverGuide} target="_blank" rel="noreferrer">Get Candy Chat Saver</a></p>
      )}
      <header className="ca-work-heading">
        <div>
          <h1 tabIndex={-1} ref={heading}>
            {step === 'review'
              ? 'Review your messages'
              : manual
                ? 'Enter a conversation'
                : 'Bring your ' + providerName + 'chat'}
          </h1>
          <p>
            {step === 'review'
              ? 'Check each speaker and the order of the conversation. You can edit the wording and add any missing messages.'
              : manual
                ? 'Name the speakers, then enter their messages in conversation order.'
                : 'Copy the visible messages from your conversation, including speaker labels where available. You can also open a plain text copy saved on your device.'}
          </p>
        </div>
      </header>
      {error && (
        <p role="alert" className="ca-feedback ca-feedback-error">
          {error}
        </p>
      )}
      {step === 'setup' ? (
        <div className="ca-paste-layout">
          <section className="ca-paste-panel">
            <h2>Conversation details</h2>
            <label className="ca-paste-field">
              Source
              <select
                value={provider}
                onChange={(event) => {
                  setProvider(event.target.value as CopiedProvider)
                  changed()
                }}
              >
                <option>Candy.ai</option>
                <option>OurDream</option>
                <option value="Other">Other or entered by hand</option>
              </select>
            </label>
            <div className="ca-paste-fields">
              <label className="ca-paste-field">
                Your name
                <input
                  value={mineName}
                  onChange={(event) => {
                    setMineName(event.target.value)
                    changed()
                  }}
                />
              </label>
              <label className="ca-paste-field">
                Character name
                <input
                  value={characterName}
                  onChange={(event) => {
                    setCharacterName(event.target.value)
                    changed()
                  }}
                />
              </label>
            </div>
            <label className="ca-paste-field">
              Conversation title
              <input
                value={title}
                placeholder={fallbackTitle}
                onChange={(event) => {
                  setTitle(event.target.value)
                  onDirty()
                }}
              />
            </label>
          </section>
          <section className="ca-paste-panel">
            <h2>{manual ? 'Messages' : 'Transcript'}</h2>
            {manual ? (
              <p>Add one message at a time and choose who wrote it.</p>
            ) : (
              <>
                <label className="ca-paste-field">
                  Copied transcript
                  <textarea
                    rows={8}
                    value={text}
                    readOnly={fromDisk}
                    spellCheck={false}
                    placeholder={'You: Did you keep the map?\nMara: It’s in my notebook.'}
                    onPaste={(event) => {
                      if (fromDisk) return
                      const field = event.currentTarget
                      const incoming = event.clipboardData.getData('text/plain')
                      if (!incoming) return
                      event.preventDefault()
                      const start = field.selectionStart
                      const combined =
                        text.slice(0, sourceOffset(text, start)) +
                        incoming +
                        text.slice(sourceOffset(text, field.selectionEnd))
                      setText(combined)
                      setOriginal(null)
                      const caret = start + incoming.replace(/\r\n?/g, '\n').length
                      requestAnimationFrame(() => {
                        if (field.isConnected && document.activeElement === field)
                          field.setSelectionRange(caret, caret)
                      })
                      changed()
                    }}
                    onChange={(event) => {
                      setText(preserveLineEndings(text, event.target.value))
                      setOriginal(null)
                      changed()
                    }}
                  />
                </label>
                <input
                  type="file"
                  hidden
                  ref={filePicker}
                  aria-label="Choose text file"
                  accept=".txt,text/plain"
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0]
                    event.currentTarget.value = ''
                    if (file) void readTextFile(file)
                  }}
                />
                <div className="ca-row-actions">
                  <button
                    type="button"
                    className="ca-btn"
                    disabled={busy}
                    onClick={() => filePicker.current?.click()}
                  >
                    <Icon name="folder" />
                    Choose text file
                  </button>
                  {fromDisk && (
                    <button
                      type="button"
                      className="ca-inline-action"
                      disabled={busy}
                      onClick={() => {
                        setText('')
                        setOriginal(null)
                        setFromDisk(false)
                        changed()
                      }}
                    >
                      Use pasted text instead
                    </button>
                  )}
                </div>
                {fromDisk && original && (
                  <p className="ca-paste-help">
                    {original.name} will be kept in your archive. Edit individual messages in the preview.
                  </p>
                )}
              </>
            )}
            <div className="ca-paste-step-actions">
              <button
                type="button"
                className="ca-btn ca-btn-primary"
                disabled={busy}
                onClick={() => preview(manual ? 'manual' : 'copy')}
              >
                {manual ? 'Add a message' : 'Preview messages'} <Icon name="arrow" size={16} />
              </button>
              {!manual && !text && (
                <button
                  type="button"
                  className="ca-inline-action"
                  disabled={busy}
                  onClick={() => preview('manual')}
                >
                  Enter messages manually
                </button>
              )}
              {manual && !rows.length && (
                <button
                  type="button"
                  className="ca-inline-action"
                  onClick={() => {
                    setManual(false)
                    changed()
                  }}
                >
                  Paste a transcript
                </button>
              )}
            </div>
          </section>
        </div>
      ) : (
        <>
          <div className="ca-paste-review-head">
            <h2>{title.trim() || fallbackTitle}</h2>
            <span role="status">
              {rows.length.toLocaleString()} {rows.length === 1 ? 'message' : 'messages'}
              {unresolved ? ' · ' + unresolved + ' to review' : ''}
            </span>
          </div>
          {rows.slice(page * pageSize, (page + 1) * pageSize).map((row, localIndex) => {
            const index = page * pageSize + localIndex,
              number = index + 1
            return (
              <fieldset key={row.key} className="ca-paste-row" disabled={busy}>
                <legend>Message {number}</legend>
                {row.label && (
                  <p className="ca-paste-help">
                    Source label <strong>{row.label}</strong>
                  </p>
                )}
                <label className="ca-paste-field">
                  Speaker for message {number}
                  <select
                    aria-label={'Speaker for message ' + number}
                    value={row.assigned ? row.role : ''}
                    onChange={(event) => {
                      const value = event.target.value as CopiedTurn['role'] | ''
                      edit(index, { role: value || 'other', assigned: !!value })
                    }}
                  >
                    <option value="">Choose a speaker</option>
                    <option value="user">You · {mineName}</option>
                    <option value="assistant">Character · {characterName}</option>
                    <option value="other">Another speaker</option>
                  </select>
                </label>
                {row.assigned && row.role === 'other' && (
                  <label className="ca-paste-field">
                    Other speaker name for message {number}
                    <input value={row.label} onChange={(event) => edit(index, { label: event.target.value })} />
                  </label>
                )}
                <label className="ca-paste-field">
                  Text for message {number}
                  <textarea
                    aria-label={'Text for message ' + number}
                    rows={3}
                    value={row.text}
                    onChange={(event) => edit(index, { text: event.target.value })}
                  />
                </label>
                <div className="ca-paste-row-actions">
                  <button
                    type="button"
                    className="ca-inline-action"
                    disabled={!index}
                    aria-label={'Move message ' + number + ' up'}
                    onClick={() => move(index, -1)}
                  >
                    Move up
                  </button>
                  <button
                    type="button"
                    className="ca-inline-action"
                    disabled={number === rows.length}
                    aria-label={'Move message ' + number + ' down'}
                    onClick={() => move(index, 1)}
                  >
                    Move down
                  </button>
                  <button
                    type="button"
                    className="ca-inline-action"
                    aria-label={'Remove message ' + number}
                    onClick={() => remove(index)}
                  >
                    Remove
                  </button>
                </div>
              </fieldset>
            )
          })}
          {pages > 1 && (
            <nav className="ca-row-actions ca-paste-pager" aria-label="Review pages">
              <button type="button" className="ca-btn" disabled={!page} onClick={() => setPage(page - 1)}>
                Previous
              </button>
              <span>
                Page {page + 1} of {pages}
              </span>
              <button
                type="button"
                className="ca-btn"
                disabled={page >= pages - 1}
                onClick={() => setPage(page + 1)}
              >
                Next
              </button>
            </nav>
          )}
          <button type="button" className="ca-btn" disabled={busy} onClick={addMessage}>
            Add a message
          </button>
          <div className="ca-paste-finish">
            {hasOther ? (
              <p>Messages with another speaker can be kept in your local archive.</p>
            ) : (
              <label className="ca-paste-check">
                <input
                  type="checkbox"
                  checked={pairConfirmed}
                  onChange={(event) => setPairConfirmed(event.target.checked)}
                />
                <span>
                  This was a one-to-one conversation
                  <small>
                    Confirm that only {mineName} and {characterName} participated to enable a Minx transfer.
                  </small>
                </span>
              </label>
            )}
            <button
              type="button"
              className="ca-btn ca-btn-primary"
              disabled={busy || !rows.length || !!unresolved}
              onClick={() => void finish()}
            >
              {busy ? 'Opening conversation…' : 'Open conversation'} <Icon name="arrow" size={16} />
            </button>
          </div>
        </>
      )}
      {rebuild && (
        <Modal title="Replace the reviewed messages?" onClose={() => setRebuild(null)}>
          <p>Building a new preview replaces the message edits and order in this review.</p>
          <div className="ca-row-actions">
            <button type="button" className="ca-btn" onClick={restoreReview}>
              Keep review
            </button>
            <button type="button" className="ca-btn ca-btn-primary" onClick={() => preview(rebuild, true)}>
              Build new preview
            </button>
          </div>
        </Modal>
      )}
    </main>
  )
}

export function canConfirmSpeakers(session: Session) {
  const id = session.chat.adapterId
  if (
    !id ||
    !['ourdream-generdio-txt', 'candy-copied-text', 'ourdream-copied-text', 'manual-copied-text'].includes(id)
  )
    return false
  if (session.chat.solo || !session.chat.turns.length) return false
  const speakers = new Map<string, string>()
  return session.chat.turns.every((turn) => {
    if (turn.role === 'other' || (speakers.has(turn.role) && speakers.get(turn.role) !== turn.name)) return false
    speakers.set(turn.role, turn.name)
    return true
  })
}

export function ConfirmSpeakers({ session, onChange }: { session: Session; onChange: (next: Session) => void }) {
  const native = session.chat.adapterId === 'ourdream-generdio-txt'
  const [mine, setMine] = useState(() =>
    native ? 'You' : session.chat.turns.find((turn) => turn.role === 'user')?.name || 'You',
  )
  const [character, setCharacter] = useState(() =>
    native ? '' : session.chat.turns.find((turn) => turn.role === 'assistant')?.name || '',
  )
  const [confirmed, setConfirmed] = useState(false)
  const valid = mine.trim() && character.trim() && mine.trim().toLowerCase() !== character.trim().toLowerCase()
  return (
    <section className="ca-pair-box">
      <h2>Confirm the speakers</h2>
      <p>
        {native
          ? 'This export uses role labels. Enter the participants’ names if you want to transfer a one-to-one chat to Minx.'
          : 'Review the names and confirm who participated if you want to transfer this conversation to Minx.'}
      </p>
      <div className="ca-paste-fields">
        <label className="ca-paste-field">
          Your name
          <input
            value={mine}
            onChange={(event) => {
              setMine(event.target.value)
              setConfirmed(false)
            }}
          />
        </label>
        <label className="ca-paste-field">
          Character name
          <input
            value={character}
            onChange={(event) => {
              setCharacter(event.target.value)
              setConfirmed(false)
            }}
          />
        </label>
      </div>
      <label className="ca-paste-check">
        <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
        <span>This was a one-to-one conversation</span>
      </label>
      <button
        className="ca-btn"
        type="button"
        disabled={!valid || !confirmed}
        onClick={() => {
          if (!valid || !confirmed || session.chat.turns.some((row) => row.role === 'other')) return
          const turns = session.chat.turns.map((turn) => ({
            ...turn,
            name: turn.role === 'user' ? mine.trim() : character.trim(),
          }))
          onChange({ ...session, chat: { ...session.chat, turns, solo: true } })
        }}
      >
        Confirm speakers
      </button>
    </section>
  )
}
