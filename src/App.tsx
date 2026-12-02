import { useEffect, useRef, useState } from 'react'
import { compareArchive, inspectPhoto, openArchive, openTransfer, saveArchive, saveArchiveTo } from './archive'
import type { Session } from './archive'
import { parseCard, readSource } from './sources'
import Timeline, { countMissingPhotos } from './Timeline'
import TransferPanel, { TransferPreview, type TransferDraft } from './TransferPanel'
import { FileGuide, Icon, Modal } from './ViewerChrome'
import PasteChat, { canConfirmSpeakers, ConfirmSpeakers, type CopyEntry } from './PasteChat'
import { minxImportLive, minxImportOffer, minxImportUrl } from './minx-import'
import './styles.css'

type TransferBundle = Awaited<ReturnType<typeof openTransfer>>
type Card = Awaited<ReturnType<typeof parseCard>>
type Screen = 'read' | 'save' | 'transfer'
type FileKind = 'chat' | 'archive' | 'card' | 'transfer'
type SavePicker = (options: {
  suggestedName: string
  types: { description: string; accept: Record<string, string[]> }[]
}) => Promise<FileSystemFileHandle>

export interface AppProps {
  onTransfer?: (bundle: TransferBundle) => void | Promise<void>
  openTransferInMinx?: (file: Blob) => Promise<void>
  assetBase?: string
  initialSession?: Session
  initialTransferFile?: File
  startTransfer?: boolean
  preferTransferFile?: boolean
}

const inputs: Record<FileKind, { label: string; accept: string }> = {
  chat: { label: 'Open chat export', accept: '.json,.jsonl,.txt,application/json,text/plain' },
  archive: { label: 'Open saved archive', accept: '.chatarchive.zip,.zip,application/zip' },
  card: { label: 'Add character card', accept: '.png,image/png' },
  transfer: { label: 'Choose transfer file', accept: '.minx.zip,.zip,application/zip' },
}

function useDownload(blob: Blob | null) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    if (!blob) {
      setUrl('')
      return
    }
    const objectUrl = URL.createObjectURL(blob)
    setUrl(objectUrl)
    return () => URL.revokeObjectURL(objectUrl)
  }, [blob])
  return blob ? url : ''
}

function bytes(size: number) {
  return size < 1024 * 1024
    ? `${Math.ceil(size / 1024).toLocaleString()} KB`
    : `${(size / (1024 * 1024)).toFixed(1)} MB`
}

function CardSummary({ card, files }: { card: Card; files: readonly File[] }) {
  const [portrait, setPortrait] = useState<Blob | null>(null)
  const portraitUrl = useDownload(portrait)
  useEffect(() => {
    let active = true
    setPortrait(null)
    void (async () => {
      for (const file of files) {
        if (!active) return
        try {
          const signature = new Uint8Array(await file.slice(0, 2).arrayBuffer())
          if (signature[0] !== 137 || signature[1] !== 80) continue
          const source = await parseCard(file)
          if (source.name !== card.name || source.persona !== card.persona) continue
          const info = await inspectPhoto(file)
          if (active) setPortrait(file.slice(0, file.size, info.mime))
          return
        } catch {
          /* A card can have valid metadata and an unsupported portrait. */
        }
      }
    })()
    return () => {
      active = false
    }
  }, [files, card])
  return (
    <div className="ca-card-summary">
      {portraitUrl && <img src={portraitUrl} width="76" height="90" alt="Character card portrait" />}
      <div>
        <h3>{card.name}</h3>
        <p className="ca-card-persona">{card.persona || 'This card has no persona description.'}</p>
      </div>
    </div>
  )
}

function App({ onTransfer, openTransferInMinx, assetBase = './brand/', initialSession, initialTransferFile, startTransfer, preferTransferFile }: AppProps) {
  const showTransferFirst = Boolean(onTransfer && preferTransferFile)
  const [session, setSession] = useState<Session | null>(initialSession ?? null)
  const [transferDraft, setTransferDraft] = useState<TransferDraft>()
  const [externalTransfer, setExternalTransfer] = useState<TransferBundle | null>(null)
  const [copyEntry, setCopyEntry] = useState<CopyEntry | null>(null)
  const [screen, setScreen] = useState<Screen>(startTransfer && initialSession?.chat.solo ? 'transfer' : 'read')
  const [dialog, setDialog] = useState<'about' | 'clear' | 'card' | null>(null)
  const [pendingCard, setPendingCard] = useState<{ file: File; card: Card } | null>(null)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState('')
  const [canCancel, setCanCancel] = useState(false)
  const [notice, setNotice] = useState(initialSession && !startTransfer ? 'Select Save archive to keep a ZIP of this chat and any photos you add.' : '')
  const [error, setError] = useState('')
  const [savedBlob, setSavedBlob] = useState<Blob | null>(null)
  const savedUrl = useDownload(savedBlob)
  const [isDragging, setIsDragging] = useState(false)
  const dragDepth = useRef(0)
  const running = useRef(false)
  const reading = useRef<AbortController | null>(null)
  const pickers = useRef<Partial<Record<FileKind, HTMLInputElement | null>>>({})
  const top = useRef<HTMLDivElement>(null)
  const openedInitialTransfer = useRef(false)
  const savePicker =
    typeof window === 'undefined'
      ? undefined
      : (window as Window & { showSaveFilePicker?: SavePicker }).showSaveFilePicker
  useEffect(
    () => () => {
      reading.current?.abort()
    },
    [],
  )

  useEffect(() => {
    if (!dirty) return
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [dirty])

  const choose = (kind: FileKind) => pickers.current[kind]?.click()
  function update(next: Session) {
    setSession(next)
    setDirty(true)
    setSavedBlob(null)
    setNotice('')
    setError('')
  }
  function reset() {
    setSession(null)
    setTransferDraft(undefined)
    setExternalTransfer(null)
    setCopyEntry(null)
    setSavedBlob(null)
    setPendingCard(null)
    setDialog(null)
    setError('')
    setNotice('')
    setDirty(false)
    setScreen('read')
  }
  function go(next: Screen) {
    setScreen(next)
    setNotice('')
    setError('')
    top.current?.scrollIntoView({ block: 'start' })
  }
  async function task(label: string, run: () => Promise<void>) {
    if (running.current) return
    running.current = true
    setBusy(label)
    setError('')
    setNotice('')
    try {
      await run()
    } catch (cause) {
      if (cause instanceof Error && cause.name === 'AbortError')
        setNotice('Cancelled. Your current session is still here.')
      else setError(cause instanceof Error ? cause.message : 'The file could not be read. Please choose it again.')
    } finally {
      running.current = false
      setBusy('')
      setCanCancel(false)
      reading.current = null
    }
  }
  async function read(kind: FileKind, file: File) {
    await task('Reading file on this device…', async () => {
      const controller = new AbortController()
      reading.current = controller
      setCanCancel(kind === 'chat' || kind === 'card')
      if (kind === 'card') {
        const card = await parseCard(file, controller.signal)
        setPendingCard({ file, card })
      } else if (kind === 'transfer') {
        const bundle = await openTransfer(file)
        setTransferDraft(undefined)
        setExternalTransfer(bundle)
        if (preferTransferFile && onTransfer) {
          await onTransfer(bundle)
          return
        }
      } else {
        let next: Session
        if (kind === 'archive') next = await openArchive(file)
        else {
          const result = await readSource(file, { signal: controller.signal, allowExperimental: true })
          if (!result.chat) {
            const issue = result.issues[0]
            if (issue?.code === 'unrecognized-text') {
              openCopy({ provider: 'Other', file })
              return
            }
            throw new Error(issue?.message ?? result.detection.instructions)
          }
          next = { chat: result.chat, originals: [file], placements: [] }
        }
        const checkingDownload = kind === 'archive' && screen === 'save' && session
        if (checkingDownload && !(await compareArchive(checkingDownload, next))) {
          throw new Error(
            'This is a different archive. Choose the ZIP you just saved to check it against this conversation.',
          )
        }
        if (!checkingDownload) {
          setSession(next)
          setTransferDraft(undefined)
        }
        setDirty(false)
        setSavedBlob(null)
        setScreen('read')
        setNotice(
          checkingDownload
            ? 'Archive checked. The saved file matches this conversation and its photos.'
            : kind === 'archive'
              ? 'Archive checked. Your conversation and photos are ready.'
              : '',
        )
      }
      top.current?.scrollIntoView({ block: 'start' })
    })
  }
  useEffect(() => {
    if (!initialTransferFile || !onTransfer || openedInitialTransfer.current) return
    openedInitialTransfer.current = true
    void read('transfer', initialTransferFile)
  }, [initialTransferFile, onTransfer])
  function openCopy(entry: CopyEntry) {
    setError('')
    setNotice('')
    setCopyEntry(entry)
    top.current?.scrollIntoView({ block: 'start' })
  }
  function finishCopy(next: Session) {
    setTransferDraft(undefined)
    update(next)
    setCopyEntry(null)
    setScreen('read')
    setNotice('Conversation opened. Save an archive to keep your reviewed messages and original text.')
    top.current?.scrollIntoView({ block: 'start' })
  }
  function pairCard() {
    if (!session || !pendingCard) return
    update({ ...session, card: pendingCard.card, originals: [...session.originals, pendingCard.file] })
    setPendingCard(null)
    setNotice('Character card paired with this conversation.')
  }
  async function prepareSave() {
    if (!session) return
    await task('Preparing your archive…', async () => setSavedBlob(await saveArchive(session)))
  }
  async function saveDirectly() {
    if (!session || !savePicker) return
    await task('Saving your archive…', async () => {
      const handle = await savePicker.call(window, {
        suggestedName: 'conversation.chatarchive.zip',
        types: [{ description: 'Chat Archive ZIP', accept: { 'application/zip': ['.zip'] } }],
      })
      const controller = new AbortController()
      reading.current = controller
      const sink = await handle.createWritable()
      setCanCancel(true)
      await saveArchiveTo(session, sink, controller.signal)
      setCanCancel(false)
      setBusy('Checking the saved file…')
      const actual = await openArchive(await handle.getFile())
      if (!(await compareArchive(session, actual)))
        throw new Error('The saved ZIP differs from this conversation. Choose another location and save again.')
      setDirty(false)
      setNotice('Archive checked. The saved file matches this conversation and its photos.')
    })
  }

  const isHome = !session && !externalTransfer && !copyEntry
  const showMinxOffer = minxImportLive && !onTransfer
  const canReviewAfterRepair = showMinxOffer && !busy && session?.chat.solo &&
    session.chat.turns.some(turn => !turn.hidden && (turn.role === 'user' || turn.role === 'assistant'))
  return (
    <div className="ca-app" ref={top}>
      <div className="ca-shell">
        <header className="ca-header">
          <div className="ca-wordmark">
            <span className="ca-bookmark">
              <Icon name="book" size={24} />
            </span>
            Chat Archive
          </div>
          <nav aria-label="Archive navigation">
            {isHome && <a href="#ca-file-guide">File guide</a>}
            <button type="button" onClick={() => setDialog('about')}>
              About
            </button>
            {!isHome && (
              <button type="button" disabled={!!busy} onClick={() => (dirty ? setDialog('clear') : reset())}>
                Clear session
              </button>
            )}
          </nav>
        </header>

        {(busy || notice || error) && (
          <div
            className={error ? 'ca-feedback ca-feedback-error' : 'ca-feedback'}
            role={error ? 'alert' : 'status'}
          >
            {error || busy || notice}
            {canCancel && (
              <button className="ca-inline-action" type="button" onClick={() => reading.current?.abort()}>
                Cancel
              </button>
            )}
          </div>
        )}
        {(Object.keys(inputs) as FileKind[])
          .filter((kind) => kind !== 'transfer' || onTransfer)
          .map((kind) => (
            <input
              key={kind}
              type="file"
              hidden
              accept={inputs[kind].accept}
              aria-label={inputs[kind].label}
              ref={(element) => {
                pickers.current[kind] = element
              }}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ''
                if (file) void read(kind, file)
              }}
            />
          ))}
        {isHome && (
          <main>
            <section
              className={`ca-hero${isDragging ? ' ca-drop-active' : ''}`}
              onDragEnter={(event) => {
                if (!event.dataTransfer.types.includes('Files')) return
                event.preventDefault()
                dragDepth.current++
                setIsDragging(true)
              }}
              onDragOver={(event) => {
                if (event.dataTransfer.types.includes('Files')) event.preventDefault()
              }}
              onDragLeave={(event) => {
                if (!event.dataTransfer.types.includes('Files')) return
                if (--dragDepth.current <= 0) setIsDragging(false)
              }}
              onDrop={(event) => {
                event.preventDefault()
                dragDepth.current = 0
                setIsDragging(false)
                const file = event.dataTransfer.files[0]
                if (!file) return
                if (event.dataTransfer.files.length !== 1) {
                  setError('Choose one chat export or saved archive at a time.')
                  return
                }
                const name = file.name.toLowerCase()
                const kind =
                  onTransfer && /\.minx(?: \(\d+\)| \d+)?\.zip$/.test(name)
                    ? 'transfer'
                    : name.endsWith('.zip')
                      ? 'archive'
                      : 'chat'
                void read(kind, file)
              }}
              aria-labelledby="ca-hero-title"
            >
              <div className="ca-hero-copy">
                <h1 id="ca-hero-title">
                  {showTransferFirst ? 'Open your Minx transfer' : <>
                    Keep the whole
                    <br />
                    <em>conversation.</em>
                  </>}
                </h1>
                <p>
                  {showTransferFirst
                    ? 'Choose the .minx.zip file you just saved. Review it on this device before you send it to Minx.'
                    : 'Open a chat export or bring your copied messages. Put photos back in place and keep a copy you can read offline.'}
                </p>
                <div className="ca-hero-actions">
                  {showTransferFirst && (
                    <button type="button" className="ca-btn ca-btn-primary" disabled={!!busy} onClick={() => choose('transfer')}>
                      <Icon name="upload" />
                      Choose transfer file
                    </button>
                  )}
                  <button
                    type="button"
                    className={showTransferFirst ? 'ca-btn' : 'ca-btn ca-btn-primary'}
                    disabled={!!busy}
                    onClick={() => choose('chat')}
                  >
                    <Icon name="upload" />
                    Open chat export
                  </button>
                  <button type="button" className="ca-btn" disabled={!!busy} onClick={() => choose('archive')}>
                    <Icon name="folder" />
                    Open saved archive
                  </button>
                </div>
                <div className="ca-local-note">
                  <Icon name="lock" size={15} />
                  <span>Your files stay in this tab until you save them.</span>
                </div>
                {showMinxOffer && (
                  <div className="ca-import-offer">
                    <p>{minxImportOffer}</p>
                    <a className="ca-inline-action" href={minxImportUrl} target="_blank" rel="noopener noreferrer">
                      Open a chat export on Minx <Icon name="arrow" size={16} />
                    </a>
                  </div>
                )}
                {onTransfer && !showTransferFirst && (
                  <button
                    type="button"
                    className="ca-inline-action"
                    disabled={!!busy}
                    onClick={() => choose('transfer')}
                  >
                    Choose transfer file <Icon name="arrow" size={15} />
                  </button>
                )}
              </div>
              <div className="ca-art" aria-hidden="true">
                <div className="ca-print">
                  <img src={`${assetBase}hero.webp`} alt="" width="1800" height="600" draggable={false} />
                </div>
              </div>
              {isDragging && <div className="ca-drop-label">Drop to open</div>}
            </section>
            <FileGuide onCopy={openCopy} disabled={!!busy} />
          </main>
        )}
        {copyEntry && (
          <PasteChat
            entry={copyEntry}
            onOpen={finishCopy}
            onDirty={() => setDirty(true)}
            onBack={() => (dirty ? setDialog('clear') : reset())}
          />
        )}
        {externalTransfer && (
          <main className="ca-work">
            <TransferPreview transfer={externalTransfer} onBack={reset} onTransfer={onTransfer} />
          </main>
        )}
        {session && screen === 'read' && (
          <main className="ca-work">
            <header className="ca-work-heading">
              <div>
                <div className="ca-kicker">
                  <Icon name="book" size={16} />
                  {session.chat.source}
                </div>
                <h1>{session.chat.title}</h1>
              </div>
              <div className="ca-row-actions">
                <button
                  type="button"
                  className={showMinxOffer && session.chat.solo ? 'ca-btn ca-btn-primary' : 'ca-btn'}
                  onClick={() => go('transfer')}
                  disabled={!session.chat.solo || !!busy}
                >
                  {showMinxOffer ? 'Import to Minx' : 'Continue on Minx'} <Icon name="arrow" size={16} />
                </button>
                <button
                  type="button"
                  className={showMinxOffer && session.chat.solo ? 'ca-btn' : 'ca-btn ca-btn-primary'}
                  disabled={!!busy}
                  onClick={() => go('save')}
                >
                  <Icon name="save" />
                  Save archive
                </button>
              </div>
            </header>
            {showMinxOffer && session.chat.solo && (
              <aside className="ca-import-offer" aria-label="Minx import offer"><p>{minxImportOffer}</p></aside>
            )}
            {canConfirmSpeakers(session) ? (
              <ConfirmSpeakers session={session} onChange={update} />
            ) : (
              !session.chat.solo && (
                <p className="ca-note">
                  Minx transfers require a verified one-to-one conversation. You can save this entire chat as an
                  archive.
                </p>
              )
            )}
            <aside className="ca-profile-row">
              {session.card ? (
                <>
                  <span>
                    <Icon name="card" />
                    Character card <strong>{session.card.name}</strong>
                  </span>
                  <button className="ca-inline-action" type="button" onClick={() => setDialog('card')}>
                    Card details <Icon name="arrow" size={16} />
                  </button>
                </>
              ) : (
                <>
                  <span>
                    <Icon name="card" />
                    Have a character card for this chat?
                  </span>
                  <button
                    type="button"
                    className="ca-inline-action"
                    disabled={!!busy}
                    onClick={() => choose('card')}
                  >
                    Add character card <Icon name="arrow" size={16} />
                  </button>
                </>
              )}
            </aside>
            <Timeline session={session} onChange={update} finalRepairAction={canReviewAfterRepair ? {
              label: transferDraft ? 'Resume Minx import' : 'Review for Minx',
              arrow: '→',
              onClick: () => go('transfer'),
            } : undefined} />
          </main>
        )}
        {session && screen === 'transfer' && (
          <main className="ca-work">
            <TransferPanel
              session={session}
              card={session.card}
              draft={transferDraft}
              onBack={(draft) => {
                setTransferDraft(draft)
                go('read')
              }}
              onTransfer={onTransfer}
              openTransferInMinx={openTransferInMinx}
            />
          </main>
        )}
        {session && screen === 'save' && (
          <main className="ca-work ca-save">
            <button type="button" className="ca-back" disabled={!!busy} onClick={() => go('read')}>
              <Icon name="back" size={16} />
              Back to conversation
            </button>
            <div className="ca-work-heading">
              <div>
                <h1>Save your archive</h1>
                <p>
                  A portable copy of {session.chat.title}, including the original files and every photo you added.
                </p>
              </div>
            </div>
            <div className="ca-save-grid">
              <section className="ca-inventory">
                <h2>In this archive</h2>
                <dl>
                  {[
                    ['Messages', session.chat.turns.length],
                    ['Attached photos', session.placements.length],
                    ['Missing photos in displayed replies', countMissingPhotos(session)],
                    [
                      'Alternate replies',
                      session.chat.turns.reduce(
                        (sum, turn) =>
                          sum + (turn.variants?.length || 0) - Number(turn.variants?.includes(turn.text) === true),
                        0,
                      ),
                    ],
                    ['Hidden turns', session.chat.turns.filter((turn) => turn.hidden).length],
                    [
                      'Other media references',
                      session.chat.turns.reduce((sum, turn) => sum + (turn.attachments?.length || 0), 0),
                    ],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{Number(value).toLocaleString()}</dd>
                    </div>
                  ))}
                </dl>
                <h3>Original files</h3>
                <ul>
                  {session.originals.map((file, index) => (
                    <li key={index}>
                      <span>{file.name}</span>
                      <small>{bytes(file.size)}</small>
                    </li>
                  ))}
                </ul>
              </section>
              <section className="ca-save-action">
                <span className="ca-save-icon">
                  <Icon name="archive" size={28} />
                </span>
                <h2>Private archive</h2>
                <p>
                  Anyone with this ZIP can read the conversation and its original files. Choose a place you trust.
                </p>
                {savedUrl ? (
                  <>
                    <a
                      className="ca-btn ca-btn-primary"
                      href={savedUrl}
                      download="conversation.chatarchive.zip"
                      onClick={() => setNotice('Download started. Open the saved file to check it.')}
                    >
                      <Icon name="save" />
                      Download archive
                    </a>
                    <p className="ca-fineprint">
                      {bytes(savedBlob!.size)} <span aria-hidden="true">·</span> .chatarchive.zip
                    </p>
                    <button
                      type="button"
                      className="ca-inline-action"
                      disabled={!!busy}
                      onClick={() => choose('archive')}
                    >
                      Open saved archive <Icon name="arrow" size={15} />
                    </button>
                  </>
                ) : (
                  <div className="ca-save-buttons">
                    <button
                      type="button"
                      className="ca-btn ca-btn-primary"
                      disabled={!!busy}
                      onClick={() => void prepareSave()}
                    >
                      <Icon name="archive" />
                      Prepare download
                    </button>
                    {savePicker && (
                      <button
                        type="button"
                        className="ca-btn"
                        disabled={!!busy}
                        onClick={() => void saveDirectly()}
                      >
                        Save directly to file
                      </button>
                    )}
                  </div>
                )}
              </section>
            </div>
            {showMinxOffer && session.chat.solo && (
              <aside className="ca-import-offer" aria-label="Minx import offer">
                <p>{minxImportOffer}</p>
                <button type="button" className="ca-inline-action" disabled={!!busy} onClick={() => go('transfer')}>
                  Import to Minx <Icon name="arrow" size={16} />
                </button>
              </aside>
            )}
          </main>
        )}
        <footer className="ca-footer">
          <span>
            <img src={`${assetBase}logo.svg`} alt="" width="19" height="19" />
            Made by Minx.chat
          </span>
          <span>
            <Icon name="lock" size={13} />
            Local file viewer
          </span>
        </footer>
      </div>
      {dialog === 'about' && (
        <Modal title="About Chat Archive" onClose={() => setDialog(null)}>
          <p>
            Chat Archive is an open-source local file viewer made by Minx.chat. Use it to read exported chats,
            restore their photos and keep a portable archive.
          </p>
          <p>
            Your open conversation lives in this tab’s memory. Save a private archive to keep your edits after
            closing it.
          </p>
          <p>
            You can also choose individual messages and photos for a Minx transfer. You’ll review the selection
            before you decide what to share.
          </p>
        </Modal>
      )}
      {dialog === 'clear' && (
        <Modal title="Clear this session?" onClose={() => setDialog(null)}>
          <p>
            You have unsaved edits. Clearing this tab removes the open conversation and your changes from its
            memory.
          </p>
          <div className="ca-row-actions">
            <button type="button" className="ca-btn" onClick={() => setDialog(null)}>
              Keep editing
            </button>
            <button type="button" className="ca-btn ca-btn-primary" onClick={reset}>
              Clear session
            </button>
          </div>
        </Modal>
      )}
      {pendingCard && (
        <Modal title="Pair character card?" onClose={() => setPendingCard(null)}>
          <p>Review the character before adding this card to your local archive.</p>
          <CardSummary card={pendingCard.card} files={[pendingCard.file]} />
          <div className="ca-row-actions">
            <button type="button" className="ca-btn" onClick={() => setPendingCard(null)}>
              Cancel
            </button>
            <button type="button" className="ca-btn ca-btn-primary" onClick={pairCard}>
              Pair card
            </button>
          </div>
        </Modal>
      )}
      {dialog === 'card' && session?.card && (
        <Modal title="Character card" onClose={() => setDialog(null)}>
          <CardSummary card={session.card} files={session.originals} />
          <p>
            The portrait stays with your private archive. You can edit the name and persona when preparing a Minx
            transfer.
          </p>
        </Modal>
      )}
    </div>
  )
}

export { App }
export default App
