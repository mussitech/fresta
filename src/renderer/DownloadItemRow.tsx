import { useEffect, useState } from 'react'
import {
  downloadHostOf,
  downloadPercent,
  formatBytes,
  isDownloadActive,
  isDownloadInFlight,
  isDownloadResumable,
  type DownloadItemInfo,
} from '../shared/downloads.ts'
import { CHECK, CLOSE, COPY, DOWNLOAD, FILE, FOLDER, PAUSE, PLAY } from './icons.tsx'
import { useText } from './text.ts'
import { TIME } from './time.ts'

const COPIED_FOR = 2000

interface Props {
  item: DownloadItemInfo
  /** Compact layout for the toolbar popover (hides Settings-only copy, remove and timestamp). */
  compact?: boolean
}

/** Single download row shared between the quick-access popover and Settings > Downloads. */
export function DownloadItemRow({ item, compact = false }: Props) {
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

  const active = isDownloadActive(item.state)
  const resumable = isDownloadResumable(item)
  const inFlight = isDownloadInFlight(item)
  const isMissing = item.state === 'completed' && item.exists === false
  const canOpen = item.state === 'completed' && !isMissing
  const canRetry = !inFlight && !canOpen && item.canRetry !== false && item.url !== ''
  const hasUrl = item.url !== ''
  const host = downloadHostOf(item.origin, item.url)
  const knownTotal = item.totalBytes > 0
  const percent = downloadPercent(item)
  const timestamp = item.completedAt ?? item.startedAt
  const agentLabel = item.agent !== null ? words.byAgent(item.agent) : null

  const copyLink = (): void => {
    void run({ type: 'copy-download-link', id: item.id }).then(
      () => {
        setCopied(true)
      },
      () => undefined,
    )
  }

  return (
    <li
      className={['download', compact ? 'downloads-popover-row' : '', isMissing ? 'missing' : '']
        .filter(Boolean)
        .join(' ')}
      data-state={item.state}
    >
      <span className="download-mark" aria-hidden="true">
        {item.state === 'progressing' ? DOWNLOAD : FILE}
      </span>
      <div className="download-body">
        <div className="download-title">
          <strong className="label download-name" title={item.filename}>
            {item.filename}
          </strong>
          {agentLabel !== null && (
            <span className="chip download-agent" title={agentLabel}>
              {agentLabel}
            </span>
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
              {isMissing ? (
                <span className="download-status warning" title={words.missing}>
                  {words.missing}
                </span>
              ) : (
                compact && <span>{words.completed}</span>
              )}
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
          {!compact && !inFlight && timestamp > 0 && <time>{TIME.format(timestamp)}</time>}
        </div>
      </div>
      <div className="download-actions">
        {item.state === 'progressing' && (
          <>
            <button
              type="button"
              className="icon small"
              aria-label={words.pause}
              title={words.pause}
              onClick={() => void run({ type: 'pause-download', id: item.id })}
            >
              {PAUSE}
            </button>
            <button
              type="button"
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
              type="button"
              className="icon small"
              aria-label={words.resume}
              title={words.resume}
              onClick={() => void run({ type: 'resume-download', id: item.id })}
            >
              {PLAY}
            </button>
            <button
              type="button"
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
              type="button"
              className="secondary compact"
              onClick={() => void run({ type: 'open-download', id: item.id })}
            >
              {words.open}
            </button>
            <button
              type="button"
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
            type="button"
            className="secondary compact"
            onClick={() => void run({ type: 'retry-download', id: item.id })}
          >
            {words.retry}
          </button>
        )}
        {!compact && !inFlight && hasUrl && (
          <button
            type="button"
            className="icon small"
            aria-label={isCopied ? words.copied : words.copyLink}
            aria-pressed={isCopied || undefined}
            title={isCopied ? words.copied : words.copyLink}
            onClick={copyLink}
          >
            {isCopied ? CHECK : COPY}
          </button>
        )}
        {!compact && !inFlight && (
          <button
            type="button"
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
