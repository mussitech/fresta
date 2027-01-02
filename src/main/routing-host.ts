// What routing asks of the app, and hands to the profile that an agent is of.
import type { ProjectChange, ReplacedRule } from '../shared/project-rules.ts'
import type { ToolResult } from '../shared/tools.ts'
import type { Agent, Agents } from './agents/agents.ts'
import type { StoredRules } from './profile-rules.ts'
import type { RouteAnswer, RouteQuery } from './route-query.ts'
import type { Turn } from './route-thread.ts'

export interface RoutedProfile {
  readonly id: string
  readonly disposed?: boolean
  readonly agents: Agents
}

/** What an agent asks for, done by the profile it is of. */
export interface AgentSocketHandlers<P> {
  readonly call: (profile: P, agent: Agent, tool: string, input: unknown) => Promise<ToolResult>
  readonly onArrive: (profile: P, agent: Agent) => void
  readonly onLeave: (profile: P, agent: Agent) => void
}

/** As `ProjectRules.remember` answers. */
export type Remembered =
  Pick<Extract<ProjectChange, { ok: true }>, 'ok' | 'offer'> | Extract<ProjectChange, { ok: false }>

/** What routing asks of the app. */
export interface RoutingHost<P> {
  readonly rules: () => StoredRules
  /** Goes up with each change of the rules. */
  readonly rulesVersion: () => number
  readonly profileOf: (key: string) => string | null
  readonly downloadFolders: () => readonly string[]
  readonly route: (query: RouteQuery, turn: Turn) => Promise<RouteAnswer>
  /** Null when it cannot be opened. `window`: show it in the background if it has none. */
  readonly open: (id: string, options: { window: boolean }) => P | null
  /** Saves the answer in the project rules; null: the row of agents without a project folder. */
  readonly remember: (
    folder: string | null,
    profile: string,
    replaces: ReplacedRule[],
    leadsHere: readonly string[],
    startOver: boolean,
  ) => Remembered
  /** A call now waits for the person: the card must be where they can see it. */
  readonly needsPerson: () => void
  /** False where no one can answer. */
  readonly canAsk: boolean
  readonly onChange: () => void
  readonly answerWithin?: number
  readonly now?: () => number
}
