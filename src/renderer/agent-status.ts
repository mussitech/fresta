import type { CSSProperties } from 'react'
import type { AgentState } from '../shared/agents.ts'

export const colorOf = (agent: AgentState): CSSProperties =>
  ({ '--agent': agent.color }) as CSSProperties

export function statusOf(agent: AgentState, tabs: number): string {
  if (agent.needs !== null) return 'Needs you'
  if (agent.paused) return 'Paused'
  if (!agent.connected) return 'Finished'
  return agent.doing ?? (tabs > 0 ? 'Waiting' : 'Connected')
}
