import { useEffect, useRef } from 'react'
import type { DownloadItemInfo, DownloadsSummary } from '../shared/downloads.ts'
import type { BrowserState } from '../shared/types.ts'
import { DownloadItemRow } from './DownloadItemRow.tsx'
import { CLOSE, DOWNLOAD } from './icons.tsx'
import { OverlayCard } from './OverlayCard.tsx'
import { useDownloads, useUnseenDownloads } from './useDownloads.ts'
import { useOverlayFit } from './useOverlayFit.ts'
import { useText } from './text.ts'

const MAX_POPOVER_ITEMS = 8

function PopoverCard({
  downloads,
  summary,
}: {
  downloads: DownloadItemInfo[]
  summary: DownloadsSummary
}) {
  const { common, downloads: words } = useText()
  const { run } = window.browser
  const cardRef = useRef<HTMLElement>(null)
  const { isUnseen, markRowSeen } = useUnseenDownloads(downloads)

  useOverlayFit('downloads-popover-size', cardRef)

  const recent = downloads.slice(0, MAX_POPOVER_ITEMS)
  const isEmpty = downloads.length === 0

  const showAll = (): void => {
    void run({ type: 'open-settings', section: 'library/downloads' })
  }

  return (
    <OverlayCard
      shellClassName="downloads-popover-wrap"
      surfaceRef={cardRef}
      surfaceClassName="downloads-popover"
      role="dialog"
      aria-labelledby="downloads-popover-title"
    >
      <header className="downloads-popover-head">
        <div className="downloads-popover-title">
          <h1 id="downloads-popover-title">{words.title}</h1>
          {summary.active > 0 && (
            <span
              className="chip downloads-active-pill"
              role="status"
              title={words.activeCount(summary.active)}
            >
              {words.activeCount(summary.active)}
            </span>
          )}
        </div>
        <button
          type="button"
          className="icon small"
          aria-label={common.close}
          title={common.close}
          onClick={() => void run({ type: 'close-downloads-popover' })}
        >
          {CLOSE}
        </button>
      </header>
      {isEmpty && (
        <div className="downloads-popover-empty">
          {DOWNLOAD}
          <p>{words.empty}</p>
          <small>{words.emptyHint}</small>
        </div>
      )}
      {recent.length > 0 && (
        <ul className="downloads-popover-list">
          {recent.map((item) => (
            <DownloadItemRow
              key={item.id}
              item={item}
              compact
              isUnseen={isUnseen(item)}
              onSeen={markRowSeen}
            />
          ))}
        </ul>
      )}
      <footer className="downloads-popover-foot">
        <button type="button" className="downloads-popover-all" onClick={showAll}>
          {words.showAll}
        </button>
      </footer>
    </OverlayCard>
  )
}

/** Quick-access downloads list anchored below the dock Downloads button. */
export function DownloadsPopover({ state }: { state: BrowserState }) {
  const isOpen = state.downloadsOpen
  const downloads = useDownloads(state.downloadsVersion, isOpen)

  useEffect(() => {
    if (!isOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.altKey || event.ctrlKey || event.metaKey) return
      event.preventDefault()
      void window.browser.run({ type: 'close-downloads-popover' })
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [isOpen])

  if (!isOpen || downloads === null) return null
  return <PopoverCard downloads={downloads} summary={state.downloadsSummary} />
}
