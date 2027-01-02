import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { basename } from 'node:path'
import type { NotDownloaded } from '../downloads.ts'
import { texts } from '../language.ts'
import { readingLeft } from '../../shared/hud.ts'
import { nameAgent, titleOf, type AgentEntry, type AgentState } from '../../shared/agents.ts'
import { cleanName } from '../../shared/profiles.ts'
import { shortFolder } from '../short-folder.ts'
import { contentStamp } from './approved-files.ts'

const COLORS = ['#5aa9ff', '#a48cff', '#ff7eb6', '#35d6c0', '#ffc145', '#ff7d6e'] as const
const KEPT_ENTRIES = 100
/** An agent thinks between steps; only after this long is it taken as quiet. */
const QUIET_AFTER = 20_000
const GREETING = 5_000
/** Time to read the last message of an agent that left. */
const FAREWELL = 8_000

/**
 * The one form a file is recorded and looked up in: links followed and, on Windows, short names
 * (`RUNNER~1`) written in full, as `realpath` gives the paths that agents send.
 */
function canonical(path: string): string {
  try {
    return realpathSync.native(path)
  } catch {
    // Gone meanwhile: nothing at that path is sent as a download.
    return path
  }
}

export class Agent {
  readonly id: string
  readonly name: string
  readonly folder: string
  readonly color: string
  readonly client: string
  #connected = true
  /** What a connection has to show to be this agent again; none once it was moved. */
  #returnKey: string | undefined
  readonly #onChange: () => void
  readonly #entries: AgentEntry[] = []
  readonly #downloads: string[] = []
  /** The downloads it does not get, still to be told. */
  #refused: { name: string; why: NotDownloaded }[] = []
  /** What each download held when it arrived; nothing when it could not be read. */
  readonly #downloaded = new Map<string, Promise<string | undefined>>()
  /** By the name of the session: kept in memory only, and gone with the agent. */
  readonly #apart = new Map<string, string>()
  #waiters: (() => void)[] = []
  #nextEntry = 1
  #paused = false
  #session: string | null = null
  #needs: string | null = null
  #needId = 0
  #needTabId: number | null = null
  #question: string | null = null
  #doing: string | null = null
  /**
   * The message that the card still owes the person. What a card may say of the messages is one rule,
   * where `past` says that a message is over:
   * - only the newest one counts: a new message ends every one before it;
   * - one said while a request or a question is open ends with the answer, paused or not;
   * - one said during a pause, or before a request or question and never seen, is held here and
   *   gets its time to be read when the card can first say it;
   * - one that was seen never comes back.
   */
  #held: AgentEntry | null = null
  #quiet: NodeJS.Timeout | undefined

  constructor(
    {
      id,
      name,
      folder,
      color,
      client,
      returnKey,
    }: Pick<AgentState, 'id' | 'name' | 'color'> & {
      client: string
      folder: string
      returnKey?: string | undefined
    },
    onChange: () => void,
  ) {
    this.id = id
    this.name = name
    this.folder = folder
    this.color = color
    this.client = client
    this.#returnKey = returnKey
    this.#onChange = onChange
  }

  get state(): AgentState {
    return {
      id: this.id,
      name: this.name,
      project: basename(this.folder).slice(0, 60),
      session: this.#session,
      color: this.color,
      connected: this.connected,
      paused: this.#paused,
      needs: this.#needs,
      ...(this.#question !== null && { question: this.#question }),
      doing: this.#doing,
      entries: [...this.#entries],
    }
  }

  get returnKey(): string | undefined {
    return this.#returnKey
  }

  forbidReturn(): void {
    this.#returnKey = undefined
  }

  get connected(): boolean {
    return this.#connected
  }

  get paused(): boolean {
    return this.#paused
  }

  get session(): string | null {
    return this.#session
  }

  get title(): string {
    return titleOf({ session: this.#session, name: this.name })
  }

  get doing(): string | null {
    return this.#doing
  }

  get needs(): string | null {
    return this.#needs
  }

  /** Monotonic sequence number for the current `ask_human` request, or 0 while idle. */
  get needId(): number {
    return this.#needs === null ? 0 : this.#needId
  }

  /** Tab ID associated with the active `ask_human` request, if any. */
  get needTabId(): number | null {
    return this.#needs === null ? null : this.#needTabId
  }

  log(kind: AgentEntry['kind'], text: string, past = false): void {
    const entry = { id: this.#nextEntry++, kind, text, at: Date.now(), past }
    // The reason of a request is for the history: the card says it as the request itself.
    if (kind === 'message' && !past) this.#hear(entry)
    this.#entries.push(entry)
    if (this.#entries.length > KEPT_ENTRIES) this.#entries.shift()
    this.#onChange()
  }

  /** Welcomes the agent, for the first time or back after it left. */
  greet(): void {
    // Another session may be the one that comes back.
    this.#session = null
    this.#connected = true
    this.#show(texts().status.connected, GREETING)
    this.#settle()
    this.log('action', texts().log.connected, true)
  }

  /** Shows a step while it runs, and that the agent is thinking after it. */
  async during<T>(step: string, work: () => Promise<T>): Promise<T> {
    this.#show(step)
    try {
      return await work()
    } finally {
      if (this.connected) this.#show(texts().status.thinking, QUIET_AFTER)
    }
  }

  /**
   * What the partition of its temporary sign-in called `name` is made of: random, and no part of the
   * name. The same one comes back until a tab of it is released, also to a connection that
   * `Agents.connect` takes for this agent again. Another agent, or this one after a restart, gets
   * other cookies.
   */
  apartId(name: string): string {
    const id = this.#apart.get(name) ?? randomUUID()
    this.#apart.set(name, id)
    return id
  }

  /**
   * The temporary sign-in `id` is the person's now: its name starts empty the next time. A name that
   * was given a newer one since keeps that.
   */
  forgetApart(id: string): void {
    for (const [name, one] of this.#apart) if (one === id) this.#apart.delete(name)
  }

  setSession(name: string | null): void {
    this.#session = name === null ? null : cleanName(name, 60)
    this.#changed()
  }

  setPaused(paused: boolean): void {
    if (paused === this.#paused) return
    this.#paused = paused
    if (paused) this.#settle()
    else this.#reveal()
    this.#changed()
  }

  /**
   * The sign-in or permission question that the person has to answer for it, if any. It takes the
   * place of what the card said. The caller publishes the state, so nothing is told here.
   */
  setQuestion(question: string | null): void {
    if (question === this.#question) return
    this.#question = question
    this.#settle()
    this.#reveal()
  }

  ask(reason: string, tabId: number | null = null): void {
    this.#needs = reason
    this.#needId++
    this.#needTabId = tabId
    this.#settle()
    this.log('message', reason, true)
  }

  resolveNeed(): void {
    this.#needs = null
    this.#needTabId = null
    // Nothing that the card said before the answer comes back with it.
    this.#settle()
    this.#reveal()
    this.#changed()
  }

  refuseDownload(name: string, why: NotDownloaded): void {
    this.#refused.push({ name, why })
    this.#changed()
  }

  takeRefused(): { name: string; why: NotDownloaded } | undefined {
    return this.#refused.shift()
  }

  /**
   * Only what a site of the internet sent may go back without a question: a file served from this
   * computer or its network, or made up in a page, may be a private one that the agent put there.
   */
  addDownload(path: string, isFromTheInternet: boolean): void {
    this.#downloads.push(path)
    const file = canonical(path)
    if (isFromTheInternet) {
      this.#downloaded.set(
        file,
        contentStamp(file).catch(() => undefined),
      )
    } else this.#downloaded.delete(file)
    this.#changed()
  }

  get hasDownload(): boolean {
    return this.#downloads.length > 0 || this.#refused.length > 0
  }

  /** The content one of its own tabs downloaded to that path; nothing for any other file. */
  downloadStamp(path: string): Promise<string | undefined> {
    return this.#downloaded.get(canonical(path)) ?? Promise.resolve(undefined)
  }

  takeDownload(): string | undefined {
    return this.#downloads.shift()
  }

  /** Waits until `done` holds, checking whenever something about the agent changes. */
  async until(done: () => boolean, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    while (!done()) {
      const left = deadline - Date.now()
      if (left <= 0 || !this.connected) return false
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left)
        this.#waiters.push(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
    return true
  }

  disconnect(): void {
    if (!this.#connected) return
    this.#connected = false
    this.#needs = null
    this.#needTabId = null
    this.#question = null
    this.#paused = false
    this.#reveal()
    // The goodbye first: an agent that is told of as gone and quiet is forgotten.
    this.#show(texts().status.finished, FAREWELL)
    this.#changed()
  }

  dispose(): void {
    this.#connected = false
    this.#needs = null
    this.#needTabId = null
    this.#question = null
    this.#paused = false
    this.#doing = null
    clearTimeout(this.#quiet)
    this.#quiet = undefined
    const waiters = this.#waiters
    this.#waiters = []
    for (const wake of waiters) wake()
  }

  /** True while a request, or a sign-in or permission question, is open. */
  get waits(): boolean {
    return this.#needs !== null || this.#question !== null
  }

  /** Takes a new message in, as the rule at `#held` says. */
  #hear(message: AgentEntry): void {
    for (const entry of this.#entries) if (entry.kind === 'message') entry.past = true
    message.past = this.waits
    this.#held = this.#paused && !this.waits ? message : null
  }

  /** Gives the held message its time once the card can say it. The caller publishes the state. */
  #reveal(): void {
    if (this.#paused || this.waits || this.#held === null) return
    this.#held.from = Date.now()
    this.#held = null
    // The silence may have taken the card away before what it said could be read.
    if (this.#doing === null) this.#arm(texts().status.waiting, 0)
  }

  /** `forMs` of silence take the card away, but not before what it says was read. */
  #show(doing: string, forMs?: number): void {
    this.#arm(doing, forMs)
    this.#onChange()
  }

  #arm(doing: string, forMs?: number): void {
    clearTimeout(this.#quiet)
    this.#doing = doing
    if (forMs !== undefined) this.#quietIn(forMs)
  }

  #quietIn(ms: number): void {
    this.#quiet = setTimeout(() => {
      const left = this.#paused ? 0 : readingLeft(this.#entries, Date.now())
      if (left > 0) {
        this.#quietIn(left)
        return
      }
      this.#doing = null
      // The card goes with the silence, and nothing it said comes back with it.
      if (!this.#paused) this.#settle()
      this.#onChange()
    }, ms)
  }

  /** Ends what the card was saying: whatever takes its place, it does not come back. */
  #settle(): void {
    for (const entry of this.#entries) if (entry !== this.#held) entry.past = true
  }

  #changed(): void {
    const waiters = this.#waiters
    this.#waiters = []
    for (const wake of waiters) wake()
    this.#onChange()
  }
}

/**
 * Every agent of the browser, owned by the app: no two of them, of any profile, get the same id or
 * name, and colours repeat only when none is free. A profile reaches only its own, through its
 * `Agents`.
 */
export class AgentList {
  readonly byId = new Map<string, { agent: Agent; of: Agents }>()
  nextId = 1
}

/** The agents of one profile. */
export class Agents {
  readonly #onChange: () => void
  readonly #list: AgentList
  /** Whose request the person was taken to last: the next click goes on from there. */
  shownRequest: string | null = null

  constructor(onChange: () => void, list: AgentList) {
    this.#onChange = onChange
    this.#list = list
  }

  get state(): AgentState[] {
    return this.all().map((agent) => agent.state)
  }

  all(): readonly Agent[] {
    return [...this.#list.byId.values()].filter((one) => one.of === this).map((one) => one.agent)
  }

  get(id: string | null): Agent | undefined {
    const one = id === null ? undefined : this.#list.byId.get(id)
    return one?.of === this ? one.agent : undefined
  }

  /**
   * An agent that comes back gets its name, colour and tabs again: one that shows the `returnKey`
   * it left with. With none, it is always a new one.
   */
  connect(client: string, path: string, returnKey?: string): Agent {
    const folder = shortFolder(path)
    const known = this.all().findLast(
      (agent) =>
        returnKey !== undefined &&
        !agent.connected &&
        agent.returnKey === returnKey &&
        agent.client === client &&
        agent.folder === folder,
    )
    if (known) {
      known.greet()
      return known
    }
    const agents = [...this.#list.byId.values()].map((one) => one.agent)
    const name = nameAgent(
      client,
      agents.map((agent) => agent.name),
    )
    const number = this.#list.nextId++
    // The first one nobody has, so a lone agent always looks the same.
    const color =
      COLORS.find((one) => agents.every((agent) => agent.color !== one)) ??
      COLORS[number % COLORS.length] ??
      COLORS[0]
    const agent = new Agent(
      { id: `agent-${number}`, name, folder, color, client, returnKey },
      this.#onChange,
    )
    this.#list.byId.set(agent.id, { agent, of: this })
    agent.greet()
    return agent
  }

  /** Takes away an agent that did nothing here. */
  drop(id: string): void {
    const agent = this.get(id)
    if (!agent) return
    agent.dispose()
    this.#list.byId.delete(id)
    this.#onChange()
  }

  /** Forgets agents that left, once their goodbye was shown and none of their tabs is open. */
  prune(hasTabs: (id: string) => boolean): void {
    for (const { id, connected, doing } of this.all()) {
      if (!connected && doing === null && !hasTabs(id)) this.#list.byId.delete(id)
    }
  }

  /** Marks all connected agents as disconnected without disposing the registry. */
  disconnectAll(): void {
    for (const agent of this.all()) {
      if (agent.connected) agent.disconnect()
    }
  }

  dispose(): void {
    for (const agent of this.all()) {
      agent.dispose()
      this.#list.byId.delete(agent.id)
    }
  }
}
