import { useEffect, useRef, useState } from 'react'
import type { AgentState } from '../shared/agents.ts'
import type { TabState } from '../shared/types.ts'
import { colorOf, goToAsked, statusOf, titleOf } from './agent-status.ts'
import { AgentIdentity, AgentRow } from './AgentRow.tsx'
import { ConnectAgents } from './ConnectAgents.tsx'
import { SLIDERS } from './icons.tsx'
import { TIME } from './time.ts'
import { useText } from './text.ts'

const PREVIEW_INTERVAL = 1000

function Preview({ tab }: { tab: TabState }) {
  const { common, panel: words } = useText()
  const [picture, setPicture] = useState('')
  useEffect(() => {
    let stopped = false
    let timer = 0
    const refresh = async (): Promise<void> => {
      const next = await window.browser.preview(tab.id).catch(() => '')
      if (stopped) return
      if (next) setPicture(next)
      timer = window.setTimeout(() => void refresh(), PREVIEW_INTERVAL)
    }
    void refresh()
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [tab.id])

  return (
    <button
      className="preview"
      title={words.openTab}
      onClick={() => void window.browser.run({ type: 'select-tab', id: tab.id })}
    >
      <span className="picture">
        {picture && <img src={picture} alt="" />}
        <span className="enlarge">{common.open}</span>
      </span>
      <span className="label">{tab.title}</span>
    </button>
  )
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function Feed({ agent }: { agent: AgentState }) {
  const list = useRef<HTMLOListElement>(null)
  const last = agent.entries.at(-1)?.id
  useEffect(() => {
    const element = list.current
    element?.scrollTo({
      top: element.scrollHeight,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    })
  }, [last])
  // What it needs is already at the top of the card.
  const entries = agent.entries.filter(({ id, text }) => id !== last || text !== agent.needs)
  const times = entries.map((entry) => TIME.format(entry.at))
  return (
    <ol className="feed" ref={list}>
      {entries.map((entry, index) => (
        <li key={entry.id} className={entry.kind}>
          {times[index] !== times[index - 1] && <time>{times[index]}</time>}
          <span>{entry.text}</span>
        </li>
      ))}
    </ol>
  )
}

interface CardProps {
  agent: AgentState
  tabs: TabState[]
  activeId: number | null
}

function AgentCard({ agent, tabs, activeId }: CardProps) {
  const texts = useText()
  const { common, panel: words } = texts
  const { run } = window.browser
  const latest = tabs.at(-1)
  const isPaused = agent.paused && agent.needs === null
  return (
    <section
      className={isPaused ? 'agent paused' : 'agent'}
      style={colorOf(agent)}
      aria-label={titleOf(agent)}
    >
      <header>
        <AgentIdentity agent={agent} />
        <div className="agent-actions">
          {tabs.length > 0 && (
            <button
              className="secondary compact"
              title={words.releaseHint}
              onClick={() => void run({ type: 'release-tabs', agentId: agent.id })}
            >
              {words.release}
            </button>
          )}
          {agent.connected && agent.needs === null && tabs.length > 0 && (
            <button
              className="secondary compact"
              onClick={() => void run({ type: 'pause-agent', id: agent.id, paused: !agent.paused })}
            >
              {agent.paused ? common.continue : common.pause}
            </button>
          )}
        </div>
      </header>
      <p className="presence">{statusOf(agent, tabs.length, texts)}</p>
      {agent.needs !== null && (
        <div className="needs" role="alert">
          <p>{agent.needs}</p>
          {agent.asked && (
            <button
              className="secondary compact"
              onClick={() => {
                goToAsked(agent.id)
              }}
            >
              {common.goToTab}
            </button>
          )}
          <button
            className="primary compact"
            onClick={() => void run({ type: 'resolve-agent', id: agent.id })}
          >
            {common.done}
          </button>
        </div>
      )}
      {/* With the page itself on screen, taking pictures of it would only slow it down. */}
      {latest && latest.id !== activeId && <Preview tab={latest} />}
      <Feed agent={agent} />
    </section>
  )
}

interface PanelProps {
  agents: AgentState[]
  tabs: TabState[]
  activeId: number | null
}

/** Who is in the browser, what each one is doing, and who needs the person. */
export function AgentPanel({ agents, tabs, activeId }: PanelProps) {
  const { common, panel: words } = useText()
  const { run } = window.browser
  const tabsOf = (agent: AgentState) => tabs.filter((tab) => tab.agentId === agent.id)
  const isBusy = (agent: AgentState): boolean =>
    agent.needs !== null ||
    tabsOf(agent).length > 0 ||
    agent.entries.some((entry) => entry.kind === 'message')
  const busy = agents
    .filter(isBusy)
    .sort((a, b) => Number(b.needs !== null) - Number(a.needs !== null))
  const ready = agents.filter((agent) => !isBusy(agent))
  const running = busy.filter((agent) => agent.connected && !agent.paused && agent.needs === null)
  return (
    <aside className="panel" aria-label={common.agents}>
      <div className="panel-surface">
        <header className="panel-header">
          <h2>{common.agents}</h2>
          {running.length > 1 && (
            <button
              className="secondary compact"
              onClick={() => {
                for (const { id } of running) void run({ type: 'pause-agent', id, paused: true })
              }}
            >
              {words.pauseAll}
            </button>
          )}
          <button
            type="button"
            className="icon"
            aria-label={words.manage}
            title={words.manage}
            onClick={() => void run({ type: 'open-settings', section: 'agents/accounts' })}
          >
            {SLIDERS}
          </button>
        </header>
        {busy.map((agent) => (
          <AgentCard key={agent.id} agent={agent} tabs={tabsOf(agent)} activeId={activeId} />
        ))}
        {ready.length > 0 && (
          <section aria-labelledby="ready-agents">
            <h3 className="group-label" id="ready-agents">
              {words.ready}
            </h3>
            <ul className="card">
              {ready.map((agent) => (
                <AgentRow key={agent.id} agent={agent} />
              ))}
            </ul>
            {busy.length === 0 && <p className="hint">{words.hint}</p>}
          </section>
        )}
        {agents.length === 0 && <ConnectAgents />}
      </div>
    </aside>
  )
}
