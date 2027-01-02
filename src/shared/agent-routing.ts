// What the screens and the browser say to each other about the profile of each connected agent.
// A `profile` here is always the id of a profile, as in `BrowserState.profiles`. No agent tool
// reads or answers any of this.
import { isRecord } from './is-record.ts'
import { isValidProfileId } from './profiles.ts'
import {
  parseReplaced,
  type ProjectChange,
  type ProjectError,
  type ReplacedRule,
} from './project-rules.ts'

/** How an agent got its profile. `default`: no rule was ever saved. */
export type RouteDecision = 'rule' | 'session' | 'default'

/** Of an agent that has a profile; `AgentState.route`. */
export interface AgentRouteState {
  /** `folder` and `short` are only to be read, as in `ProfileWaiting`. */
  folder: string
  short: string
  profile: string
  decided: RouteDecision
  /** The rules say something else now than when it got its profile. It stays where it is. */
  ruleChanged: boolean
  /** The profile that its folder uses now, to offer "Move now"; null when there is none to offer. */
  offer: string | null
}

export interface WaitingAgent {
  /** Names the connection in a `session` answer; not an `AgentState.id`: it has no profile. */
  id: string
  name: string
  /** The name the person gave to its session, if any. */
  session: string | null
}

export type WaitingWhy =
  | 'no-rule'
  | 'two-rules'
  | 'too-wide'
  /** The program also says it works elsewhere: see `also`. */
  | 'folders-differ'
  /** The folder could not be checked, as with a disk that does not answer in time. */
  | 'unchecked'

/**
 * One card: a folder, or "no project folder", with every connection that waits on it. Its folders
 * and names are only to be read: cut when long, with what hides in them shown as its code.
 */
export interface ProfileWaiting {
  id: string
  /** Null: the program says no project folder, and "remember" sets the row for those. */
  folder: string | null
  short: string | null
  /** Ten at most, those that still ask first. */
  agents: WaitingAgent[]
  /** How many more agents wait than `agents` shows. */
  agentsHidden: number
  /** Other folders the programs say they work in; a few at most. */
  also: string[]
  /** How many more of those folders there are than `also` shows. */
  alsoHidden: number
  why: WaitingWhy
  /** False after "Not now": no card, and `choose` asks again. */
  asking: boolean
  /**
   * False when no rule can settle it: the folder cannot be resolved, or every program on the card
   * says it works elsewhere too. Only `session` answers it then. A `remember` lets in the agents
   * whose doubt the rule settles, and the others stay on the card.
   */
  canRemember: boolean
}

export type RoutingRequest =
  /** `replaces`: the rules that the person saw being replaced, as in `ProjectsApi.add`. */
  | {
      type: 'remember'
      id: string
      profile: string
      replaces: ReplacedRule[]
      startOver?: boolean
    }
  /** This session only, and only the connection that was picked. */
  | { type: 'session'; id: string; agent: string; profile: string }
  | { type: 'not-now'; id: string }
  | { type: 'choose'; id: string }
  /** "Move now" and "Wrong profile?"; `agent` is an `AgentState.id`. */
  | { type: 'move'; agent: string; profile: string; remember: boolean; replaces: ReplacedRule[] }

export type RoutingResult =
  /** `offer`: as in `ProjectChange`, for "use the same access as Default". */
  | { ok: true; offer: Extract<ProjectChange, { ok: true }>['offer'] }
  /**
   * `gone`: what was answered is not there any more. `folder-in-doubt`: the program also works
   * elsewhere, so no rule is saved. `restart-session`: that agent's program is from before it
   * could be moved, and moves once it is restarted.
   */
  | { ok: false; error: ProjectError | 'gone' | 'folder-in-doubt' | 'restart-session' }
  /** Nothing was written: show `replaces`, and send the answer again with them. */
  | Extract<ProjectChange, { error: 'replaces-differ' }>

const isId = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && value.length <= 100

/** Reads what a screen sent; null for anything else. */
export function parseRoutingRequest(value: unknown): RoutingRequest | null {
  if (!isRecord(value)) return null
  const { type, id, agent, profile, remember, startOver = false } = value
  const replaces = parseReplaced(value['replaces'])
  switch (type) {
    case 'remember':
      return isId(id) &&
        isValidProfileId(profile) &&
        replaces !== null &&
        typeof startOver === 'boolean'
        ? { type, id, profile, replaces, startOver }
        : null
    case 'session':
      return isId(id) && isId(agent) && isValidProfileId(profile)
        ? { type, id, agent, profile }
        : null
    case 'not-now':
    case 'choose':
      return isId(id) ? { type, id } : null
    case 'move':
      return isId(agent) &&
        isValidProfileId(profile) &&
        typeof remember === 'boolean' &&
        replaces !== null
        ? { type, agent, profile, remember, replaces }
        : null
    default:
      return null
  }
}
