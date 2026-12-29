import { useEffect, useRef, useState } from 'react'
import type { AgentState } from '../shared/agents.ts'
import type { TabState } from '../shared/types.ts'
import { colorOf, statusOf } from './agent-status.ts'
import { ConnectAgents } from './ConnectAgents.tsx'

const PREVIEW_INTERVAL = 1000
const SHOWN_IN_PILL = 4

function Preview({ tab }: { tab: TabState }) {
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
      title="Open this tab"
      onClick={() => void window.browser.run({ type: 'select-tab', id: tab.id })}
    >
      <span className="picture">
        {picture && <img src={picture} alt="" />}
        <span className="enlarge">Open</span>
      </span>
      <span className="label">{tab.title}</span>
    </button>
  )
}

function Feed({ agent }: { agent: AgentState }) {
  const list = useRef<HTMLOListElement>(null)
  const last = agent.entries.at(-1)?.id
  useEffect(() => {
    const element = list.current
    element?.scrollTo({ top: element.scrollHeight, behavior: 'smooth' })
  }, [last])
  return (
    <ol className="feed" ref={list}>
      {agent.entries.map((entry) => (
        <li key={entry.id} className={entry.kind}>
          {entry.text}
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
  const { run } = window.browser
  const latest = tabs.at(-1)
  return (
    <section className="agent" style={colorOf(agent)} aria-label={agent.name}>
      <header>
        <span className="dot agent-dot" />
        <strong>{agent.name}</strong>
        <span className="project">{agent.project}</span>
        {tabs.length > 0 && (
          <button
            className="secondary compact"
            title="Its tabs become yours and the agent cannot use them any more"
            onClick={() => void run({ type: 'release-tabs', agentId: agent.id })}
          >
            Release
          </button>
        )}
        {agent.connected && agent.needs === null && tabs.length > 0 && (
          <button
            className="secondary compact"
            onClick={() => void run({ type: 'pause-agent', id: agent.id, paused: !agent.paused })}
          >
            {agent.paused ? 'Continue' : 'Pause'}
          </button>
        )}
      </header>
      <p className="status">{statusOf(agent, tabs.length)}</p>
      {/* With the page itself on screen, taking pictures of it would only slow it down. */}
      {latest && latest.id !== activeId && <Preview tab={latest} />}
      {agent.needs !== null && (
        <div className="needs" role="alert">
          <p>{agent.needs}</p>
          {latest && (
            <button
              className="secondary compact"
              onClick={() => void run({ type: 'select-tab', id: latest.id })}
            >
              Open tab
            </button>
          )}
          <button
            className="primary compact"
            onClick={() => void run({ type: 'resolve-agent', id: agent.id })}
          >
            Done
          </button>
        </div>
      )}
      <Feed agent={agent} />
    </section>
  )
}

interface PanelProps {
  agents: AgentState[]
  tabs: TabState[]
  activeId: number | null
}

export function AgentPanel({ agents, tabs, activeId }: PanelProps) {
  const tabsOf = (agent: AgentState) => tabs.filter((tab) => tab.agentId === agent.id)
  const isBusy = (agent: AgentState): boolean =>
    tabsOf(agent).length > 0 || agent.entries.some((entry) => entry.kind === 'message')
  const idle = agents.filter((agent) => !isBusy(agent))
  return (
    <aside className="panel" aria-label="Agents">
      {agents.filter(isBusy).map((agent) => (
        <AgentCard key={agent.id} agent={agent} tabs={tabsOf(agent)} activeId={activeId} />
      ))}
      {idle.map((agent) => (
        <p key={agent.id} className="idle" style={colorOf(agent)}>
          <span className="dot agent-dot" />
          {agent.name}
          <span className="project">{agent.project}</span>
        </p>
      ))}
      <details open={agents.length === 0}>
        <summary>Connect agents</summary>
        <ConnectAgents />
      </details>
    </aside>
  )
}

interface PillProps {
  agents: AgentState[]
  tabs: TabState[]
  open: boolean
}

/**
 * Always in the toolbar: who is using the browser. Sessions that are only connected
 * are in the panel, and the words are in the corner cards.
 */
export function AgentPill({ agents, tabs, open }: PillProps) {
  const connected = agents.filter(
    (agent) =>
      agent.connected &&
      (agent.doing !== null ||
        agent.needs !== null ||
        tabs.some((tab) => tab.agentId === agent.id)),
  )
  const needy = connected.find((agent) => agent.needs !== null)
  const shown = connected.slice(0, SHOWN_IN_PILL)
  const hidden = connected.length - shown.length
  const summary = connected
    .map((agent) => `${agent.name} (${agent.project}): ${statusOf(agent, 0)}`)
    .join('\n')
  return (
    <button
      className={needy ? 'pill needy' : 'pill'}
      aria-label="Agents"
      aria-expanded={open}
      title={summary || 'Connect an agent'}
      style={needy && colorOf(needy)}
      onClick={() => void window.browser.run({ type: 'toggle-panel' })}
    >
      {shown.map((agent) => (
        <span
          key={agent.id}
          className={agent.doing !== null && !agent.paused ? 'face live' : 'face'}
          style={colorOf(agent)}
        >
          {agent.name.charAt(0)}
        </span>
      ))}
      {hidden > 0 && <span>+{hidden}</span>}
      {needy ? <strong>{needy.name} needs you</strong> : connected.length === 0 && 'Agents'}
    </button>
  )
}
