import type { AgentState } from '../shared/agents.ts'
import type { AgentAttentionMode } from '../shared/settings.ts'
import type { TabState } from '../shared/types.ts'
import { colorOf, placeOf, statusOf, titleOf } from './agent-status.ts'
import { Glyphs } from './Glyphs.tsx'
import { useText } from './text.ts'

const SHOWN = 4
/** Degrees between two agents on the orbit; the first is up and to the right. */
const APART = 72

/** The brand's orbit, with a point for each agent that is connected. */
export function OrbitMark({ agents, live }: { agents: AgentState[]; live: boolean }) {
  return (
    <svg className={live ? 'orbit-mark live' : 'orbit-mark'} viewBox="0 0 32 32" aria-hidden="true">
      <path className="orbit-ring" d="M19.1 27.6A12 12 0 1 1 27.6 19.1" />
      <path className="orbit-pointer" d="M11.5 11.5L23.2 16L18.4 18.4L16 23.2Z" />
      <g className="points">
        {agents.slice(0, SHOWN).map((agent, index) => (
          <circle
            key={agent.id}
            cx="28"
            cy="16"
            r="3.6"
            style={colorOf(agent)}
            transform={`rotate(${-45 - index * APART} 16 16)`}
          />
        ))}
      </g>
    </svg>
  )
}

interface Props {
  agents: AgentState[]
  tabs: TabState[]
  agentAttention: AgentAttentionMode
  open: boolean
}

const isWaitingAgent = (agent: AgentState): boolean =>
  agent.needs !== null || agent.question !== undefined

/**
 * Always in the toolbar. The orbit has everyone who is connected, and the faces are those
 * using the browser. What they are doing is in the corner cards.
 */
export function AgentPill({ agents, tabs, agentAttention, open }: Props) {
  const texts = useText()
  const connected = agents.filter((agent) => agent.connected)
  const present = connected.filter(
    (agent) =>
      agent.doing !== null || isWaitingAgent(agent) || tabs.some((tab) => tab.agentId === agent.id),
  )
  const isWorking = (agent: AgentState): boolean => agent.doing !== null && !agent.paused
  const isBusy = present.some(isWorking)
  const needy =
    present.find((agent) => agent.needs !== null) ?? present.find((agent) => isWaitingAgent(agent))
  const waiting = present.filter(isWaitingAgent).length
  const call =
    needy &&
    (waiting > 1 ? texts.status.agentsNeedYou(waiting) : texts.status.agentNeedsYou(titleOf(needy)))
  const isPaused = !needy && present.some((agent) => agent.paused && !isWaitingAgent(agent))
  const hidden = present.length - SHOWN
  const summary = connected
    .map((agent) => `${titleOf(agent)} (${placeOf(agent)}): ${statusOf(agent, 0, texts)}`)
    .join('\n')
  const tone = needy ? 'needy' : isPaused ? 'paused' : isBusy ? 'busy' : ''
  const alertPulse = needy !== undefined && agentAttention !== 'quiet'
  const className = ['pill', 'agents-button', tone, alertPulse ? 'alert-pulse' : '']
    .filter(Boolean)
    .join(' ')
  return (
    <button
      type="button"
      className={className}
      aria-label={call ?? texts.common.agents}
      aria-expanded={open}
      title={summary || texts.common.agents}
      style={needy && colorOf(needy)}
      onClick={() =>
        void window.browser.run(needy ? { type: 'focus-waiting-agent' } : { type: 'toggle-panel' })
      }
    >
      <OrbitMark agents={connected} live={isBusy} />
      {present.length > 0 && (
        <span className="faces">
          {present.slice(0, SHOWN).map((agent) => (
            <span
              key={agent.id}
              className={isWorking(agent) ? 'face live' : 'face'}
              style={colorOf(agent)}
            >
              <Glyphs text={titleOf(agent).charAt(0)} />
            </span>
          ))}
        </span>
      )}
      {hidden > 0 && <span className="agents-more">+{hidden}</span>}
      {call && <strong className="label">{call}</strong>}
      {/* In a narrow window, where the words do not fit. */}
      {waiting > 1 && (
        <span className="agents-waiting" aria-hidden="true">
          {waiting}
        </span>
      )}
    </button>
  )
}
