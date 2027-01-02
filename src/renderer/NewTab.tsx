import { type CSSProperties, useEffect, useRef } from 'react'
import type { AgentState } from '../shared/agents.ts'
import type { TabState } from '../shared/types.ts'
import { colorOf, placeOf, titleOf } from './agent-status.ts'
import { ConnectAll } from './ConnectAgents.tsx'
import { Glyphs } from './Glyphs.tsx'
import { SEARCH } from './icons.tsx'
import { MadeBy } from './MadeBy.tsx'
import { AddressInput } from './AddressInput.tsx'
import { BookmarkIcon } from './BookmarkIcon.tsx'
import { useBookmarks } from './useBookmarks.ts'
import { plainAddress } from '../shared/visits.ts'
import { useText } from './text.ts'

const SHORTCUTS = 3
const BOOKMARKS = 6

interface Props {
  agents: AgentState[]
  tabs: TabState[]
  panelOpen: boolean
  bookmarksVersion: number
}

/** Turns keep adding up, always by the shorter way, so nothing spins back at 180 degrees. */
const turnTo = (from: number, angle: number): number =>
  from + ((((angle - from + 180) % 360) + 360) % 360) - 180

const angleOf = (index: number, count: number): number => (index * 360) / count

/** The brand's orbit, alive: agents travel on it and the cursor points at the latest to act. */
function Orbit({ agents }: { agents: AgentState[] }) {
  const orbit = useRef<HTMLDivElement>(null)
  const mark = useRef<SVGSVGElement>(null)
  const turn = useRef(0)
  const lastActs = agents.map((agent) => agent.entries.at(-1)?.at ?? 0)
  const target = angleOf(Math.max(0, lastActs.indexOf(Math.max(...lastActs))), agents.length || 1)
  const alone = agents.length === 0

  useEffect(() => {
    const point = (angle: number): void => {
      turn.current = turnTo(turn.current, angle)
      orbit.current?.style.setProperty('--turn', `${turn.current.toFixed(1)}deg`)
    }
    if (!alone) {
      point(target)
      return
    }
    const follow = ({ clientX, clientY }: PointerEvent): void => {
      const box = mark.current?.getBoundingClientRect()
      if (!box) return
      const x = clientX - box.x - box.width / 2
      const y = clientY - box.y - box.height / 2
      // Too close to the centre, the smallest movement would swing it around.
      if (Math.hypot(x, y) >= 12) point((Math.atan2(y, x) * 180) / Math.PI + 90)
    }
    window.addEventListener('pointermove', follow)
    return () => {
      window.removeEventListener('pointermove', follow)
    }
  }, [alone, target])

  return (
    <div className={alone ? 'orbit' : 'orbit moving'} ref={orbit}>
      <div className="path outer" />
      <div className="path" />
      <div className="path inner" />
      <div className="horizon" />
      <svg
        className="mark"
        ref={mark}
        viewBox="0 0 32 32"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path className="ring" d="M19.1 27.6A12 12 0 1 1 27.6 19.1" />
        <path className="pointer" d="M11.5 11.5L23.2 16L18.4 18.4L16 23.2Z" />
      </svg>
      {agents.map((agent, index) => (
        <div
          key={agent.id}
          className="satellite"
          style={
            {
              '--agent': agent.color,
              '--angle': `${angleOf(index, agents.length)}deg`,
            } as CSSProperties
          }
        >
          <strong className="label" title={titleOf(agent)}>
            {titleOf(agent)}
          </strong>
          <span className="label">{placeOf(agent)}</span>
        </div>
      ))}
    </div>
  )
}

export function NewTab({ agents, tabs, panelOpen, bookmarksVersion }: Props) {
  const { common, newTab: words } = useText()
  const { run } = window.browser
  const input = useRef<HTMLInputElement>(null)
  const connected = agents.filter((agent) => agent.connected).slice(0, 8)
  const bookmarks = useBookmarks(bookmarksVersion) ?? []
  const working = agents
    .flatMap((agent) => {
      const tab = tabs.filter((candidate) => candidate.agentId === agent.id).at(-1)
      return tab ? [{ agent, tab }] : []
    })
    .slice(0, SHORTCUTS)

  return (
    <main className="new-tab">
      <Orbit agents={connected} />
      <AddressInput
        input={input}
        address=""
        label={words.label}
        placeholder={words.hint}
        icon={SEARCH}
      />
      <div className="below">
        {bookmarks.length > 0 && (
          <nav className="marks" aria-label={common.bookmarks}>
            {bookmarks.slice(0, BOOKMARKS).map((bookmark) => (
              <button
                key={bookmark.url}
                title={bookmark.url}
                onClick={() => void run({ type: 'navigate', input: bookmark.url })}
              >
                <BookmarkIcon bookmark={bookmark} />
                <span className="label">{bookmark.title || plainAddress(bookmark.url)}</span>
              </button>
            ))}
          </nav>
        )}
        <div className="shortcuts">
          {working.map(({ agent, tab }) => (
            <button
              key={agent.id}
              className="shortcut"
              title={words.watch(titleOf(agent))}
              style={colorOf(agent)}
              onClick={() => void run({ type: 'select-tab', id: tab.id })}
            >
              <span className={agent.doing === null ? 'face' : 'face live'}>
                <Glyphs text={titleOf(agent).charAt(0)} />
              </span>
              <span>
                <strong className="label">{titleOf(agent)}</strong>
                <span className="label">{tab.title}</span>
              </span>
            </button>
          ))}
          {working.length + connected.length === 0 && !panelOpen && <ConnectAll />}
        </div>
      </div>
      <footer>
        <p>
          {words.poweredBy} <MadeBy />
          <span className="also">{common.openSource}</span>
        </p>
        <p>{words.responsibility}</p>
      </footer>
    </main>
  )
}
