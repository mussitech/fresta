import { useEffect, useState } from 'react'
import { plainAddress, type Visit, type VisitedBy } from '../shared/visits.ts'
import { CLOSE, CLOCK } from './icons.tsx'
import { Monogram } from './Monogram.tsx'

const BY: Record<VisitedBy, string> = { all: 'Everyone', person: 'You', agents: 'Agents' }
const DAY = new Intl.DateTimeFormat('en', { weekday: 'long', month: 'long', day: 'numeric' })
const TIME = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' })

function dayOf(at: number): string {
  const day = new Date(at).toDateString()
  const yesterday = new Date()
  yesterday.setDate(yesterday.getDate() - 1)
  if (day === new Date().toDateString()) return 'Today'
  return day === yesterday.toDateString() ? 'Yesterday' : DAY.format(at)
}

function Row({ visit }: { visit: Visit }) {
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
          <span className="label">{address}</span>
        </span>
        {agent !== null && <span className="chip">{agent}</span>}
      </button>
      <button
        className="icon small"
        aria-label={`Remove ${title || address}`}
        title="Remove from history"
        onClick={() => void run({ type: 'remove-visit', id })}
      >
        {CLOSE}
      </button>
    </li>
  )
}

/** Every page that was opened. `version` changes when there is something new. */
export function HistorySection({ version }: { version: number }) {
  const [text, setText] = useState('')
  const [by, setBy] = useState<VisitedBy>('all')
  const [visits, setVisits] = useState<Visit[] | null>(null)
  const [isSure, setSure] = useState(false)
  useEffect(() => {
    let isCurrent = true
    void window.browser.history(text, by).then((found) => {
      if (isCurrent) setVisits(found)
    })
    return () => {
      isCurrent = false
    }
  }, [text, by, version])
  const days = Map.groupBy(visits ?? [], ({ at }) => dayOf(at))
  return (
    <>
      <header>
        <h1>History</h1>
        <p>Pages opened by you and your agents. Kept for 90 days, only on this computer.</p>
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
          {isSure ? 'Clear everything?' : 'Clear history'}
        </button>
      </header>
      <div className="history-filter">
        <input
          type="search"
          aria-label="Search history"
          placeholder="Search history"
          spellCheck={false}
          value={text}
          onChange={(event) => {
            setText(event.target.value)
          }}
        />
        <div className="segments" role="radiogroup" aria-label="Opened by">
          {(['all', 'person', 'agents'] as const).map((who) => (
            <label key={who}>
              <input
                type="radio"
                name="by"
                checked={who === by}
                onChange={() => {
                  setBy(who)
                }}
              />
              {BY[who]}
            </label>
          ))}
        </div>
      </div>
      {visits?.length === 0 && (
        <div className="card empty">
          {CLOCK}
          <h2>{text ? 'Nothing found' : 'Nothing here yet'}</h2>
          <p>{text ? 'Try part of the title or of the address.' : 'Pages show up as they open.'}</p>
        </div>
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
