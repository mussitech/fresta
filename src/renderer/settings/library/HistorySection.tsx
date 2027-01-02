import { useEffect, useState } from 'react'
import { plainAddress, type Visit, type VisitedBy } from '../../../shared/visits.ts'
import { CLOSE, CLOCK } from '../../icons.tsx'
import { Monogram } from '../../Monogram.tsx'
import { SearchField } from '../../SearchField.tsx'
import { Segments } from '../../Segments.tsx'
import type { Texts } from '../../../shared/i18n/en.ts'
import { TIME } from '../../time.ts'
import { useText } from '../../text.ts'
import { Empty } from '../Empty.tsx'
import { focusAfterRemoving } from '../focus.ts'

const WHO: readonly VisitedBy[] = ['all', 'person', 'agents']

function dayOf(at: number, { history, locale }: Texts): string {
  const day = new Date(at).toDateString()
  const yesterday = new Date()
  yesterday.setDate(yesterday.getDate() - 1)
  if (day === new Date().toDateString()) return history.today
  if (day === yesterday.toDateString()) return history.yesterday
  const format = new Intl.DateTimeFormat(locale, { weekday: 'long', month: 'long', day: 'numeric' })
  const text = format.format(at)
  // Not every language writes its days with a capital letter, but here one starts a title.
  return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1)
}

function Row({ visit }: { visit: Visit }) {
  const { common, history: words } = useText()
  const { run } = window.browser
  const { id, url, title, at, agent } = visit
  const address = plainAddress(url)
  return (
    <li className="visit">
      <button
        className="visit-page"
        title={url}
        onClick={() => void run({ type: 'navigate', input: url })}
      >
        <time>{TIME.format(at)}</time>
        <Monogram host={new URL(url).host} />
        <span>
          <strong className="label">{title || address}</strong>
          <span className="label visit-address">{address}</span>
        </span>
        {agent !== null && <span className="chip">{agent}</span>}
      </button>
      <button
        className="icon small"
        aria-label={common.removeNamed(title || address)}
        data-remove=""
        title={words.remove}
        onClick={(event) => {
          focusAfterRemoving(event.currentTarget, 'li.visit', '[data-remove]')
          void run({ type: 'remove-visit', id })
        }}
      >
        {CLOSE}
      </button>
    </li>
  )
}

/** Every page that was opened. `version` changes when there is something new. */
export function HistorySection({ version }: { version: number }) {
  const texts = useText()
  const { common, history: words } = texts
  const [text, setText] = useState('')
  const [by, setBy] = useState<VisitedBy>('all')
  const [visits, setVisits] = useState<Visit[] | null>(null)
  const [isSure, setSure] = useState(false)
  useEffect(() => {
    let isCurrent = true
    void window.browser
      .history(text, by)
      .then((found) => {
        if (isCurrent) setVisits(found)
      })
      .catch(() => undefined)
    return () => {
      isCurrent = false
    }
  }, [text, by, version])
  const days = Map.groupBy(visits ?? [], ({ at }) => dayOf(at, texts))
  return (
    <>
      <header>
        <h1>{common.history}</h1>
        <p>{words.intro}</p>
        <button
          className={isSure ? 'secondary danger' : 'secondary'}
          onBlur={() => {
            setSure(false)
          }}
          onClick={() => {
            if (isSure) void window.browser.run({ type: 'clear-history' })
            setSure(!isSure)
          }}
        >
          {isSure ? words.clearSure : words.clear}
        </button>
      </header>
      <div className="history-filter">
        <SearchField
          value={text}
          label={words.search}
          placeholder={words.search}
          onChange={setText}
        />
        <Segments
          label={words.openedBy}
          name="by"
          options={WHO.map((value) => ({ value, text: words.by[value] }))}
          value={by}
          onPick={setBy}
        />
      </div>
      {visits?.length === 0 && (
        <Empty
          icon={CLOCK}
          title={text ? words.notFound : words.empty}
          hint={text ? words.notFoundHint : words.emptyHint}
        />
      )}
      {[...days].map(([day, list]) => (
        <section key={day} className="account-group">
          <h2>{day}</h2>
          <ul className="card">
            {list.map((visit) => (
              <Row key={visit.id} visit={visit} />
            ))}
          </ul>
        </section>
      ))}
    </>
  )
}
