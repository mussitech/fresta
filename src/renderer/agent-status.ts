import type { CSSProperties } from 'react'
import type { AgentState } from '../shared/agents.ts'
import type { Texts } from '../shared/i18n/en.ts'

export { titleOf } from '../shared/agents.ts'

export const colorOf = (agent: AgentState): CSSProperties =>
  ({ '--agent': agent.color }) as CSSProperties

/** What goes under the title. */
export const placeOf = ({ session, name, project }: AgentState): string =>
  session === null ? project : `${name} · ${project}`

export function statusOf(agent: AgentState, tabs: number, { status }: Texts): string {
  if (agent.needs !== null || agent.question !== undefined) return status.needsYou
  if (agent.paused) return status.paused
  if (!agent.connected) return status.finished
  return agent.doing ?? (tabs > 0 ? status.waiting : status.connected)
}

/**
 * To the tab that asks, in whatever window it is; with none to go to, the panel opens. The floating
 * card and the side panel both go this way.
 */
export function goToAsked(agentId: string): void {
  void window.browser.run({ type: 'focus-waiting-agent', agentId, fromCard: true })
}
