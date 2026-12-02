import { useEffect, useId, useRef } from 'react'
import type { ReactNode } from 'react'
import type { CopyEntry } from './PasteChat'

const paths = {
  archive: (
    <>
      <rect x="3" y="4" width="18" height="4" rx="1" />
      <path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4" />
    </>
  ),
  upload: (
    <>
      <path d="M12 16V3m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" />
    </>
  ),
  folder: <path d="M3 9V6a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v2M3 10h18l-2 9H4z" />,
  chat: (
    <>
      <path d="M20 14a2 2 0 0 1-2 2H9l-5 4V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2z" />
      <path d="M8 8h8M8 12h5" />
    </>
  ),
  page: (
    <>
      <path d="M5 3h9l5 5v13H5zM14 3v5h5M8.5 12h7M8.5 16h5" />
    </>
  ),
  card: (
    <>
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <circle cx="8.5" cy="10" r="1.75" />
      <path d="M5.5 15c.6-2.9 5.5-2.9 6 0M14.5 10h4M14.5 14h3" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="10" width="14" height="11" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3" />
    </>
  ),
  chevron: <path d="m9 5 7 7-7 7" />,
  down: <path d="m6 9 6 6 6-6" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  back: <path d="M19 12H5m6-6-6 6 6 6" />,
  save: (
    <>
      <path d="M12 3v12m-5-5 5 5 5-5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
    </>
  ),
  arrow: <path d="M4 12h15m-6-6 6 6-6 6" />,
  book: (
    <>
      <path d="M12 5.5C8.5 3.5 5.5 4 3 5v14c3-1.5 6-1.6 9 .2 3-1.8 6-1.7 9-.2V5c-2.5-1-5.5-1.5-9 .5zm0 0v13" />
    </>
  ),
} as const

export function Icon({ name, size = 18 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths[name]}
    </svg>
  )
}

export function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  return (
    <dialog
      className="ca-modal"
      ref={dialog}
      aria-labelledby={titleId}
      onCancel={onClose}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return
        const box = event.currentTarget.getBoundingClientRect()
        if (
          event.clientX < box.left ||
          event.clientX > box.right ||
          event.clientY < box.top ||
          event.clientY > box.bottom
        )
          onClose()
      }}
    >
      <div className="ca-modal-heading">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="ca-icon-button" onClick={onClose} aria-label="Close dialog">
          <Icon name="close" />
        </button>
      </div>
      {children}
    </dialog>
  )
}

export const candySaverGuide = 'https://minx-chat.github.io/chat-archive/candy-chat-saver/'

const formats = [
  {
    title: 'SillyTavern',
    detail: 'Chat export',
    ext: 'JSONL',
    icon: 'chat',
    instructions:
      'In SillyTavern, open the chat management menu for your conversation and export the chat as JSONL. Choose that file with Open chat export. The solo reader has been tested with a SillyTavern 1.19.1 export.',
  },
  {
    title: 'JanitorAI',
    detail: 'Berry Downloader',
    ext: 'JSON',
    icon: 'page',
    instructions:
      'In Berry’s JanitorAI Downloader, choose “Download Chat Archive (.json)”. Open that JSON file here. This experimental reader supports the Berry archive format.',
  },
  {
    title: 'Character card',
    detail: 'Optional companion',
    ext: 'PNG',
    icon: 'card',
    instructions:
      'Open a conversation first, then choose Add character card. Pick the original character-card PNG and review its name and persona before pairing it with the chat.',
  },
  {
    title: 'Candy.ai',
    detail: 'Messages and photos',
    ext: '',
    icon: 'chat',
    instructions:
      'Open your conversation on Candy.ai and use Candy Chat Saver to download the messages and photos together. If you already have the text, you can paste it here.',
  },
  {
    title: 'OurDream',
    detail: 'OurDream Chat Exporter',
    ext: 'TXT',
    icon: 'page',
    instructions:
      'In the community tool OurDream Chat Exporter by generdio, choose Download Chat as File. Open the labeled TXT file here. The exporter saves dialogue by paragraph and omits participant names. For copied messages, use the OurDream button above.',
  },
  {
    title: 'Saved archive',
    detail: 'Chat Archive',
    ext: 'ZIP',
    icon: 'archive',
    instructions:
      'Choose Open saved archive and select the .chatarchive.zip you downloaded here. It contains the original files, photo placements and reviewed conversation.',
  },
] as const

export function FileGuide({ onCopy, disabled }: { onCopy: (entry: CopyEntry) => void; disabled: boolean }) {
  return (
    <section className="ca-guide" id="ca-file-guide" aria-labelledby="ca-guide-title">
      <div className="ca-copy-entry">
        <div>
          <h2>Bring a copied chat</h2>
          <p>Paste messages from your conversation or choose a saved text file.</p>
        </div>
        <div className="ca-copy-entry-actions">
          {(['Candy.ai', 'OurDream'] as const).map((provider) => (
            <button
              key={provider}
              type="button"
              className="ca-btn"
              disabled={disabled}
              onClick={() => onCopy({ provider })}
            >
              {provider} <Icon name="arrow" size={15} />
            </button>
          ))}
          <button
            type="button"
            className="ca-inline-action"
            disabled={disabled}
            onClick={() => onCopy({ provider: 'Other', manual: true })}
          >
            Enter messages manually
          </button>
        </div>
      </div>
      <div className="ca-section-heading">
        <h2 id="ca-guide-title">File guide</h2>
        <span>Find the format your exporter saved.</span>
      </div>
      <div className="ca-formats">
        {formats.map((format) => (
          <details className="ca-format" key={format.title}>
            <summary>
              <span className="ca-format-icon">
                <Icon name={format.icon} size={22} />
              </span>
              <span className="ca-format-copy">
                <strong>{format.title}</strong>
                <small>
                  {format.detail}{format.ext && <> <span aria-hidden="true">·</span> {format.ext}</>}
                </small>
              </span>
              <span className="ca-format-chevron">
                <Icon name="down" size={16} />
              </span>
            </summary>
            <p>{format.instructions}</p>
            {format.title === 'Candy.ai' && (
              <div className="ca-copy-entry-actions ca-format-action">
                <a className="ca-btn ca-btn-primary" href={candySaverGuide} target="_blank" rel="noreferrer">Get Candy Chat Saver</a>
                <button type="button" className="ca-btn" disabled={disabled} onClick={() => onCopy({ provider: 'Candy.ai' })}>
                  Paste or open a chat
                </button>
              </div>
            )}
          </details>
        ))}
      </div>
    </section>
  )
}
