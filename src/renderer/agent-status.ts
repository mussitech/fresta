import type { CSSProperties } from 'react'
import type { AgentState } from '../shared/agents.ts'
import type { Texts } from '../shared/i18n/en.ts'

export const colorOf = (agent: AgentState): CSSProperties =>
  ({ '--agent': agent.color }) as CSSProperties

/** What tells an agent apart from others of its kind. */
export const placeOf = (agent: AgentState): string => agent.session ?? agent.project

export function statusOf(agent: AgentState, tabs: number, { status }: Texts): string {
  if (agent.needs !== null) return status.needsYou
  if (agent.paused) return status.paused
  if (!agent.connected) return status.finished
  return agent.doing ?? (tabs > 0 ? status.waiting : status.connected)
}
