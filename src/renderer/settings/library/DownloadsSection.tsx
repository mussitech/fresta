import { useState } from 'react'
import { isDownloadInFlight, type DownloadsSummary } from '../../../shared/downloads.ts'
import type { Settings } from '../../../shared/settings.ts'
import { DownloadItemRow } from '../../DownloadItemRow.tsx'
import { DOWNLOAD } from '../../icons.tsx'
import { SearchField } from '../../SearchField.tsx'
import { Segments } from '../../Segments.tsx'
import { useText } from '../../text.ts'
import { useDownloads, useUnseenDownloads } from '../../useDownloads.ts'

interface Props {
  settings: Settings
  version: number
  summary: DownloadsSummary
  active?: boolean
}

/** Files saved by the person and their agents. `version` changes when the list updates. */
export function DownloadsSection({ settings, version, summary, active = true }: Props) {
  const { downloads: words, browsing, history } = useText()
  const downloads = useDownloads(version, active)
  const { isUnseen, markRowSeen } = useUnseenDownloads(downloads, active)
  const [query, setQuery] = useState('')
  const hasFinished =
    downloads !== null
      ? downloads.some((item) => !isDownloadInFlight(item))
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
            <span
              className="chip downloads-active-pill"
              role="status"
              title={words.activeCount(summary.active)}
            >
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
      <section className="card">
        <div className="setting">
          <span>
            {browsing.askWhereToSave}
            <small>{browsing.askWhereToSaveHint}</small>
          </span>
          <Segments<'off' | 'on'>
            label={browsing.askWhereToSave}
            name="ask-where-to-save"
            options={[
              { value: 'off', text: browsing.askWhereToSaveOff },
              { value: 'on', text: browsing.askWhereToSaveOn },
            ]}
            value={settings.askWhereToSave ? 'on' : 'off'}
            onPick={(value) => {
              void window.browser.run({ type: 'set-ask-where-to-save', ask: value === 'on' })
            }}
          />
        </div>
      </section>
      <div className="downloads-filter">
        <SearchField
          value={query}
          label={words.search}
          placeholder={words.search}
          onChange={setQuery}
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
            <DownloadItemRow
              key={item.id}
              item={item}
              isUnseen={isUnseen(item)}
              onSeen={markRowSeen}
            />
          ))}
        </ul>
      )}
    </>
  )
}
