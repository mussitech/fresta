import type { CSSProperties } from 'react'
import type { AgentState } from '../shared/agents.ts'

export const colorOf = (agent: AgentState): CSSProperties =>
  ({ '--agent': agent.color }) as CSSProperties

/** What tells an agent apart from others of its kind. */
export const placeOf = (agent: AgentState): string => agent.session ?? agent.project

export function statusOf(agent: AgentState, tabs: number): string {
  if (agent.needs !== null) return 'Needs you'
  if (agent.paused) return 'Paused'
  if (!agent.connected) return 'Finished'
  return agent.doing ?? (tabs > 0 ? 'Waiting' : 'Connected')
}
