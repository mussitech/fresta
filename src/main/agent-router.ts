// Which profile each connected agent works in. At `hello` it has none; its first tool call decides,
// by the project rules, and any doubt asks the person. It never falls into Default by itself once a
// rule exists. Owns the waiting cards, the moves and what the screens are told.
import type {
  AgentRouteState,
  ProfileWaiting,
  RouteDecision,
  RoutingRequest,
  RoutingResult,
} from '../shared/agent-routing.ts'
import type { ProjectChange } from '../shared/project-rules.ts'
import { DEFAULT_PROFILE_ID } from '../shared/profiles.ts'
import {
  PROFILE_CHOICE_DECLINED,
  PROFILE_MOVED,
  PROFILE_NOT_CHOSEN,
  PROFILE_QUEUE_FULL,
  profileClosed,
  refusal,
  type ToolResult,
} from '../shared/tools.ts'
import type { Agent } from './agents/agents.ts'
import type { AgentHello, AgentLink, AgentSession } from './agents/server.ts'
import { codeOf } from './error-code.ts'
import type { StoredRules } from './profile-rules.ts'
import { savedRules } from './profile-route.ts'
import { unchecked, type RouteAnswer, type RouteQuery } from './route-query.ts'
import type { AgentSocketHandlers, RoutedProfile, RoutingHost } from './routing-host.ts'
import { SessionMoves } from './session-moves.ts'
import { shownPath, shownSession, shownShort } from './shown-text.ts'
import { settleable, WaitingCards } from './waiting-cards.ts'

/** How long a call waits for the person before it is answered with an error. */
const ANSWER_WITHIN = 45_000
/** These run one process for every project, so the folder they start in says nothing. */
const SHARED_PROCESS = /cursor|^claude-ai$|claude[ -]desktop/i

/** What the matcher said, and the version of the rules it said it under. */
type Answer = RouteAnswer & { readonly version: number }

interface Connection {
  readonly id: string
  readonly hello: AgentHello
  readonly link: AgentLink
  /** As it may be shown. */
  session: string | null
  agent: Agent | null
  profile: string | null
  /** Shown in Default since `hello`, with no rule saved and no call made yet. */
  provisional: boolean
  decided: RouteDecision
  /** What the rules said when it got its profile. */
  ruled: string
  answer: Answer | null
  declined: boolean
  /**
   * The rules saved at "Not now": only a rule that is not one of them lets it in by itself. Null
   * while they could not be read, until a save says what it wrote over.
   */
  declinedRules: ReadonlySet<string> | null
  /** What a rule saved since then asked for could not be done: tried at the next call. */
  owed: boolean
  /** The person pressed "Choose": the rules are followed again. */
  chosen: boolean
  /** The profile the person moved it to, for this session only: until used or answered. */
  move: string | null
  /** Made after a move that no agent has worked since: as `SessionMoves.isOwed`. */
  moved: boolean
  matching: Promise<Answer> | null
  deciding: Promise<void> | null
  readonly wake: Set<() => void>
  closed: boolean
}

const done: RoutingResult = { ok: true, offer: null }
const gone: RoutingResult = { ok: false, error: 'gone' }
const unavailable: RoutingResult = { ok: false, error: 'profile-unavailable' }

/** What the screens get of a rule that was not saved. */
const notSaved = (change: Extract<ProjectChange, { ok: false }>): RoutingResult =>
  change.error === 'replaces-differ' ? change : { ok: false, error: change.error }

/** Why no rule can be saved for this answer. */
const unsettled = ({ also }: RouteAnswer): RoutingResult => ({
  ok: false,
  error: also.length > 0 ? 'folder-in-doubt' : 'folder-unreadable',
})

function ruleSet(stored: StoredRules): ReadonlySet<string> | null {
  const saved = savedRules(stored)
  return saved && new Set(saved)
}

const isRouted = (one: Connection): boolean => one.agent !== null && !one.provisional
const isUnchecked = ({ route }: RouteAnswer): boolean =>
  route.kind === 'ask' && route.why === 'unchecked'

export class AgentRouter<P extends RoutedProfile> {
  readonly #host: RoutingHost<P>
  readonly #handlers: AgentSocketHandlers<P>
  readonly #connections = new Set<Connection>()
  readonly #cards = new WaitingCards<Connection>()
  readonly #moves = new SessionMoves(() => this.#now())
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
      answer: null,
      declined: false,
      declinedRules: null,
      owed: false,
      chosen: false,
      move: this.#takeMove(hello.token),
      moved: this.#moves.isOwed(hello.token),
      matching: null,
      deciding: null,
      wake: new Set(),
      closed: false,
    }
    // With no rule, it shows at once, as before there were rules.
    if (!one.moved && this.#host.rules().state === 'off') {
      if (!this.#enter(one, DEFAULT_PROFILE_ID, 'default', 'off', false)) return null
      one.provisional = one.agent?.hasWorked === false
    }
    this.#connections.add(one)
    return {
      name: (name) => {
        one.session = shownSession(name)
        one.agent?.setSession(name)
        if (this.#cards.has(one)) this.#host.onChange()
      },
      call: (tool, input) => this.#call(one, tool, input),
      close: (leaving) => {
        this.#close(one, leaving)
      },
    }
  }

  get waiting(): ProfileWaiting[] {
    return this.#cards.shown
  }

  routeOf(agentId: string): AgentRouteState | undefined {
    const one = this.#byAgent(agentId)
    if (!one?.profile) return undefined
    const folder = one.answer?.folder ?? one.hello.folder
    const route = one.answer?.route
    const changed = one.answer !== null && one.answer.ruled !== one.ruled
    return {
      folder: shownPath(folder),
      short: shownShort(folder),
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
    if (request.type === 'move') return this.#move(request)
    const members = this.#cards.on(request.id)
    if (members.length === 0) return gone
    switch (request.type) {
      case 'not-now': {
        const saved = ruleSet(this.#host.rules())
        for (const one of members) {
          one.declined = true
          one.declinedRules = saved
          one.owed = false
          one.move = null
          this.#wake(one)
        }
        this.#host.onChange()
        return done
      }
      case 'choose':
        await Promise.all(
          members.map(async (one) => {
            one.chosen = true
            await this.#settle(one)
            one.chosen = false
          }),
        )
        return done
      case 'session': {
        const one = members.find((each) => each.id === request.agent)
        if (!one) return gone
        const ruled = one.answer?.ruled ?? 'off'
        return this.#enter(one, request.profile, 'session', ruled) ? done : unavailable
      }
      case 'remember':
        return this.#remember(request, members)
    }
  }

  /**
   * Called by each save, before `rulesChanged`, with what it wrote over: that is what a "Not now"
   * which could not read the rules is compared with.
   */
  rulesSaved(before: StoredRules): void {
    for (const one of this.#connections) {
      if (one.declined) one.declinedRules ??= ruleSet(before)
    }
  }

  /** The rules changed: what waits may now be decided, and who works may be offered a move. */
  async rulesChanged(): Promise<void> {
    await Promise.all(
      [...this.#connections].map(async (one) => {
        if (this.#cards.has(one)) await this.#settle(one)
        else if (isRouted(one)) {
          const answer = await this.#match(one)
          // A save since then asks again by itself.
          const isCurrent = answer.version === this.#host.rulesVersion()
          if (!one.closed && isCurrent && !isUnchecked(answer)) one.answer = answer
        }
      }),
    )
    this.#host.onChange()
  }

  /** Before a profile is deleted: its agents are gone, and no move leads to it. */
  closeProfile(id: string): void {
    this.#moves.forget(id)
    for (const one of this.#connections) {
      if (one.move === id) one.move = null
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
    agent.hasWorked = true
    if (one.moved) {
      // Where the person sent it is settled: nothing is owed to the connections after it.
      one.moved = false
      this.#moves.end(one.hello.token)
    }
    return this.#handlers.call(profile, agent, tool, input)
  }

  /** Null once it has a profile; else what its call is answered with. */
  async #routeFirst(one: Connection): Promise<ToolResult | null> {
    if (!one.declined || one.owed) await this.#settle(one)
    if (!isRouted(one) && !one.declined && this.#cards.has(one) && this.#host.canAsk) {
      this.#host.needsPerson()
      await this.#answered(one)
    }
    if (isRouted(one)) return null
    if (one.closed) return profileClosed()
    if (one.declined) return refusal(PROFILE_CHOICE_DECLINED)
    return refusal(this.#cards.has(one) ? PROFILE_NOT_CHOSEN : PROFILE_QUEUE_FULL)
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

  /** Parallel calls, "Choose" and a changed rule share one decision. */
  async #settle(one: Connection): Promise<void> {
    await this.#shared(one)
    // The decision that was shared may be from before the last save. Once more is enough: a save
    // after that one asks by itself.
    if (this.#isStale(one)) await this.#shared(one)
  }

  #shared(one: Connection): Promise<void> {
    one.deciding ??= this.#decide(one).finally(() => {
      one.deciding = null
    })
    return one.deciding
  }

  /** Still waiting, with an answer from before the last save. */
  #isStale(one: Connection): boolean {
    const { closed, answer } = one
    if (closed || isRouted(one) || answer === null) return false
    return answer.version !== this.#host.rulesVersion()
  }

  async #decide(one: Connection): Promise<void> {
    if (isRouted(one)) return
    // Never asked about: one that was asks again while there is no rule, also after "Choose".
    const isNew = one.answer === null
    if (!one.moved && isNew && this.#host.rules().state === 'off') {
      // No rule yet: this call counts as routed to Default, and stays there.
      if (one.provisional) one.provisional = false
      else this.#enter(one, DEFAULT_PROFILE_ID, 'default', 'off', false)
      return
    }
    let answer: Answer
    do {
      answer = await this.#match(one)
      if (one.closed || isRouted(one)) return
      // Nothing is done by an answer from before a save.
    } while (answer.version !== this.#host.rulesVersion())
    this.#leaveDefault(one)
    const { move } = one
    // A profile that cannot be opened keeps the move for the next call.
    if (move !== null && this.#enter(one, move, 'session', answer.ruled)) return
    const { route } = answer
    // After "Not now", only "Choose" or a rule saved since then, for this folder, decides.
    const before = one.declinedRules
    const follows =
      !one.declined ||
      one.chosen ||
      (before !== null && route.kind === 'profile' && !before.has(route.by))
    if (move === null && follows && route.kind === 'profile') {
      if (this.#enter(one, route.profile, 'rule', answer.ruled)) return
    }
    // Also owed: the profile of that new rule did not open.
    one.owed = one.declined && (isUnchecked(answer) || follows)
    // A check that could not be made says nothing new of one that already waits.
    const kept = isUnchecked(answer) && this.#cards.has(one) ? one.answer : null
    one.answer = kept ? { ...kept, version: answer.version } : answer
    if (one.chosen) one.declined = false
    this.#cards.put(one)
    this.#host.onChange()
  }

  /**
   * One question at a time for each connection, answered as the rules stand when it comes. One
   * that the person waits for is asked on its own, never behind a queued re-check.
   */
  async #match(one: Connection, awaited = false): Promise<Answer> {
    for (;;) {
      const answer = await (awaited ? this.#ask(one, true) : this.#sharedAsk(one))
      if (answer.version === this.#host.rulesVersion() || one.closed) return answer
    }
  }

  #sharedAsk(one: Connection): Promise<Answer> {
    one.matching ??= this.#ask(one, !isRouted(one)).finally(() => {
      one.matching = null
    })
    return one.matching
  }

  async #ask(one: Connection, first: boolean): Promise<Answer> {
    const version = this.#host.rulesVersion()
    const stored = this.#host.rules()
    const keys =
      stored.state === 'ok'
        ? [stored.rules.noProject, ...stored.rules.rules.map((rule) => rule.profile)]
        : []
    const query: RouteQuery = {
      stored,
      folder: one.hello.folder,
      sharesProcess: SHARED_PROCESS.test(one.hello.client),
      roots: one.hello.roots ?? [],
      owners: Object.fromEntries(
        keys.flatMap((key) => (key === null ? [] : [[key, this.#host.profileOf(key)]])),
      ),
      downloadFolders: this.#host.downloadFolders(),
    }
    const turn = { first, isWanted: () => !one.closed }
    try {
      return { ...(await this.#host.route(query, turn)), version }
    } catch (error: unknown) {
      console.error('The project folder could not be matched:', codeOf(error))
      return { ...unchecked(query), version }
    }
  }

  async #remember(
    { id, profile, replaces, startOver = false }: Extract<RoutingRequest, { type: 'remember' }>,
    members: Connection[],
  ): Promise<RoutingResult> {
    // Never from an agent whose folder is itself in doubt.
    const one = members.find((each) => each.answer !== null && settleable(each.answer))
    if (!one) {
      const answer = members[0]?.answer
      return answer ? unsettled(answer) : gone
    }
    if (!this.#host.open(profile, { window: false })) return unavailable
    const answer = await this.#match(one)
    if (one.closed) return gone
    if (!settleable(answer)) return unsettled(answer)
    if (!this.#cards.isFor(id, answer.folder)) return gone
    const saved = this.#host.remember(answer.folder, profile, replaces, answer.leadsHere, startOver)
    if (!saved.ok) return notSaved(saved)
    // The card is answered: no earlier move or "Not now" stands against the rule.
    for (const each of members) {
      each.move = null
      each.declinedRules = new Set()
    }
    // Each is matched again: the rule lets in only those whose doubt it settles.
    await Promise.all(members.map((each) => this.#settle(each)))
    return { ok: true, offer: saved.offer }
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
    const { client, folder } = one.hello
    const agent = profile.agents.connect(client, folder, this.#returnKey(one, ruled))
    agent.setSession(one.session)
    one.agent = agent
    one.profile = profile.id
    one.decided = how
    one.ruled = ruled
    one.declined = false
    one.move = null
    this.#cards.remove(one)
    this.#handlers.onArrive(profile, agent)
    this.#wake(one)
    this.#host.onChange()
    return true
  }

  /** What gets a disconnected agent back: the same process, and the folder routed as before. */
  #returnKey(one: Connection, ruled: string): string | undefined {
    const { token } = one.hello
    const inUse = [...this.#connections].some(
      (other) => other !== one && other.hello.token === token,
    )
    return token === undefined || inUse ? undefined : `${token}\n${ruled}`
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
    if (!one?.agent) return gone
    const { token } = one.hello
    if (token === undefined) return { ok: false, error: 'restart-session' }
    if (!this.#host.open(profile, { window: false })) return unavailable
    let offer: Extract<RoutingResult, { ok: true }>['offer'] = null
    let answer: Answer | null = null
    if (remember) {
      answer = await this.#match(one, true)
      if (one.closed) return gone
      if (!settleable(answer)) return unsettled(answer)
      const saved = this.#host.remember(answer.folder, profile, replaces, answer.leadsHere, false)
      if (!saved.ok) return notSaved(saved)
      offer = saved.offer
    }
    if (profile === one.profile) {
      // It is where it was sent: only the way it got there changes.
      if (answer) this.#keepByRule(one, answer, profile)
      return { ok: true, offer }
    }
    // A rule saved now is followed as it stands at the next first call, so nothing is kept of it.
    if (remember) this.#moves.end(token)
    else this.#moves.keep(token, profile)
    one.agent.returnKey = undefined
    this.#drop(one, PROFILE_MOVED)
    return { ok: true, offer }
  }

  #keepByRule(one: Connection, answer: Answer, profile: string): void {
    const ruled = `profile:${profile}`
    const version = this.#host.rulesVersion()
    one.answer = { ...answer, route: { kind: 'profile', profile, by: '' }, ruled, version }
    one.decided = 'rule'
    one.ruled = ruled
    if (one.agent?.returnKey !== undefined) one.agent.returnKey = this.#returnKey(one, ruled)
    this.#host.onChange()
  }

  /** Only for a token that no live connection uses. */
  #takeMove(token: string | undefined): string | null {
    const isInUse = [...this.#connections].some((one) => one.hello.token === token)
    return token === undefined || isInUse ? null : this.#moves.take(token)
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
    this.#cards.remove(one)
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
