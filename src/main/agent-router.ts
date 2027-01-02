// Which profile each connected agent works in. At `hello` it has none; its first tool call decides,
// by the project rules, and any doubt asks the person. It never falls into Default by itself once a
// rule exists. Owns the waiting cards, the moves and what the screens are told.
import type {
  AgentRouteState,
  ProfileWaiting,
  RouteDecision,
  RoutingRequest,
  RoutingResult,
  WaitingWhy,
} from '../shared/agent-routing.ts'
import { nameAgent } from '../shared/agents.ts'
import type { ProjectChange, ReplacedRule } from '../shared/project-rules.ts'
import { DEFAULT_PROFILE_ID } from '../shared/profiles.ts'
import {
  PROFILE_CHOICE_DECLINED,
  PROFILE_MOVED,
  PROFILE_NOT_CHOSEN,
  profileClosed,
  refusal,
  type ToolResult,
} from '../shared/tools.ts'
import type { Agent, Agents } from './agents/agents.ts'
import type { AgentHello, AgentLink, AgentSession } from './agents/server.ts'
import type { StoredRules } from './profile-rules.ts'
import type { RouteAnswer, RouteQuery } from './route-query.ts'
import { shortFolder } from './short-folder.ts'

/** How long a call waits for the person before it is answered with an error. */
const ANSWER_WITHIN = 45_000
/** How long the connection of a moved agent has to come back. */
const MOVE_WITHIN = 30_000
const MOST_WAITING = 20
/** These run one process for every project, so the folder they start in says nothing. */
const SHARED_PROCESS = /cursor|^claude-ai$|claude[ -]desktop/i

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

/** What routing asks of the app. */
export interface RoutingHost<P> {
  readonly rules: () => StoredRules
  /** Goes up with each change of the rules. */
  readonly rulesVersion: () => number
  readonly profileOf: (key: string) => string | null
  readonly downloadFolders: () => readonly string[]
  readonly route: (query: RouteQuery) => Promise<RouteAnswer>
  /** Null when it cannot be opened. `window`: show it in the background if it has none. */
  readonly open: (id: string, options: { window: boolean }) => P | null
  /** Saves the answer in the project rules; null: the row of agents without a project folder. */
  readonly remember: (
    folder: string | null,
    profile: string,
    replaces: ReplacedRule[],
    startOver: boolean,
  ) => ProjectChange
  /** False where no one can answer. */
  readonly canAsk: boolean
  readonly onChange: () => void
  readonly answerWithin?: number
  readonly now?: () => number
}

interface Connection {
  readonly id: string
  readonly hello: AgentHello
  readonly link: AgentLink
  session: string | null
  agent: Agent | null
  profile: string | null
  /** Shown in Default since `hello`, with no rule saved and no call made yet. */
  provisional: boolean
  decided: RouteDecision
  ruled: string
  now: RouteAnswer | null
  /** The key of the card it waits on. */
  waiting: string | null
  declined: boolean
  /** The move it came back from. */
  moved: Move | null
  deciding: Promise<void> | null
  readonly wake: Set<() => void>
  closed: boolean
}

interface Move {
  readonly profile: string
  readonly how: RouteDecision
  readonly until: number
}

interface Card {
  readonly id: string
  readonly folder: string | null
  resolved: boolean
  why: WaitingWhy
  also: readonly string[]
}

const done: RoutingResult = { ok: true, offer: null }
const gone: RoutingResult = { ok: false, error: 'gone' }
const unavailable: RoutingResult = { ok: false, error: 'profile-unavailable' }

/** What the screens get of a rule that was not saved. */
const notSaved = (change: Extract<ProjectChange, { ok: false }>): RoutingResult =>
  change.error === 'replaces-differ' ? change : { ok: false, error: change.error }

const isRouted = (one: Connection): boolean => one.agent !== null && !one.provisional

export class AgentRouter<P extends RoutedProfile> {
  readonly #host: RoutingHost<P>
  readonly #handlers: AgentSocketHandlers<P>
  readonly #connections = new Set<Connection>()
  /** By folder; '' is "no project folder". */
  readonly #cards = new Map<string, Card>()
  /** By the token of a connector: what a move left for its next connection. */
  readonly #moves = new Map<string, Move>()
  #nextId = 1

  constructor(host: RoutingHost<P>, handlers: AgentSocketHandlers<P>) {
    this.#host = host
    this.#handlers = handlers
  }

  /** A `hello`; null when no one takes it, and it is then closed. */
  connect(hello: AgentHello, link: AgentLink): AgentSession | null {
    const one: Connection = {
      id: `connection-${this.#nextId++}`,
      hello,
      link,
      session: null,
      agent: null,
      profile: null,
      provisional: false,
      decided: 'default',
      ruled: 'off',
      now: null,
      waiting: null,
      declined: false,
      moved: this.#takeMove(hello.token),
      deciding: null,
      wake: new Set(),
      closed: false,
    }
    // With no rule, it shows at once, as before there were rules.
    if (!one.moved && this.#host.rules().state === 'off') {
      if (!this.#enter(one, DEFAULT_PROFILE_ID, 'default', 'off', false)) return null
      one.provisional = true
    }
    this.#connections.add(one)
    return {
      name: (name) => {
        one.session = name
        one.agent?.setSession(name)
        if (one.waiting !== null) this.#host.onChange()
      },
      call: (tool, input) => this.#call(one, tool, input),
      close: (leaving) => {
        this.#close(one, leaving)
      },
    }
  }

  get waiting(): ProfileWaiting[] {
    return [...this.#cards].map(([key, card]) => {
      const here = this.#waitingOn(key)
      return {
        id: card.id,
        folder: card.folder,
        short: card.folder === null ? null : shortFolder(card.folder),
        agents: here.map((one) => ({
          id: one.id,
          name: nameAgent(one.hello.client, []),
          session: one.session,
        })),
        also: [...card.also],
        why: card.why,
        asking: here.some((one) => !one.declined),
        canRemember: card.resolved,
      }
    })
  }

  routeOf(agentId: string): AgentRouteState | undefined {
    const one = this.#byAgent(agentId)
    if (!one?.profile) return undefined
    const folder = one.now?.folder ?? one.hello.folder
    const route = one.now?.route
    const changed = one.now !== null && one.now.ruled !== one.ruled
    return {
      folder,
      short: shortFolder(folder),
      profile: one.profile,
      decided: one.decided,
      ruleChanged: changed,
      offer:
        changed && route?.kind === 'profile' && route.profile !== one.profile
          ? route.profile
          : null,
    }
  }

  async handle(request: RoutingRequest): Promise<RoutingResult> {
    if (request.type === 'move') {
      return this.#move(request)
    }
    const found = [...this.#cards].find(([, card]) => card.id === request.id)
    if (!found) return gone
    const [key, card] = found
    const here = this.#waitingOn(key)
    switch (request.type) {
      case 'not-now':
      case 'choose':
        for (const one of here) {
          one.declined = request.type === 'not-now'
          if (one.declined) this.#wake(one)
        }
        this.#host.onChange()
        return done
      case 'session': {
        const one = here.find((each) => each.id === request.agent)
        if (!one) return gone
        return this.#enter(one, request.profile, 'session', one.ruled) ? done : unavailable
      }
      case 'remember': {
        if (!card.resolved) return { ok: false, error: 'folder-unreadable' }
        if (!this.#host.open(request.profile, { window: false })) return unavailable
        const { profile, replaces, startOver = false } = request
        const saved = this.#host.remember(card.folder, profile, replaces, startOver)
        if (!saved.ok) return notSaved(saved)
        for (const one of here) {
          this.#enter(one, request.profile, 'rule', `profile:${request.profile}`)
        }
        return { ok: true, offer: saved.offer }
      }
    }
  }

  /** The rules changed: what waits may now be decided, and who works may be offered a move. */
  async rulesChanged(): Promise<void> {
    await Promise.all(
      [...this.#connections].map(async (one) => {
        if (!isRouted(one) && (one.waiting === null || one.declined)) return
        const answer = await this.#ask(one)
        if (one.closed) return
        one.now = answer
        const { route } = answer
        if (isRouted(one)) return
        if (one.waiting !== null && !one.declined && route.kind === 'profile') {
          this.#enter(one, route.profile, 'rule', answer.ruled)
        }
      }),
    )
    this.#host.onChange()
  }

  /** Before a profile is deleted: its agents are gone, and no move leads to it. */
  closeProfile(id: string): void {
    for (const [token, move] of this.#moves) if (move.profile === id) this.#moves.delete(token)
    for (const one of this.#connections) {
      if (one.profile === id) this.#drop(one, PROFILE_MOVED)
    }
  }

  dispose(): void {
    for (const one of this.#connections) this.#close(one, false)
    this.#moves.clear()
  }

  async #call(one: Connection, tool: string, input: unknown): Promise<ToolResult> {
    if (!isRouted(one)) {
      const refused = await this.#routeFirst(one)
      if (refused) return refused
    }
    const { agent, profile: id } = one
    if (!agent || id === null) return profileClosed()
    const profile = this.#host.open(id, { window: false })
    if (!profile || profile.agents.get(agent.id) !== agent) return profileClosed()
    return this.#handlers.call(profile, agent, tool, input)
  }

  /** Null once it has a profile; else what its call is answered with. Parallel calls share one. */
  async #routeFirst(one: Connection): Promise<ToolResult | null> {
    one.deciding ??= this.#decide(one).finally(() => {
      one.deciding = null
    })
    await one.deciding
    if (!isRouted(one) && one.waiting !== null && !one.declined && this.#host.canAsk) {
      await this.#answered(one)
    }
    if (isRouted(one)) return null
    if (one.closed) return profileClosed()
    return refusal(one.declined ? PROFILE_CHOICE_DECLINED : PROFILE_NOT_CHOSEN)
  }

  #answered(one: Connection): Promise<void> {
    return new Promise((resolve) => {
      const wake = (): void => {
        clearTimeout(timer)
        one.wake.delete(wake)
        resolve()
      }
      const timer = setTimeout(wake, this.#host.answerWithin ?? ANSWER_WITHIN)
      one.wake.add(wake)
    })
  }

  async #decide(one: Connection): Promise<void> {
    if (isRouted(one) || one.waiting !== null) return
    const move = one.moved
    if (!move && this.#host.rules().state === 'off') {
      // No rule yet: this call counts as routed to Default, and stays there.
      if (one.provisional) one.provisional = false
      else this.#enter(one, DEFAULT_PROFILE_ID, 'default', 'off', false)
      return
    }
    const answer = await this.#ask(one)
    if (one.closed || isRouted(one)) return
    this.#leaveDefault(one)
    one.now = answer
    one.ruled = answer.ruled
    one.moved = null
    if (move) {
      if (this.#enter(one, move.profile, move.how, answer.ruled)) return
    } else if (answer.route.kind === 'profile') {
      if (this.#enter(one, answer.route.profile, 'rule', answer.ruled)) return
    }
    this.#queue(one, answer)
  }

  /** As the rules stand when the answer comes. */
  async #ask(one: Connection): Promise<RouteAnswer> {
    for (;;) {
      const version = this.#host.rulesVersion()
      const stored = this.#host.rules()
      const keys =
        stored.state === 'ok'
          ? [stored.rules.noProject, ...stored.rules.rules.map((rule) => rule.profile)]
          : []
      const answer = await this.#host.route({
        stored,
        folder: one.hello.folder,
        sharesProcess: SHARED_PROCESS.test(one.hello.client),
        roots: one.hello.roots ?? [],
        owners: Object.fromEntries(
          keys.flatMap((key) => (key === null ? [] : [[key, this.#host.profileOf(key)]])),
        ),
        downloadFolders: this.#host.downloadFolders(),
      })
      if (version === this.#host.rulesVersion()) return answer
    }
  }

  #enter(
    one: Connection,
    profileId: string,
    how: RouteDecision,
    ruled: string,
    window = true,
  ): boolean {
    const profile = this.#host.open(profileId, { window })
    if (!profile || profile.disposed) return false
    const { client, folder, token } = one.hello
    const inUse = [...this.#connections].some(
      (other) => other !== one && other.hello.token === token,
    )
    // What gets a disconnected agent back: the same process, and the folder routed as before.
    const key = token === undefined || inUse ? undefined : `${token}\n${ruled}`
    const agent = profile.agents.connect(client, folder, key)
    agent.setSession(one.session)
    one.agent = agent
    one.profile = profile.id
    one.decided = how
    one.ruled = ruled
    this.#unqueue(one)
    this.#handlers.onArrive(profile, agent)
    this.#wake(one)
    this.#host.onChange()
    return true
  }

  /** An agent that only showed in Default, with nothing done, goes away from there. */
  #leaveDefault(one: Connection): void {
    const { agent, profile: id } = one
    if (!one.provisional || !agent || id === null) return
    one.provisional = false
    one.agent = null
    one.profile = null
    this.#host.open(id, { window: false })?.agents.drop(agent.id)
  }

  #queue(one: Connection, answer: RouteAnswer): void {
    const key = answer.folder ?? ''
    let card = this.#cards.get(key)
    if (!card) {
      if (this.#cards.size >= MOST_WAITING) return
      card = {
        id: `waiting-${this.#nextId++}`,
        folder: answer.folder,
        resolved: false,
        why: 'no-rule',
        also: [],
      }
      this.#cards.set(key, card)
    }
    card.resolved = answer.resolved
    card.also = answer.also
    card.why = (answer.route.kind === 'ask' ? answer.route.why : undefined) ?? 'no-rule'
    one.waiting = key
    this.#host.onChange()
  }

  #unqueue(one: Connection): void {
    const key = one.waiting
    if (key === null) return
    one.waiting = null
    one.declined = false
    if (this.#waitingOn(key).length === 0) this.#cards.delete(key)
  }

  #waitingOn(key: string): Connection[] {
    return [...this.#connections].filter((one) => one.waiting === key)
  }

  #byAgent(agentId: string): Connection | undefined {
    return [...this.#connections].find((one) => one.agent?.id === agentId)
  }

  async #move({
    agent: agentId,
    profile,
    remember,
    replaces,
  }: Extract<RoutingRequest, { type: 'move' }>): Promise<RoutingResult> {
    const one = this.#byAgent(agentId)
    if (!one?.agent || one.hello.token === undefined) return gone
    if (!this.#host.open(profile, { window: false })) return unavailable
    let offer: Extract<RoutingResult, { ok: true }>['offer'] = null
    if (remember) {
      const answer = await this.#ask(one)
      if (one.closed) return gone
      if (!answer.resolved) return { ok: false, error: 'folder-unreadable' }
      const saved = this.#host.remember(answer.folder, profile, replaces, false)
      if (!saved.ok) return notSaved(saved)
      offer = saved.offer
    } else if (profile === one.profile) return done
    this.#moves.set(one.hello.token, {
      profile,
      how: remember ? 'rule' : 'session',
      until: this.#now() + MOVE_WITHIN,
    })
    one.agent.forbidReturn()
    this.#drop(one, PROFILE_MOVED)
    return { ok: true, offer }
  }

  /** Used once, by the next connection with the token, and only soon. */
  #takeMove(token: string | undefined): Move | null {
    if (token === undefined) return null
    if ([...this.#connections].some((one) => one.hello.token === token)) return null
    const move = this.#moves.get(token)
    this.#moves.delete(token)
    return move && this.#now() <= move.until ? move : null
  }

  #now(): number {
    return this.#host.now?.() ?? Date.now()
  }

  #drop(one: Connection, why: string): void {
    one.link.drop(why)
    this.#close(one, true)
  }

  /** `leaving`: the agent went; false when the whole socket closes, and nothing else is done. */
  #close(one: Connection, leaving: boolean): void {
    if (one.closed) return
    one.closed = true
    this.#connections.delete(one)
    this.#unqueue(one)
    this.#wake(one)
    const { agent, profile: id } = one
    if (agent?.connected) {
      agent.disconnect()
      const profile = leaving && id !== null ? this.#host.open(id, { window: false }) : null
      if (profile) this.#handlers.onLeave(profile, agent)
    }
    if (leaving) this.#host.onChange()
  }

  #wake(one: Connection): void {
    for (const wake of [...one.wake]) wake()
  }
}
