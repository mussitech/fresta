import type { AgentRouteState } from './agent-routing.ts'
import { cleanName } from './profiles.ts'
import type { TabState } from './types.ts'

export interface AgentEntry {
  id: number
  kind: 'message' | 'action'
  text: string
  at: number
  /** Only for the panel's history: the card of the agent does not say it. */
  past?: boolean
  /** When the card could first say it, if that is later than `at`. */
  from?: number
}

export interface AgentState {
  id: string
  name: string
  /** The folder the agent works in, to tell two of the same kind apart. */
  project: string
  /** The name the person gave to the session, if any. */
  session: string | null
  color: string
  connected: boolean
  paused: boolean
  /** What the agent is doing right now; null while it is quiet. */
  doing: string | null
  /** What the agent is waiting for the person to do, if anything. */
  needs: string | null
  /** The sign-in or permission question it is blocked on, with its site, in the person's language. */
  question?: string
  /** The tab its request came from, maybe in another window; absent when that is not known. */
  asked?: TabState
  /** Its folder and profile, and how that was decided. */
  route?: AgentRouteState
  entries: AgentEntry[]
}

/** The name that the person gave to its session says more than the name of the program. */
export const titleOf = ({ session, name }: Pick<AgentState, 'session' | 'name'>): string =>
  session ?? name

const KNOWN: [RegExp, string][] = [
  [/claude/i, 'Claude'],
  [/codex/i, 'Codex'],
  [/antigravity|\bagy\b/i, 'Antigravity'],
  [/gemini/i, 'Gemini'],
  [/cursor/i, 'Cursor'],
]

/** A short name for the client that connected; a second one of the same kind gets a number. */
export function nameAgent(client: string, taken: readonly string[]): string {
  const known = KNOWN.find(([pattern]) => pattern.test(client))?.[1]
  const base = known ?? cleanName(client.replace(/[^\p{L}\p{N} ._-]/gu, ''), 32) ?? 'Agent'
  let name = base
  for (let count = 2; taken.includes(name); count++) name = `${base} ${count}`
  return name
}
