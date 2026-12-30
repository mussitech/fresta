import type { CSSProperties } from 'react'
import type { AgentState } from '../shared/agents.ts'
import type { Texts } from '../shared/i18n/en.ts'

export const colorOf = (agent: AgentState): CSSProperties =>
  ({ '--agent': agent.color }) as CSSProperties

/** The name that the person gave to its session says more than the name of the program. */
export const titleOf = ({ session, name }: AgentState): string => session ?? name

/** What goes under the title. */
export const placeOf = ({ session, name, project }: AgentState): string =>
  session === null ? project : `${name} · ${project}`

export function statusOf(agent: AgentState, tabs: number, { status }: Texts): string {
  if (agent.needs !== null) return status.needsYou
  if (agent.paused) return status.paused
  if (!agent.connected) return status.finished
  return agent.doing ?? (tabs > 0 ? status.waiting : status.connected)
}
