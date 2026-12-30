import { useEffect, useState } from 'react'
import {
  formatBytes,
  type DownloadItemInfo,
  type DownloadsSummary,
  type DownloadState,
} from '../shared/downloads.ts'
import { CHECK, CLOSE, COPY, DOWNLOAD, FILE, FOLDER, PAUSE, PLAY } from './icons.tsx'
import { useText } from './text.ts'
import { TIME } from './time.ts'
import { useDownloads } from './useDownloads.ts'

const COPIED_FOR = 2000

const isActive = (state: DownloadState): boolean => state === 'progressing' || state === 'paused'

const isResumable = (item: DownloadItemInfo): boolean =>
  item.state === 'paused' || (item.state === 'interrupted' && item.canResume === true)

const isInFlight = (item: DownloadItemInfo): boolean => isActive(item.state) || isResumable(item)

function hostOf(origin: string, url: string): string {
  const raw = origin || url
  if (raw === '') return ''
  try {
    return new URL(raw).host
  } catch {
    return raw
  }
}

function DownloadRow({ item }: { item: DownloadItemInfo }) {
  const { downloads: words } = useText()
  const { run } = window.browser
  const [isCopied, setCopied] = useState(false)

  useEffect(() => {
    if (!isCopied) return
    const timer = setTimeout(() => {
      setCopied(false)
    }, COPIED_FOR)
    return () => {
      clearTimeout(timer)
    }
  }, [isCopied])

  const active = isActive(item.state)
  const resumable = isResumable(item)
  const inFlight = isInFlight(item)
  const isMissing = item.state === 'completed' && item.exists === false
  const canOpen = item.state === 'completed' && !isMissing
  const canRetry = !inFlight && !canOpen && item.canRetry !== false && item.url !== ''
  const hasUrl = item.url !== ''
  const host = hostOf(item.origin, item.url)
  const knownTotal = item.totalBytes > 0
  const percent = knownTotal
    ? Math.min(100, Math.max(0, Math.round((item.receivedBytes / item.totalBytes) * 100)))
    : null
  const timestamp = item.completedAt ?? item.startedAt

  const copyLink = (): void => {
    void run({ type: 'copy-download-link', id: item.id }).then(
      () => {
        setCopied(true)
      },
      () => undefined,
    )
  }

  return (
    <li className={isMissing ? 'download missing' : 'download'} data-state={item.state}>
      <span className="download-mark" aria-hidden="true">
        {item.state === 'progressing' ? DOWNLOAD : FILE}
      </span>
      <div className="download-body">
        <div className="download-title">
          <strong className="label download-name" title={item.filename}>
            {item.filename}
          </strong>
          {item.agent !== null && (
            <span className="chip download-agent">{words.byAgent(item.agent)}</span>
          )}
        </div>
        {active && (
          <div
            className={percent === null ? 'download-bar indeterminate' : 'download-bar'}
            role="progressbar"
            aria-label={item.filename}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent ?? undefined}
          >
            <span
              className="download-bar-fill"
              style={percent === null ? undefined : { width: `${percent}%` }}
            />
          </div>
        )}
        <div className="download-meta">
          {resumable && <span className="download-status paused">{words.paused}</span>}
          {active &&
            (knownTotal ? (
              <span>{`${formatBytes(item.receivedBytes)} / ${formatBytes(item.totalBytes)}`}</span>
            ) : (
              <>
                {item.receivedBytes > 0 && <span>{formatBytes(item.receivedBytes)}</span>}
                <span>{words.unknownSize}</span>
              </>
            ))}
          {item.state === 'completed' && (
            <>
              <span>{formatBytes(item.totalBytes > 0 ? item.totalBytes : item.receivedBytes)}</span>
              {isMissing && <span className="download-status warning">{words.missing}</span>}
            </>
          )}
          {item.state === 'cancelled' && <span className="download-status">{words.cancelled}</span>}
          {item.state === 'interrupted' && (
            <span className="download-status warning">{words.interrupted}</span>
          )}
          {host !== '' && (
            <span className="label download-host" title={item.url || item.origin}>
              {host}
            </span>
          )}
          {!inFlight && timestamp > 0 && <time>{TIME.format(timestamp)}</time>}
        </div>
      </div>
      <div className="download-actions">
        {item.state === 'progressing' && (
          <>
            <button
              className="icon small"
              aria-label={words.pause}
              title={words.pause}
              onClick={() => void run({ type: 'pause-download', id: item.id })}
            >
              {PAUSE}
            </button>
            <button
              className="icon small"
              aria-label={words.cancel}
              title={words.cancel}
              onClick={() => void run({ type: 'cancel-download', id: item.id })}
            >
              {CLOSE}
            </button>
          </>
        )}
        {resumable && (
          <>
            <button
              className="icon small"
              aria-label={words.resume}
              title={words.resume}
              onClick={() => void run({ type: 'resume-download', id: item.id })}
            >
              {PLAY}
            </button>
            <button
              className="icon small"
              aria-label={words.cancel}
              title={words.cancel}
              onClick={() => void run({ type: 'cancel-download', id: item.id })}
            >
              {CLOSE}
            </button>
          </>
        )}
        {canOpen && (
          <>
            <button
              className="secondary compact"
              onClick={() => void run({ type: 'open-download', id: item.id })}
            >
              {words.open}
            </button>
            <button
              className="icon small"
              aria-label={words.showInFolder}
              title={words.showInFolder}
              onClick={() => void run({ type: 'show-download', id: item.id })}
            >
              {FOLDER}
            </button>
          </>
        )}
        {canRetry && (
          <button
            className="secondary compact"
            onClick={() => void run({ type: 'retry-download', id: item.id })}
          >
            {words.retry}
          </button>
        )}
        {!inFlight && hasUrl && (
          <button
            className="icon small"
            aria-label={isCopied ? words.copied : words.copyLink}
            aria-pressed={isCopied || undefined}
            title={isCopied ? words.copied : words.copyLink}
            onClick={copyLink}
          >
            {isCopied ? CHECK : COPY}
          </button>
        )}
        {!inFlight && (
          <button
            className="icon small"
            aria-label={words.remove}
            title={words.remove}
            onClick={() => void run({ type: 'remove-download', id: item.id })}
          >
            {CLOSE}
          </button>
        )}
      </div>
    </li>
  )
}

interface Props {
  version: number
  summary: DownloadsSummary
}

/** Files saved by the person and their agents. `version` changes when the list updates. */
export function DownloadsSection({ version, summary }: Props) {
  const { downloads: words, history } = useText()
  const downloads = useDownloads(version)
  const [query, setQuery] = useState('')
  const hasFinished =
    downloads !== null
      ? downloads.some((item) => !isInFlight(item))
      : summary.count > summary.active
  const needle = query.trim().toLowerCase()
  const filtered =
    downloads === null
      ? null
      : needle === ''
        ? downloads
        : downloads.filter((item) =>
            [item.filename, item.origin, item.url, item.agent ?? ''].some((field) =>
              field.toLowerCase().includes(needle),
            ),
          )
  const isEmpty = downloads !== null && downloads.length === 0
  const isNotFound =
    downloads !== null && downloads.length > 0 && filtered !== null && filtered.length === 0

  return (
    <>
      <header className="downloads-header">
        <div className="downloads-heading">
          <h1>{words.title}</h1>
          {summary.active > 0 && (
            <span className="chip downloads-active-pill" role="status">
              {words.activeCount(summary.active)}
            </span>
          )}
        </div>
        <p>{words.subtitle}</p>
        <button
          className="secondary"
          disabled={!hasFinished}
          onClick={() => void window.browser.run({ type: 'clear-downloads' })}
        >
          {words.clearFinished}
        </button>
      </header>
      <div className="downloads-filter">
        <input
          type="search"
          aria-label={words.search}
          placeholder={words.search}
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
          }}
        />
      </div>
      {isEmpty && (
        <div className="card empty">
          {DOWNLOAD}
          <h2>{words.empty}</h2>
          <p>{words.emptyHint}</p>
        </div>
      )}
      {isNotFound && (
        <div className="card empty">
          {DOWNLOAD}
          <h2>{history.notFound}</h2>
        </div>
      )}
      {filtered !== null && filtered.length > 0 && (
        <ul className="card downloads-list">
          {filtered.map((item) => (
            <DownloadRow key={item.id} item={item} />
          ))}
        </ul>
      )}
    </>
  )
}
