import { useEffect, useLayoutEffect, useState } from 'react'
import type { AgentEntry, AgentState } from '../shared/agents.ts'
import type { BrowserState, TabState } from '../shared/types.ts'
import { colorOf, statusOf } from './agent-status.ts'

const MAX_CARDS = 3

/** Keeps the view exactly as tall as its cards, so it never covers more of the page. */
function fitView(): void {
  const height = document.getElementById('root')?.offsetHeight ?? 0
  void window.browser.run({ type: 'hud-size', height })
}

/** Stays long enough to be read, then leaves; the panel keeps it. */
function Message({ entry }: { entry: AgentEntry }) {
  const [read, setRead] = useState(false)
  useEffect(() => {
    const timer = setTimeout(
      () => {
        setRead(true)
      },
      5000 + entry.text.length * 60,
    )
    return () => {
      clearTimeout(timer)
    }
  }, [entry])
  useLayoutEffect(fitView, [read])
  return read ? null : <p className="hud-message">{entry.text}</p>
}

interface CardProps {
  agent: AgentState
  tab: TabState | undefined
  watching: boolean
}

function Card({ agent, tab, watching }: CardProps) {
  const { run } = window.browser
  const message = agent.entries.filter((entry) => entry.kind === 'message').at(-1)
  return (
    <section className="hud-card" style={colorOf(agent)} aria-label={agent.name}>
      <header>
        <button
          className="hud-who"
          title={tab ? 'Watch this agent' : 'Open the agents panel'}
          onClick={() =>
            void run(tab ? { type: 'select-tab', id: tab.id } : { type: 'toggle-panel' })
          }
        >
          <span className={agent.doing === null || !agent.connected ? 'beacon' : 'beacon live'} />
          <strong>{agent.name}</strong>
          <span key={statusOf(agent, 1)} className="label hud-status" role="status">
            {statusOf(agent, tab ? 1 : 0)}
          </span>
        </button>
        {agent.needs !== null ? (
          <button
            className="primary compact"
            onClick={() => void run({ type: 'resolve-agent', id: agent.id })}
          >
            Done
          </button>
        ) : (
          tab && (
            <button
              className="secondary compact"
              onClick={() => void run({ type: 'pause-agent', id: agent.id, paused: !agent.paused })}
            >
              {agent.paused ? 'Continue' : 'Pause'}
            </button>
          )
        )}
      </header>
      {tab && !watching && <p className="label hud-page">{tab.title}</p>}
      {agent.needs !== null ? (
        <p className="hud-message">{agent.needs}</p>
      ) : agent.paused ? (
        <p className="hud-message">
          The page is yours for now. Click Continue when {agent.name} can go on.
        </p>
      ) : (
        message && <Message key={message.id} entry={message} />
      )}
    </section>
  )
}

export function Hud() {
  const [state, setState] = useState<BrowserState | null>(null)
  useEffect(() => {
    const unsubscribe = window.browser.onState(setState)
    void window.browser.getState().then(setState)
    return unsubscribe
  }, [])
  useLayoutEffect(fitView, [state])

  const latest = (agent: AgentState): number => agent.entries.at(-1)?.at ?? 0
  const tabOf = (agent: AgentState): TabState | undefined =>
    state?.tabs.filter((tab) => tab.agentId === agent.id).at(-1)
  const busy = (state?.agents ?? [])
    .filter((agent) => agent.needs !== null || agent.doing !== null || agent.paused)
    .sort((a, b) => Number(a.needs !== null) - Number(b.needs !== null) || latest(a) - latest(b))
    .slice(-MAX_CARDS)
  const active = state?.tabs.find((tab) => tab.id === state.activeId)
  return busy.map((agent) => (
    <Card key={agent.id} agent={agent} tab={tabOf(agent)} watching={active?.agentId === agent.id} />
  ))
}
