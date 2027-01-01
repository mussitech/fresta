import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename } from 'node:path'
import type { NotDownloaded } from '../downloads.ts'
import { texts } from '../language.ts'
import { readingLeft } from '../../shared/hud.ts'
import { nameAgent, titleOf, type AgentEntry, type AgentState } from '../../shared/agents.ts'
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
  readonly #onChange: () => void
  readonly #entries: AgentEntry[] = []
  readonly #downloads: string[] = []
  /** The downloads it does not get, still to be told. */
  #refused: { name: string; why: NotDownloaded }[] = []
  /** What each download held when it arrived; nothing when it could not be read. */
  readonly #downloaded = new Map<string, Promise<string | undefined>>()
  #waiters: (() => void)[] = []
  #nextEntry = 1
  #paused = false
  #session: string | null = null
  #needs: string | null = null
  #needId = 0
  #needTabId: number | null = null
  #question: string | null = null
  #doing: string | null = null
  /** Messages said during a pause that the card has not said yet. */
  readonly #unseen = new Set<AgentEntry>()
  #quiet: NodeJS.Timeout | undefined

  constructor(
    {
      id,
      name,
      folder,
      color,
      client,
    }: Pick<AgentState, 'id' | 'name' | 'color'> & { client: string; folder: string },
    onChange: () => void,
  ) {
    this.id = id
    this.name = name
    this.folder = folder
    this.color = color
    this.client = client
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
    if (this.#paused && kind === 'message' && !past) this.#unseen.add(entry)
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

  setSession(name: string | null): void {
    this.#session = name === null ? null : name.slice(0, 60)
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
    // What it said while it waited for the person is old once they answered.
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

  /**
   * What it said during a pause gets its time to be read when the card can first say it: after
   * Continue, and after what waits for the person. The caller publishes the state.
   */
  #reveal(): void {
    if (this.#paused || this.#needs !== null || this.#question !== null) return
    if (this.#unseen.size === 0) return
    const from = Date.now()
    for (const entry of this.#unseen) entry.from = from
    this.#unseen.clear()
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
    for (const entry of this.#entries) if (!this.#unseen.has(entry)) entry.past = true
  }

  #changed(): void {
    const waiters = this.#waiters
    this.#waiters = []
    for (const wake of waiters) wake()
    this.#onChange()
  }
}

export class Agents {
  readonly #onChange: () => void
  readonly #agents = new Map<string, Agent>()
  #nextId = 1

  constructor(onChange: () => void) {
    this.#onChange = onChange
  }

  get state(): AgentState[] {
    return [...this.#agents.values()].map((agent) => agent.state)
  }

  all(): readonly Agent[] {
    return [...this.#agents.values()]
  }

  get(id: string | null): Agent | undefined {
    return id === null ? undefined : this.#agents.get(id)
  }

  /** An agent that comes back to the same project gets its name, colour and tabs again. */
  connect(client: string, path: string): Agent {
    const home = homedir()
    const folder = path.startsWith(home) ? `~${path.slice(home.length)}` : path
    const agents = [...this.#agents.values()]
    const known = agents.findLast(
      (agent) => !agent.connected && agent.client === client && agent.folder === folder,
    )
    if (known) {
      known.greet()
      return known
    }
    const name = nameAgent(
      client,
      agents.map((agent) => agent.name),
    )
    const number = this.#nextId++
    // The first one nobody has, so a lone agent always looks the same.
    const color =
      COLORS.find((one) => agents.every((agent) => agent.color !== one)) ??
      COLORS[number % COLORS.length] ??
      COLORS[0]
    const agent = new Agent({ id: `agent-${number}`, name, folder, color, client }, this.#onChange)
    this.#agents.set(agent.id, agent)
    agent.greet()
    return agent
  }

  /** Forgets agents that left, once their goodbye was shown and none of their tabs is open. */
  prune(hasTabs: (id: string) => boolean): void {
    for (const [id, agent] of this.#agents) {
      if (!agent.connected && agent.doing === null && !hasTabs(id)) this.#agents.delete(id)
    }
  }

  /** Marks all connected agents as disconnected without disposing the registry. */
  disconnectAll(): void {
    for (const agent of this.#agents.values()) {
      if (agent.connected) agent.disconnect()
    }
  }

  dispose(): void {
    for (const agent of this.#agents.values()) agent.dispose()
    this.#agents.clear()
  }
}
