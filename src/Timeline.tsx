import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent, ReactNode } from 'react'
import { inspectPhoto } from './archive/raster'
import type { Placement, Session } from './archive/shared'
import type { PhotoRef, Turn } from './sources'
import { inlinePhotoTokens } from './sources/media'
import './timeline.css'

const pageSize = 100
type EditTarget = { turnId: string; refId?: string; placementId?: string; variant?: number }
type Gap = { turnIndex: number; photoIndex: number; turnId: string; refId: string }
type TimelineFeedback = { turnId: string; message: string; error?: boolean; repair?: Gap }
type RepairAction = { label: string; arrow: '↓' | '→'; onClick: () => void }

function isDisplayed(ref: PhotoRef, turn: Turn) {
  return ref.variant === turn.variant && ref.selected !== false
}

function missingSlots(session: Session): Gap[] {
  const filled = new Map<string, Set<string>>()
  for (const photo of session.placements) {
    if (!photo.refId) continue
    const turnSlots = filled.get(photo.turnId) ?? new Set<string>()
    turnSlots.add(photo.refId)
    filled.set(photo.turnId, turnSlots)
  }
  const missing: Gap[] = []
  session.chat.turns.forEach((turn, turnIndex) => {
    turn.photos.forEach((ref, photoIndex) => {
      if (isDisplayed(ref, turn) && !filled.get(turn.id)?.has(ref.id)) {
        missing.push({ turnIndex, photoIndex, turnId: turn.id, refId: ref.id })
      }
    })
  })
  return missing
}

export function countMissingPhotos(session: Session) {
  return missingSlots(session).length
}

function localTime(value: string) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

function LocalThumbnail({ file, alt }: { file: File; alt: string }) {
  const [preview, setPreview] = useState<{ file: File; url: string }>()
  useEffect(() => {
    const url = URL.createObjectURL(file)
    setPreview({ file, url })
    return () => URL.revokeObjectURL(url)
  }, [file])
  return preview?.file === file ? <img src={preview.url} alt={alt} loading="lazy" /> : null
}

function PhotoIcon() {
  return <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
    <rect x="3" y="4" width="18" height="16" rx="3" /><circle cx="9" cy="9" r="1.5" /><path d="m3.5 17 5-4.5 3.5 3 4.5-5 4.5 5" />
  </svg>
}

type SlotProps = {
  triggerId: string
  target: EditTarget
  refLabel?: string
  placement?: Placement
  repair?: { message: string; action?: RepairAction }
  alt: string
  disabled: boolean
  onPick: (target: EditTarget) => void
  onDrop: (target: EditTarget, event: DragEvent<HTMLElement>) => void
  onRemove: (target: EditTarget) => void
}

function PhotoSlot({ triggerId, target, refLabel, placement, repair, alt, disabled, onPick, onDrop, onRemove }: SlotProps) {
  const [dragging, setDragging] = useState(false)
  return <div className={`ca-photo-slot${placement ? ' is-filled' : ''}${dragging ? ' is-dragging' : ''}`}
    onDragOver={event => {
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
      setDragging(!disabled)
    }}
    onDragLeave={event => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false)
    }}
    onDrop={event => { setDragging(false); onDrop(target, event) }}>
    {!placement && <span className="ca-slot-icon"><PhotoIcon /></span>}
    <div className="ca-slot-info">
      <strong>{placement ? (target.refId ? 'Restored photo' : 'Added photo') : 'Missing photo'}</strong>
      <span>{placement?.file.name || refLabel || 'Referenced by the export'}</span>
    </div>
    <div className="ca-slot-controls">
      <button className="ca-timeline-action" id={triggerId} disabled={disabled} type="button" onClick={() => onPick(target)}>{placement ? 'Replace' : 'Add photo'}</button>
      {repair?.action && <button className="ca-timeline-action" disabled={disabled} type="button" onClick={repair.action.onClick}>
        {repair.action.label} <span aria-hidden="true">{repair.action.arrow}</span>
      </button>}
      {placement && <button className="ca-timeline-action secondary" disabled={disabled} type="button" onClick={() => onRemove(target)}>Remove</button>}
    </div>
    {repair && <p className="ca-timeline-feedback ca-slot-feedback" role="status">{repair.message}</p>}
    {placement && <div className="ca-timeline-thumb"><LocalThumbnail file={placement.file} alt={alt} /></div>}
  </div>
}

function contentWithPhotos(text: string, refs: PhotoRef[], renderPhoto: (ref: PhotoRef) => ReactNode) {
  const inline = refs.filter(ref => ref.start !== undefined && ref.end !== undefined)
    .sort((a, b) => a.start! - b.start!)
  const tokens = new Map((inline.length ? inlinePhotoTokens(text) : []).map(token => [token.start, token]))
  const rendered = new Set<string>()
  const parts: ReactNode[] = []
  let cursor = 0
  for (const ref of inline) {
    const start = ref.start!
    const end = ref.end!
    const token = tokens.get(start)
    if (!token || start < cursor || token.end !== end || token.locator !== ref.locator) continue
    if (start > cursor) parts.push(<div className="ca-message-text" key={`text-${cursor}`}>{text.slice(cursor, start)}</div>)
    parts.push(renderPhoto(ref))
    rendered.add(ref.id)
    cursor = end
  }
  if (cursor < text.length) parts.push(<div className="ca-message-text" key={`text-${cursor}`}>{text.slice(cursor)}</div>)
  for (const ref of refs) {
    if (!rendered.has(ref.id)) parts.push(renderPhoto(ref))
  }
  return parts
}

export default function Timeline({ session, onChange, finalRepairAction }: {
  session: Session
  onChange: (session: Session) => void
  finalRepairAction?: RepairAction
}) {
  const prefix = useId()
  const headingId = prefix + '-heading'
  const input = useRef<HTMLInputElement>(null)
  const pendingPick = useRef<EditTarget | null>(null)
  const active = useRef(true)
  const busy = useRef(false)
  const [working, setWorking] = useState(false)
  const [feedback, setFeedback] = useState<TimelineFeedback>()
  const [page, setPage] = useState(0)
  const [focusId, setFocusId] = useState<{ id: string; scroll?: 'center' | 'nearest' }>()
  const lastGap = useRef<Gap | null>(null)
  const latest = useRef(session)
  const gaps = useMemo(() => missingSlots(session), [session])
  const placementsByTurn = useMemo(() => {
    const index = new Map<string, Placement[]>()
    for (const placement of session.placements) {
      const entries = index.get(placement.turnId) ?? []
      entries.push(placement)
      index.set(placement.turnId, entries)
    }
    return index
  }, [session.placements])
  const pages = Math.max(1, Math.ceil(session.chat.turns.length / pageSize))
  const displayedPage = Math.min(page, pages - 1)
  const startIndex = displayedPage * pageSize

  useLayoutEffect(() => { latest.current = session }, [session])
  useEffect(() => {
    const picker = input.current
    const cancelled = () => {
      const target = pendingPick.current
      pendingPick.current = null
      if (target) setFocusId({ id: triggerId(target) })
    }
    picker?.addEventListener('cancel', cancelled)
    return () => picker?.removeEventListener('cancel', cancelled)
  }, [prefix])
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  useLayoutEffect(() => {
    if (!focusId) return
    const node = document.getElementById(focusId.id)
    if (!node) return
    node.focus({ preventScroll: true })
    if (focusId.scroll === 'nearest') node.closest('.ca-slot-controls')?.scrollIntoView({ block: 'nearest' })
    else if (focusId.scroll === 'center') node.scrollIntoView({ block: 'center' })
  }, [focusId])

  function triggerId(target: EditTarget) {
    const key = target.refId ? ['ref', target.refId] : target.placementId ? ['placement', target.placementId] : ['manual']
    return prefix + JSON.stringify([target.turnId, ...key])
  }

  function pick(target: EditTarget) {
    if (busy.current) return
    pendingPick.current = target
    input.current?.click()
  }

  async function attach(target: EditTarget, file: File) {
    if (busy.current) return
    busy.current = true
    const original = latest.current.originals[0]
    setWorking(true)
    setFeedback(undefined)
    try {
      const inspected = await inspectPhoto(file)
      if (!active.current) return
      const current = latest.current
      if (current.originals[0] !== original) return
      const turnIndex = current.chat.turns.findIndex(item => item.id === target.turnId)
      const turn = current.chat.turns[turnIndex]
      if (!turn || turn.variant !== target.variant) return
      const existing = current.placements.find(photo => photo.turnId === turn.id &&
        (target.refId ? photo.refId === target.refId : photo.id === target.placementId))
      const otherOrdinals = current.placements.filter(photo => photo.turnId === turn.id && photo.variant === target.variant && !photo.refId)
      const ordinal = otherOrdinals.reduce((next, photo) => Math.max(next, photo.ordinal + 1), 0)
      const photoIndex = target.refId ? turn.photos.findIndex(ref => ref.id === target.refId) : ordinal
      const photoFile = file.type === inspected.mime ? file : new File([file], file.name, { type: inspected.mime, lastModified: file.lastModified })
      const newPlacement: Placement = existing ? { ...existing, file: photoFile } : {
        id: `photo-${Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('')}`,
        turnId: turn.id, refId: target.refId, variant: target.variant, ordinal: photoIndex, file: photoFile,
      }
      onChange({
        ...current, placements: existing ? current.placements.map(photo => photo.id === existing.id ? newPlacement : photo) : [...current.placements, newPlacement],
      })
      const restoredRefId = existing ? undefined : target.refId
      if (restoredRefId) {
        const repair = { turnIndex, photoIndex, turnId: turn.id, refId: restoredRefId }
        lastGap.current = repair
        setFeedback({ turnId: turn.id, message: 'Photo restored.', repair })
      } else {
        setFeedback({ turnId: turn.id, message: existing ? 'Photo replaced.' : 'Photo added.' })
      }
      setFocusId({ id: triggerId({ ...target, placementId: newPlacement.id }), scroll: restoredRefId ? 'nearest' : undefined })
    } catch (error) {
      if (!active.current) return
      setFeedback({ turnId: target.turnId, error: true, message: error instanceof Error ? error.message : 'This photo could not be opened. Choose a JPEG, PNG or WebP image.' })
      setFocusId({ id: triggerId(target) })
    } finally {
      busy.current = false
      if (active.current) setWorking(false)
    }
  }

  function drop(target: EditTarget, event: DragEvent<HTMLElement>) {
    event.preventDefault()
    event.stopPropagation()
    if (busy.current) return
    const files = event.dataTransfer.files
    if (files.length === 1) void attach(target, files[0])
    else setFeedback({ turnId: target.turnId, error: true, message: 'Drop one local photo here at a time.' })
  }

  function remove(target: EditTarget) {
    if (busy.current || !target.placementId) return
    onChange({ ...session, placements: session.placements.filter(photo => photo.id !== target.placementId) })
    setFeedback({ turnId: target.turnId, message: 'Photo removed.' })
    setFocusId({ id: triggerId({ ...target, placementId: undefined }) })
  }

  function changeVariant(turnId: string, value: string) {
    const variant = value === '' ? undefined : Number(value)
    const turns = session.chat.turns.map(turn => turn.id === turnId ? { ...turn, variant } : turn)
    onChange({ ...session, chat: { ...session.chat, turns } })
    setFeedback(undefined)
  }

  function nextGap(last = lastGap.current) {
    const gap = gaps.find(slot => last
      ? slot.turnIndex > last.turnIndex || (slot.turnIndex === last.turnIndex && slot.photoIndex > last.photoIndex)
      : slot.turnIndex >= startIndex) ?? gaps[0]
    if (!gap) return
    lastGap.current = gap
    setFeedback(undefined)
    setPage(Math.floor(gap.turnIndex / pageSize))
    setFocusId({ id: triggerId({ turnId: gap.turnId, refId: gap.refId }), scroll: 'center' })
  }

  function changePage(value: number) {
    lastGap.current = null
    setPage(value)
    setFocusId({ id: headingId, scroll: 'center' })
  }

  return <section className="ca-timeline" aria-labelledby={headingId}>
    <div className="ca-timeline-head">
      <div>
        <h2 id={headingId} tabIndex={-1}>Transcript</h2>
        <p aria-live="polite" aria-atomic="true">{session.chat.turns.length.toLocaleString()} {session.chat.turns.length === 1 ? 'message' : 'messages'}
          <span aria-hidden="true"> · </span>{gaps.length.toLocaleString()} missing {gaps.length === 1 ? 'photo' : 'photos'}</p>
      </div>
      {gaps.length > 0 && <button type="button" className="ca-timeline-action" disabled={working} onClick={() => nextGap()}>Next missing photo <span aria-hidden="true">↓</span></button>}
    </div>
    {session.chat.warnings.length > 0 && <details className="ca-source-notes">
      <summary>Source notes ({session.chat.warnings.length})</summary>
      <ul>{session.chat.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
    </details>}
    <input ref={input} type="file" hidden aria-label="Choose a local photo" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" onChange={event => {
      const file = event.currentTarget.files?.[0]
      const target = pendingPick.current
      event.currentTarget.value = ''
      pendingPick.current = null
      if (file && target) void attach(target, file)
    }} />
    <ol className="ca-message-list" start={startIndex + 1}>
      {session.chat.turns.slice(startIndex, startIndex + pageSize).map((turn, pageIndex) => {
        const messageNumber = startIndex + pageIndex + 1
        const refs = turn.photos.filter(ref => isDisplayed(ref, turn))
        const refNumbers = new Map(refs.map((ref, index) => [ref.id, index + 1]))
        const placements = placementsByTurn.get(turn.id) ?? []
        const sourcePlacements = new Map(placements.filter(photo => photo.refId).map(photo => [photo.refId, photo]))
        const manual = placements.filter(photo => !photo.refId && photo.variant === turn.variant).sort((a, b) => a.ordinal - b.ordinal)
        const text = turn.variant === undefined ? turn.text : turn.variants?.[turn.variant] ?? turn.text
        const time = turn.variant === undefined ? turn.time : turn.variantTimes?.[turn.variant] ??
          (turn.variant === turn.sourceSwipeId ? turn.time : undefined)
        const author = turn.name || (turn.role === 'assistant' ? 'Character' : turn.role === 'user' ? 'You' : 'Other')
        const turnTarget = { turnId: turn.id, variant: turn.variant }
        const otherMedia = turn.attachments?.filter(ref => isDisplayed(ref, turn)) ?? []
        const alternatePhotos = turn.photos.filter(ref => ref.variant === turn.variant && ref.selected === false)
        const firstLetter = Array.from(author.trim())[0] || '·'
        function slot(target: EditTarget, placement: Placement | undefined, alt: string, refLabel?: string) {
          const repair: SlotProps['repair'] = placement && feedback?.repair?.turnId === turn.id && feedback.repair.refId === target.refId
            ? {
                message: gaps.length ? feedback.message : `${feedback.message} No missing photos left in the displayed replies.`,
                action: gaps.length
                  ? { label: 'Next missing photo', arrow: '↓', onClick: () => nextGap(feedback.repair) }
                  : finalRepairAction,
              }
            : undefined
          return <PhotoSlot key={triggerId(target)} triggerId={triggerId(target)} target={target} placement={placement}
            alt={alt} refLabel={refLabel} repair={repair} disabled={working} onPick={pick} onDrop={drop} onRemove={remove} />
        }
        return <li key={turn.id} className={`ca-message ca-role-${turn.role}`}>
          <article aria-label={`Message ${messageNumber} from ${author}`}>
            <header className="ca-message-head">
              <span className="ca-message-avatar" aria-hidden="true">{firstLetter}</span>
              <div className="ca-speaker">
                <strong>{author}</strong>
                <div className="ca-turn-meta"><span>Message {messageNumber}</span>{time && <><span aria-hidden="true"> · </span><span>{localTime(time)}</span></>}
                  {turn.hidden && <><span aria-hidden="true"> · </span><span>Hidden from source context</span></>}
                </div>
              </div>
            </header>
            <div className="ca-message-content">
              {!!turn.variants?.length && <label className="ca-variant-select">Reply
                <select value={turn.variant ?? ''} disabled={working} onChange={event => changeVariant(turn.id, event.target.value)}>
                  {(turn.variant === undefined || turn.sourceSwipeId === undefined || turn.variants[turn.sourceSwipeId] !== turn.text) && <option value="">Saved message</option>}
                  {turn.variants.map((reply, index) => <option key={index} value={index}>{index + 1} of {turn.variants!.length}{reply === turn.text ? ' · saved words' : ''}</option>)}
                </select>
              </label>}
              {contentWithPhotos(text, refs, ref => {
                const placement = sourcePlacements.get(ref.id)
                return slot({ ...turnTarget, refId: ref.id, placementId: placement?.id }, placement,
                  `Restored photo ${refNumbers.get(ref.id)} on message ${messageNumber} from ${author}`, ref.label)
              })}
              {manual.map((placement, index) => slot({ ...turnTarget, placementId: placement.id }, placement,
                `Added photo ${index + 1} on message ${messageNumber} from ${author}`))}
              {otherMedia.length > 0 && <ul className="ca-other-media">{otherMedia.map(ref => <li key={ref.id}>
                {ref.label || 'Untitled attachment'} <span>· {ref.kind ?? 'file'} reference only</span>
              </li>)}</ul>}
              {alternatePhotos.length > 0 && <details className="ca-turn-details">
                <summary>Other source gallery photos ({alternatePhotos.length})</summary>
                <ul>{alternatePhotos.map(ref => <li key={ref.id}>{ref.label}</li>)}</ul>
              </details>}
              {turn.displayText !== undefined && turn.displayText !== turn.text && <details className="ca-turn-details">
                <summary>Alternate source display text</summary><p className="ca-message-text">{turn.displayText}</p>
              </details>}
              <button id={triggerId(turnTarget)} type="button" className="ca-add-after" disabled={working} onClick={() => pick(turnTarget)}>
                <span aria-hidden="true">＋</span> Add photo here
              </button>
              {feedback?.turnId === turn.id && !feedback.repair && <p className={`ca-timeline-feedback${feedback.error ? ' is-error' : ''}`}
                role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
            </div>
          </article>
        </li>
      })}
    </ol>
    {pages > 1 && <nav className="ca-timeline-pagination" aria-label="Transcript pages">
      <button className="ca-timeline-action" type="button" disabled={displayedPage <= 0} onClick={() => changePage(displayedPage - 1)}>Previous</button>
      <span>Page {displayedPage + 1} of {pages}</span>
      <button className="ca-timeline-action" type="button" disabled={displayedPage + 1 >= pages} onClick={() => changePage(displayedPage + 1)}>Next</button>
    </nav>}
  </section>
}
