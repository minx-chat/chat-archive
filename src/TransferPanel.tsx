import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { activePlacements, buildTransfer, saveTransfer, type Session } from './archive'
import { minxImportLive, minxImportOffer, minxTransferImportUrl } from './minx-import'
import './transfer.css'

export type ReviewedTransfer = Awaited<ReturnType<typeof buildTransfer>>
type TransferHandler = (transfer: ReviewedTransfer) => void | Promise<void>
type Turn = Session['chat']['turns'][number]
type Placement = Session['placements'][number]

export interface TransferDraft {
  name: string
  age: string
  persona: string
  title: string
  recap: string
  turns: ReadonlyMap<string, Turn['variant']>
  photos: ReadonlyMap<string, Placement['file']>
}

interface PanelProps {
  session: Session
  card?: { name: string; persona: string } | null
  draft?: TransferDraft
  onBack: (draft: TransferDraft) => void
  onTransfer?: TransferHandler
  openTransferInMinx?: (file: Blob) => Promise<void>
}

interface Omissions {
  messages: number
  photos: number
  missing: number
  originals: number
  alternatives: number
  hidden: number
  unsupported: number
}

interface PreviewProps {
  transfer: ReviewedTransfer
  onBack: () => void
  onTransfer?: TransferHandler
  openTransferInMinx?: (file: Blob) => Promise<void>
  omissions?: Omissions
}

const pageSize = 30
const plural = (count: number, noun: string, pluralNoun = noun + 's') =>
  `${count.toLocaleString()} ${count === 1 ? noun : pluralNoun}`
const shownText = (turn: Turn) => (turn.variant === undefined ? undefined : turn.variants?.[turn.variant]) ?? turn.text

function useLocalUrl(file?: Blob) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    if (!file) {
      setUrl('')
      return
    }
    const objectUrl = URL.createObjectURL(file)
    setUrl(objectUrl)
    return () => URL.revokeObjectURL(objectUrl)
  }, [file])
  return url
}

function Thumbnail({ file, label }: { file: Blob; label: string }) {
  const url = useLocalUrl(file)
  return url ? <img className="tr-thumb" src={url} alt={label} loading="lazy" /> : null
}

function Pager({ count, page, onChange, label }: {
  count: number; page: number; onChange: (page: number) => void; label: string
}) {
  const pages = Math.ceil(count / pageSize)
  if (pages <= 1) return null
  return <nav className="tr-pager" aria-label={label}>
    <button type="button" className="tr-text-button" disabled={page === 0} onClick={() => onChange(page - 1)}>← Previous</button>
    <span>Page {page + 1} of {pages}</span>
    <button type="button" className="tr-text-button" disabled={page + 1 === pages} onClick={() => onChange(page + 1)}>Next →</button>
  </nav>
}

function choiceDate(turn: Turn): string {
  const value = turn.variant === undefined ? turn.time
    : turn.variantTimes?.[turn.variant] ?? (turn.variant === turn.sourceSwipeId ? turn.time : undefined)
  if (!value) return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

function RangePicker({ turns, add }: { turns: Turn[]; add: (ids: string[]) => void }) {
  const [mode, setMode] = useState<'messages' | 'dates'>('messages')
  const [first, setFirst] = useState('1')
  const [last, setLast] = useState('')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [undatedPage, setUndatedPage] = useState(0)
  const [status, setStatus] = useState('')
  const dated = useMemo(() => turns.map((turn) => ({ turn, day: choiceDate(turn) })), [turns])
  const undated = useMemo(() => dated.filter(({ day }) => !day), [dated])
  const start = Number(first)
  const end = Number(last)
  const validRange = mode === 'messages'
    ? Number.isInteger(start) && Number.isInteger(end) && start >= 1 && end <= turns.length && start <= end
    : Boolean((fromDate || toDate) && !(fromDate && toDate && fromDate > toDate))
  const matches = !validRange ? [] : mode === 'messages' ? turns.slice(start - 1, end)
    : dated.filter(({ day }) => day && (!fromDate || day >= fromDate) && (!toDate || day <= toDate)).map(({ turn }) => turn)

  return <details className="tr-range">
    <summary>Select a range</summary>
    <div className="tr-range-body">
      <label className="tr-field">Select by
        <select value={mode} onChange={(event) => { setMode(event.target.value as typeof mode); setStatus('') }}>
          <option value="messages">Message number</option><option value="dates">Message date</option>
        </select>
      </label>
      <div className="tr-two">
        {mode === 'messages' ? <>
          <label className="tr-field">First message
            <input type="number" min="1" max={turns.length} value={first} onChange={(e) => { setFirst(e.target.value); setStatus('') }} />
          </label>
          <label className="tr-field">Last message
            <input type="number" min="1" max={turns.length} placeholder={String(turns.length)} value={last} onChange={(e) => { setLast(e.target.value); setStatus('') }} />
          </label>
        </> : <>
          <label className="tr-field">From date
            <input type="date" value={fromDate} onChange={(e) => { setFromDate(e.target.value); setStatus('') }} />
          </label>
          <label className="tr-field">Through date
            <input type="date" value={toDate} onChange={(e) => { setToDate(e.target.value); setStatus('') }} />
          </label>
        </>}
      </div>
      {mode === 'dates' && undated.length > 0 && <details className="tr-undated">
        <summary>{plural(undated.length, 'message')} without a usable date</summary>
        <p>These messages fall outside every date range. Add them individually below.</p>
        {undated.slice(undatedPage * pageSize, (undatedPage + 1) * pageSize).map(({ turn }) =>
          <div key={turn.id}><span>{turn.name} · {shownText(turn).slice(0, 72) || 'Photo message'}</span>
            <button type="button" className="tr-text-button" onClick={() => { add([turn.id]); setStatus('Message added to selection.') }}>Add</button>
          </div>)}
        <Pager count={undated.length} page={undatedPage} onChange={setUndatedPage} label="Messages without dates" />
      </details>}
      <button type="button" className="ca-btn" disabled={!matches.length} onClick={() => {
        add(matches.map((turn) => turn.id))
        setStatus(`${plural(matches.length, 'message')} in this range selected.`)
      }}>{validRange ? `Select ${plural(matches.length, 'message')}` : 'Select range'}</button>
      <span className="tr-small" role="status">{status}</span>
    </div>
  </details>
}

export default function TransferPanel({ session, card, draft, onBack, onTransfer, openTransferInMinx }: PanelProps) {
  const { chat } = session
  const [name, setName] = useState(draft?.name ?? card?.name ?? chat.turns.find((turn) => turn.role === 'assistant')?.name ?? '')
  const [age, setAge] = useState(draft?.age ?? '')
  const [persona, setPersona] = useState(draft?.persona ?? card?.persona ?? '')
  const [title, setTitle] = useState(() => {
    if (draft) return draft.title
    const sourceTitle = chat.title.trim().toLowerCase()
    const matchesFilename = session.originals.some((file) =>
      [file.name, file.name.replace(/\.[^./\\]+$/, '')].some((part) => part.toLowerCase() === sourceTitle))
    return matchesFilename || !sourceTitle ? 'Imported conversation' : chat.title
  })
  const [recap, setRecap] = useState(draft?.recap ?? '')
  const [optionalOpen, setOptionalOpen] = useState(() => Boolean(persona || recap))
  const [page, setPage] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [review, setReview] = useState<ReviewedTransfer | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const selectionSummary = useRef<HTMLElement>(null)
  const formId = useId()
  const eligible = useMemo(() => chat.turns.filter((turn) => !turn.hidden && (turn.role === 'user' || turn.role === 'assistant')), [chat.turns])
  const byTurn = useMemo(() => {
    const rows = new Map<string, Placement[]>()
    for (const placement of session.placements) {
      const list = rows.get(placement.turnId) ?? []
      list.push(placement)
      rows.set(placement.turnId, list)
    }
    for (const turn of eligible) {
      const items = rows.get(turn.id)
      if (items) rows.set(turn.id, activePlacements(turn, items))
    }
    return rows
  }, [session.placements, eligible])
  const [turnIds, setTurns] = useState(() => new Set(draft ? eligible
    .filter((turn) => draft.turns.has(turn.id) && draft.turns.get(turn.id) === turn.variant)
    .map((turn) => turn.id) : []))
  const [photoIds, setPhotos] = useState(() => {
    const active = [...turnIds].flatMap((id) => byTurn.get(id) ?? [])
    return new Set(active.filter((photo) => draft?.photos.get(photo.id) === photo.file).map((photo) => photo.id))
  })
  const inventory = useMemo(() => {
    const filled = new Set(session.placements.map((p) => p.refId))
    return {
      messages: chat.turns.length,
      photos: session.placements.length,
      missing: chat.turns.reduce((sum, turn) => sum + turn.photos.filter((photo) => !filled.has(photo.id)).length, 0),
      originals: session.originals.length,
      alternatives: chat.turns.reduce((sum, turn) => {
        const variants = turn.variants ?? []
        return sum + variants.length - (variants.includes(shownText(turn)) ? 1 : 0)
      }, 0),
      hidden: chat.turns.filter((turn) => turn.hidden).length,
      unsupported: chat.turns.reduce((sum, turn) => sum + (turn.attachments?.length ?? 0), 0)
    }
  }, [session, chat.turns])
  useEffect(() => { if (!review) heading.current?.focus() }, [review])

  function backToArchive() {
    const turns = new Map(eligible.filter((turn) => turnIds.has(turn.id)).map((turn) => [turn.id, turn.variant]))
    const availablePhotos = [...turns.keys()].flatMap((id) => byTurn.get(id) ?? [])
    const photos = new Map(availablePhotos.filter((photo) => photoIds.has(photo.id)).map((photo) => [photo.id, photo.file]))
    onBack({ name, age, persona, title, recap, turns, photos })
  }

  function addTurns(ids: string[]) {
    setTurns((before) => new Set([...before, ...ids]))
    setError('')
  }
  function toggleTurn(turn: Turn) {
    if (!turnIds.has(turn.id)) return addTurns([turn.id])
    setTurns((before) => { const next = new Set(before); next.delete(turn.id); return next })
    setPhotos((before) => {
      const next = new Set(before)
      for (const placement of byTurn.get(turn.id) ?? []) next.delete(placement.id)
      return next
    })
    setError('')
  }
  function togglePhoto(photo: Placement) {
    setPhotos((before) => {
      const next = new Set(before)
      if (next.has(photo.id)) next.delete(photo.id)
      else next.add(photo.id)
      return next
    })
    setError('')
  }
  async function prepare(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = await buildTransfer(session, { name, age: Number(age), persona, title, recap, turnIds: [...turnIds], placementIds: [...photoIds] })
      setReview(result)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'This selection could not be prepared. Check the messages and photos, then try again.')
    } finally {
      setBusy(false)
    }
  }

  if (review) return <TransferPreview transfer={review} omissions={{
    ...inventory, messages: inventory.messages - review.manifest.thread.messages.length,
    photos: inventory.photos - review.manifest.photos.length
  }} onBack={() => {
    if (persona || recap) setOptionalOpen(true)
    setReview(null)
  }} onTransfer={onTransfer} openTransferInMinx={openTransferInMinx} />
  return <section className="ca-transfer tr-selection-page">
    <button type="button" className="tr-back" disabled={busy} onClick={backToArchive}><span aria-hidden="true">←</span> Back to archive</button>
    <div className="tr-header">
      <h1 tabIndex={-1} ref={heading}>{!onTransfer && minxImportLive ? 'Import to Minx' : 'Continue on Minx'}</h1>
      <p>Choose what to bring, then review your selection here.</p>
      {!onTransfer && minxImportLive && <p className="tr-credit-offer">{minxImportOffer}</p>}
    </div>
    {!chat.solo ? <p className="tr-warning" role="status">Minx accepts an export with one user and one character. You can keep this conversation in a private archive.</p> :
      <div className="tr-layout tr-selection-layout">
        <form className="tr-section tr-character-fields" id={formId} onSubmit={prepare}>
          <fieldset className="tr-fields" disabled={busy}>
            <h2>Character &amp; conversation</h2>
            <p className="tr-copy">Use a fictional character aged 20–120. Minx runs an AI age check after you confirm.</p>
            <div className="tr-two tr-profile-fields">
              <label className="tr-field">Character name<input value={name} maxLength={32} required onChange={(e) => setName(e.target.value)} /></label>
              <label className="tr-field">Character age<input type="number" min={20} max={120} step={1} required placeholder="20–120" value={age} onChange={(e) => setAge(e.target.value)} /></label>
            </div>
            <label className="tr-field">Conversation title<input maxLength={120} required value={title} onChange={(e) => setTitle(e.target.value)} /></label>
            <details className="tr-extras" open={optionalOpen} onToggle={(event) => setOptionalOpen(event.currentTarget.open)}>
              <summary>Optional description and continuity note</summary>
              <div className="tr-extra-fields">
                <label className="tr-field">Character description
                  <textarea maxLength={600} rows={3} value={persona} onChange={(e) => setPersona(e.target.value)} />
                </label>
                <label className="tr-field">Continuity note
                  <textarea rows={3} maxLength={1800} placeholder="What should the character remember?" value={recap} onChange={(e) => setRecap(e.target.value)} />
                </label>
              </div>
            </details>
          </fieldset>
        </form>
        <section className="tr-section tr-message-tools">
          <fieldset className="tr-fields" disabled={busy}>
            <h2>Messages &amp; photos</h2>
            <p className="tr-copy">Select a message to choose its photos.</p>
            <div className="tr-list-actions">
              <button type="button" className="tr-text-button" onClick={() => {
                addTurns(eligible.map((turn) => turn.id))
                selectionSummary.current?.scrollIntoView({ block: 'nearest' })
              }}>Select all messages</button>
              <button type="button" className="tr-text-button" disabled={!turnIds.size} onClick={() => { setTurns(new Set()); setPhotos(new Set()); setError('') }}>Clear selection</button>
            </div>
            {eligible.length > 0 && <RangePicker turns={eligible} add={addTurns} />}
          </fieldset>
        </section>
        <aside className="tr-summary tr-selection-summary" aria-label="Your selection" ref={selectionSummary}>
          <h2 aria-hidden="true">Your selection</h2>
          <div className="tr-metrics" aria-live="polite"><div><b>{turnIds.size}</b><span>Messages</span></div><div><b>{photoIds.size}</b><span>Photos</span></div></div>
          {error && <p role="alert" className="tr-warning">{error}</p>}
          <button type="submit" form={formId} className="ca-btn ca-btn-primary" disabled={busy || !turnIds.size}>{busy ? 'Preparing preview…' : 'Review selection'} <span aria-hidden="true">→</span></button>
        </aside>
        <fieldset className="tr-fields tr-message-choices" disabled={busy} aria-label="Message choices">
          <div className="tr-choices">
            {eligible.slice(page * pageSize, (page + 1) * pageSize).map((turn, index) => {
              const selected = turnIds.has(turn.id)
              const photos = byTurn.get(turn.id) ?? []
              const position = page * pageSize + index + 1
              return <div key={turn.id} className={`tr-choice${selected ? ' tr-chosen' : ''}`}>
                <label className="tr-message-check">
                  <input type="checkbox" checked={selected} onChange={() => toggleTurn(turn)} aria-label={`Select message ${position} from ${turn.name}`} />
                  <span><b>{turn.name}</b> <small>Message {position}{turn.variant === undefined ? '' : ` · Reply ${turn.variant + 1}`}</small>
                    <span className="tr-text">{shownText(turn) || 'Photo message'}</span>
                  </span>
                </label>
                {photos.length > 0 && <div className="tr-photo-checks">{photos.map((placement, i) =>
                  <label key={placement.id} className="tr-photo-check">
                    <input type="checkbox" disabled={!selected} checked={photoIds.has(placement.id)} onChange={() => togglePhoto(placement)} aria-label={`Select photo ${i + 1} on message ${position}`} />
                    <Thumbnail file={placement.file} label="" />
                    <span>Photo {i + 1}</span>
                  </label>)}</div>}
              </div>
            })}
          </div>
          {!eligible.length && <p>No visible conversation messages are available to select.</p>}
          <Pager count={eligible.length} page={page} onChange={setPage} label="Message choices" />
        </fieldset>
      </div>}
  </section>
}

export function TransferPreview({ transfer, onBack, onTransfer, openTransferInMinx, omissions }: PreviewProps) {
  const { manifest, assets } = transfer
  const handoffLive = !onTransfer && minxImportLive
  const browserHandoff = handoffLive ? openTransferInMinx : undefined
  const [download, setDownload] = useState<Blob>()
  const [startedDownload, setStartedDownload] = useState(false)
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [openedInMinx, setOpenedInMinx] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [page, setPage] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  const downloadLink = useRef<HTMLAnchorElement>(null)
  const url = useLocalUrl(download)
  const photoIndex = useMemo(() => new Map(manifest.photos.map((photo) => [photo.id, photo])), [manifest.photos])
  useEffect(() => { heading.current?.focus() }, [])
  useEffect(() => {
    if (onTransfer) return
    let active = true
    setDownload(undefined)
    setError('')
    void saveTransfer(transfer).then((file) => { if (active) setDownload(file) }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : 'Your browser could not prepare this download. Try a smaller selection.')
    })
    return () => { active = false }
  }, [transfer, onTransfer, attempt])

  async function continueToHost() {
    if (!onTransfer || submitting) return
    setError('')
    setSubmitting(true)
    try { await onTransfer(transfer) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'The import preview could not be opened. You can try again.') }
    finally { setSubmitting(false) }
  }
  async function openInMinx() {
    if (!download || !browserHandoff || submitting) return
    setError('')
    setOpenedInMinx(false)
    setSubmitting(true)
    try {
      await browserHandoff(download)
      setOpenedInMinx(true)
    } catch {
      setError('Could not open your selection directly. You can still save it and open it on Minx.')
    } finally {
      setSubmitting(false)
    }
  }
  return <section className="ca-transfer">
    <button type="button" className="tr-back" onClick={onBack} disabled={submitting}><span aria-hidden="true">←</span> {omissions ? 'Edit selection' : 'Back'}</button>
    <div className="tr-header">
      <h1 tabIndex={-1} ref={heading}>Review your transfer</h1>
      <p>These are the character details, words and pictures in your Minx transfer.</p>
    </div>
    <div className="tr-layout tr-preview-layout">
      <aside className="tr-summary">
        <h2>Transfer contents</h2>
        {handoffLive && <p className="tr-credit-offer">{minxImportOffer}</p>}
        <div className="tr-metrics"><div><b>{manifest.thread.messages.length}</b><span>Messages</span></div><div><b>{manifest.photos.length}</b><span>Photos</span></div></div>
        <p>{onTransfer
          ? 'Continue to see the cost and AI age-check details.'
          : browserHandoff ? 'Open this selection in a new Minx tab. Your chat stays on this device until you confirm the import.'
            : handoffLive ? 'Save your transfer and choose it from Downloads on Minx. You’ll confirm before sending anything.' : 'Save a Minx transfer for the upcoming account importer. The selection stays on your device.'}</p>
        {error && <p role="alert" className="tr-warning">{error}</p>}
        {onTransfer
          ? <button type="button" className="ca-btn ca-btn-primary" disabled={submitting} onClick={continueToHost}>{submitting ? 'Opening confirmation…' : 'Continue to Minx confirmation'} <span aria-hidden="true">→</span></button>
          : url ? <div className="tr-handoff">
            {browserHandoff && <button type="button" className="ca-btn ca-btn-primary" disabled={submitting} onClick={() => void openInMinx()}>
              {submitting ? 'Opening Minx…' : 'Open directly in Minx'} <span aria-hidden="true">↗</span>
            </button>}
            {handoffLive && <a className={browserHandoff ? 'ca-btn' : 'ca-btn ca-btn-primary'} href={minxTransferImportUrl} target="_blank" rel="noopener noreferrer"
              referrerPolicy="no-referrer" onClick={startedDownload ? undefined : () => downloadLink.current?.click()}>
              {startedDownload ? 'Open Minx import' : 'Save and open Minx'} <span aria-hidden="true">↗</span>
            </a>}
            <a ref={downloadLink} className={handoffLive ? 'ca-btn' : 'ca-btn ca-btn-primary'} href={url} download="selected-chat.minx.zip"
              onClick={() => setStartedDownload(true)}>{handoffLive ? 'Save Minx transfer only' : 'Save Minx transfer'} <span aria-hidden="true">↓</span></a>
          </div> : error ? <button type="button" className="ca-btn" onClick={() => setAttempt(attempt + 1)}>Retry download</button>
            : <p role="status">Preparing download…</p>}
        {browserHandoff && openedInMinx && <p role="status">Continue in the Minx tab. Keep this tab open until the selection appears there.</p>}
        {startedDownload && !onTransfer && <p role="status">{handoffLive
          ? <>On Minx, choose <strong>selected-chat.minx.zip</strong> from Downloads.</>
          : 'Your transfer is ready to keep. Account import on Minx is coming soon.'}</p>}
        {omissions && <div className="tr-local-summary">
          <h3>Staying in your archive</h3>
          <p>{[plural(omissions.messages, 'message'), plural(omissions.photos, 'attached photo'), plural(omissions.missing, 'unfilled photo slot'), plural(omissions.alternatives, 'alternate reply', 'alternate replies'), plural(omissions.originals, 'original file')].join(' · ')}</p>
          {(omissions.hidden > 0 || omissions.unsupported > 0) && <p>The archive includes {[
            omissions.hidden > 0 ? plural(omissions.hidden, 'hidden message') : '',
            omissions.unsupported > 0 ? plural(omissions.unsupported, 'other attachment') : ''
          ].filter(Boolean).join(' · ')}.</p>}
          <p>Source metadata and any card portrait stay local. Selected photos appear below their message in Minx.</p>
        </div>}
      </aside>
      <div className="tr-editor">
        <section className="tr-section">
          <h2>{manifest.character.name}</h2>
          <dl className="tr-metadata">
            <div><dt>Character age</dt><dd>{manifest.character.age}</dd></div>
            <div><dt>Character description</dt><dd>{manifest.character.persona || <i>None included</i>}</dd></div>
            <div><dt>Conversation title</dt><dd>{manifest.thread.title}</dd></div>
            <div><dt>Continuity note</dt><dd>{manifest.recap || <i>None included</i>}</dd></div>
          </dl>
        </section>
        <section className="tr-section tr-preview">
          <h2>Selected conversation</h2>
          {manifest.thread.messages.slice(page * pageSize, (page + 1) * pageSize).map((message, index) => {
            const position = page * pageSize + index + 1
            return <article key={position}>
              <header><b>{message.role === 'user' ? 'You' : manifest.character.name}</b><small>Message {position}</small></header>
              {message.text && <p className="tr-text">{message.text}</p>}
              {message.photoIds.length > 0 && <div className="tr-gallery">
                {message.photoIds.map((id, i) => {
                  const photo = photoIndex.get(id)
                  const file = photo && assets.get(photo.sha256)
                  return file ? <Thumbnail key={id} file={file} label={`Selected photo ${i + 1} on message ${position}`} /> : null
                })}
              </div>}
            </article>
          })}
          <Pager count={manifest.thread.messages.length} page={page} onChange={setPage} label="Preview messages" />
        </section>
      </div>
    </div>
  </section>
}
