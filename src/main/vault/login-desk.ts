import {
  isAgentPrompt,
  nicknameOf,
  type AgentAction,
  type AgentPrompt,
  type LoginAnswer,
  type LoginForm,
  type LoginInfo,
  type LoginKind,
  type LoginPrompt,
} from '../../shared/logins.ts'
import type { AgentAccounts } from '../../shared/settings.ts'
import { texts } from '../language.ts'
import type { Asker, Vault } from './vault.ts'

/** After a "no", the same question is not asked again for this long. */
const NO_LASTS = 5 * 60_000
/** How long a "just this time" may wait for what it was given for, or for a retry of it. */
const ONCE_LASTS = 5 * 60_000

/** One "just this time": one sign-in, one new account or one password change. */
interface Once {
  until: number
  /** It is being used right now: a second use at the same time asks again. */
  busy: boolean
  /** The account being created with it: it serves no other. */
  account?: string
}

export interface TypedLogin {
  origin: string
  username: string
  password: string
}

export type Outcome = 'yes' | 'no' | 'waiting'
type Agent = Asker & { readonly id: string; readonly title: string }

/** Window/tab ownership hint carried by a pending login prompt or draft. */
export interface LoginPromptTarget {
  readonly tabId?: number | undefined
  readonly windowId?: number | undefined
  /** Nothing new about the site is kept on disk for a private tab. */
  readonly isPrivate?: boolean | undefined
}

/** Pending agent-initiated login/file prompt metadata for attention routing and cross-window jump. */
export interface PendingAgentLoginPrompt {
  readonly id: number
  readonly agentId: string
  readonly agentName: string
  readonly body: string
  readonly tabId: number | null
  readonly windowId: number | null
}

function hostOfOrigin(origin: string): string {
  return URL.canParse(origin) ? new URL(origin).host : origin
}

function bodyOfAgentPrompt(prompt: AgentPrompt): string {
  switch (prompt.kind) {
    case 'use':
      return texts().ask.notifyUse(prompt.name)
    case 'files':
      return texts().ask.notifyFiles(hostOfOrigin(prompt.origin))
    case 'add':
      return texts().ask.notifyAdd(prompt.name)
    case 'new':
      return texts().ask.notifyNew(hostOfOrigin(prompt.origin))
    case 'change':
      return texts().ask.notifyChange(prompt.name)
  }
}

/** Resolves a targeted prompt/draft to its owning window ID, or null if that target is gone. */
export type LoginOwnerResolver = (target: LoginPromptTarget) => number | null

export interface AnswerLoginOptions {
  readonly windowId?: number | undefined
  readonly resolveOwner?: LoginOwnerResolver | undefined
  readonly fallbackWindowId?: number | null | undefined
  readonly canAnswer?: ((target: LoginPromptTarget | undefined) => boolean) | undefined
}

/** The sites that take files from agents without asking. */
export interface FileRules {
  takesFiles: (origin: string) => boolean
  takeFiles: (origin: string) => void
}

interface PendingTargets {
  hasTabless: boolean
  readonly tabIds: Set<number>
  readonly windowIds: Set<number>
}

interface AnswerContext {
  readonly windowId: number | undefined
  readonly isActive: () => boolean
  rollback?: (() => void) | undefined
}

interface Pending {
  prompt: LoginPrompt
  key: string
  targets: PendingTargets
  cancelled: boolean
  /** Whether what was decided since then answers it. */
  covered: () => boolean
  answer: (answer: LoginAnswer, context: AnswerContext) => Promise<void>
  /** Resolves once the person decided. */
  done: Promise<void>
  finish: () => void
}

interface DraftEntry {
  form: LoginForm
  agent: Agent
  key: string
  windowId: number
  target: LoginPromptTarget | undefined
  dropped: boolean
  signal: Promise<undefined>
  wake: () => void
}

function isTablessTarget(target: LoginPromptTarget | undefined): boolean {
  return target === undefined || (target.tabId === undefined && target.windowId === undefined)
}

function addTarget(targets: PendingTargets, target: LoginPromptTarget | undefined): boolean {
  if (isTablessTarget(target) || target === undefined) {
    if (targets.hasTabless) return false
    targets.hasTabless = true
    return true
  }
  if (target.tabId !== undefined) {
    if (targets.tabIds.has(target.tabId)) return false
    targets.tabIds.add(target.tabId)
    return true
  }
  if (target.windowId !== undefined) {
    if (targets.windowIds.has(target.windowId)) return false
    targets.windowIds.add(target.windowId)
    return true
  }
  return false
}

function makeTargets(target: LoginPromptTarget | undefined): PendingTargets {
  const targets: PendingTargets = {
    hasTabless: false,
    tabIds: new Set<number>(),
    windowIds: new Set<number>(),
  }
  addTarget(targets, target)
  return targets
}

function hasAnyTarget(targets: PendingTargets): boolean {
  return targets.hasTabless || targets.tabIds.size > 0 || targets.windowIds.size > 0
}

function ownerWindowOfTargets(
  targets: PendingTargets,
  resolveOwner: LoginOwnerResolver,
  fallbackWindowId: number | null,
): number | null {
  for (const tabId of targets.tabIds) {
    const owner = resolveOwner({ tabId })
    if (owner !== null) return owner
  }
  for (const windowId of targets.windowIds) {
    const owner = resolveOwner({ windowId })
    if (owner !== null) return owner
  }
  return targets.hasTabless ? fallbackWindowId : null
}

function canAnswerTargets(
  targets: PendingTargets,
  options: AnswerLoginOptions | undefined,
): boolean {
  if (options?.resolveOwner !== undefined) {
    if (options.windowId === undefined) return false
    return (
      ownerWindowOfTargets(targets, options.resolveOwner, options.fallbackWindowId ?? null) ===
      options.windowId
    )
  }
  if (options?.canAnswer !== undefined) {
    for (const tabId of targets.tabIds) {
      if (options.canAnswer({ tabId })) return true
    }
    for (const windowId of targets.windowIds) {
      if (options.canAnswer({ windowId })) return true
    }
    if (targets.hasTabless && targets.tabIds.size === 0 && targets.windowIds.size === 0) {
      return options.canAnswer(undefined)
    }
    return false
  }
  return true
}

/** Every question about accounts, one at a time, and what the person answered. */
export class LoginDesk {
  readonly #vault: Vault
  readonly #onChange: () => void
  readonly #notify: (agent: Agent, request: string, target?: LoginPromptTarget) => void
  readonly #level: () => AgentAccounts
  readonly #fileRules: FileRules
  readonly #once = new Map<string, Once>()
  readonly #refused = new Map<string, number>()
  /** The accounts an agent created and that the site may still refuse, with that agent. */
  readonly #unproven = new Map<string, string>()
  #pending: Pending[] = []
  readonly #drafts = new Map<number, DraftEntry>()
  #nextId = 1
  #disposed = false
  readonly #disposedSignal = Promise.withResolvers<undefined>()

  constructor(
    vault: Vault,
    onChange: () => void,
    notify: (agent: Agent, request: string, target?: LoginPromptTarget) => void,
    /** What the person chose that agents need not ask for. */
    level: () => AgentAccounts,
    fileRules: FileRules,
  ) {
    this.#fileRules = fileRules
    this.#level = level
    this.#notify = notify
    this.#vault = vault
    this.#onChange = onChange
  }

  get prompt(): LoginPrompt | null {
    return this.#current?.prompt ?? null
  }

  /** The pending prompt routed to `windowId`, keeping agent questions ahead of save offers. */
  promptFor(
    windowId: number,
    resolveOwner: LoginOwnerResolver,
    fallbackWindowId: number | null,
  ): LoginPrompt | null {
    const matching = this.#pending.filter(
      (pending) =>
        ownerWindowOfTargets(pending.targets, resolveOwner, fallbackWindowId) === windowId,
    )
    const picked = matching.find(({ prompt }) => isAgentPrompt(prompt)) ?? matching[0]
    return picked?.prompt ?? null
  }

  /** True when at least one pending prompt has no tab/window binding and tracks MRU focus. */
  get hasTablessPrompt(): boolean {
    return this.#pending.some(({ targets }) => targets.hasTabless)
  }

  /** An agent waits for its answer, so it goes before an offer to save. */
  get #current(): Pending | undefined {
    return this.#pending.find(({ prompt }) => isAgentPrompt(prompt)) ?? this.#pending[0]
  }

  /** The agent that waits for the answer to the question on screen. */
  get askedBy(): string | null {
    const asked = this.#current
    return asked && 'agent' in asked.prompt ? (asked.key.split(' ')[1] ?? null) : null
  }

  /** True when `agentId` currently has any pending consent question open. */
  isWaiting(agentId: string): boolean {
    return this.#pending.some(({ prompt }) => isAgentPrompt(prompt) && prompt.agentId === agentId)
  }

  /** All pending agent-initiated prompts with their primary tab/window targets. */
  pendingAgentPrompts(): readonly PendingAgentLoginPrompt[] {
    const result: PendingAgentLoginPrompt[] = []
    for (const { prompt, targets } of this.#pending) {
      if (!isAgentPrompt(prompt)) continue
      const tabId = targets.tabIds.values().next().value ?? null
      const windowId = targets.windowIds.values().next().value ?? null
      result.push({
        id: prompt.id,
        agentId: prompt.agentId,
        agentName: prompt.agent,
        body: bodyOfAgentPrompt(prompt),
        tabId,
        windowId,
      })
    }
    return result
  }

  /** The form the person agreed to fill in for an agent. */
  get draft(): LoginForm | null {
    return this.#drafts.values().next().value?.form ?? null
  }

  /** The active account draft only for the window that owns it. */
  draftFor(windowId: number): LoginForm | null {
    return this.#drafts.get(windowId)?.form ?? null
  }

  /** True when `windowId` currently has an active agent `request_login` draft open in Settings. */
  hasDraft(windowId: number): boolean {
    return this.#drafts.has(windowId)
  }

  async answer(id: number, answer: LoginAnswer, options?: AnswerLoginOptions): Promise<boolean> {
    if (this.#isDisposed()) return false
    const asked = this.#pending.find((pending) => pending.prompt.id === id)
    if (!asked) return false
    if (!canAnswerTargets(asked.targets, options)) return false
    const isActive = (): boolean =>
      !this.#isDisposed() && !asked.cancelled && this.#pending.includes(asked)
    const context: AnswerContext = { windowId: options?.windowId, isActive }
    if (answer.type === 'no') this.#refused.set(asked.key, Date.now() + NO_LASTS)
    // Saving can fail: the question stays until it worked.
    else await asked.answer(answer, context)
    if (!isActive()) {
      context.rollback?.()
      return false
    }
    this.#close(asked)
    // "Always" also answers what others wait for on the same site.
    this.settle()
    return true
  }

  /** Whether the agent may use the account; asks the person when they have not said. */
  async allow(
    agent: Agent,
    login: LoginInfo,
    waitMs: number,
    target?: LoginPromptTarget,
  ): Promise<Outcome> {
    if (this.#isDisposed()) return 'no'
    const key = `use ${agent.id} ${login.id}`
    const covered = (): boolean => this.#may(agent, { action: 'sign-in', login })
    const allowed = (): boolean => covered() || this.#onceFor(key) !== null
    if (allowed()) return 'yes'
    const { env } = this.#vault.siteFor(login.origin)
    return this.#ask(key, allowed, waitMs, {
      target,
      covered,
      prompt: {
        kind: 'use',
        agentId: agent.id,
        agent: agent.title,
        folder: agent.folder,
        name: login.name,
        origin: login.origin,
        env,
      },
      answer: ({ type }) => this.#grant(type, key, login.origin, 'sign-in', target),
      notify: () => {
        this.#notify(agent, texts().ask.notifyUse(login.name), target)
      },
    })
  }

  /**
   * Starts one sign-in, and returns what ends it: complete once the site has what it needed, or not,
   * so that trying again does not ask again. Null when the permission is gone or in use.
   */
  startSignIn(agent: Agent, login: LoginInfo): ((isComplete: boolean) => void) | null {
    if (this.#isDisposed()) return null
    if (this.#may(agent, { action: 'sign-in', login })) return () => undefined
    const key = `use ${agent.id} ${login.id}`
    const once = this.#onceFor(key)
    if (!once || once.busy) return null
    once.busy = true
    return (isComplete) => {
      if (this.#once.get(key) !== once) return
      if (isComplete) this.#once.delete(key)
      else once.busy = false
    }
  }

  /** Whether the agent may create accounts on that site, with passwords the browser makes up. */
  async allowNew(
    agent: Agent,
    { origin: page, name, username }: { origin: string; name: string; username: string },
    waitMs: number,
    target?: LoginPromptTarget,
  ): Promise<Outcome> {
    if (this.#isDisposed()) return 'no'
    const origin = this.#vault.homeOf(page)
    const key = `new ${agent.id} ${origin}`
    const covered = (): boolean => this.#may(agent, { action: 'create', origin })
    const allowed = (): boolean => {
      if (covered()) return true
      const once = this.#onceFor(key)
      if (!once) return false
      const named = this.#vault
        .list(origin)
        .find((login) => login.name.toLowerCase() === name.toLowerCase())
      return once.account === undefined || once.account === named?.id
    }
    if (allowed()) return 'yes'
    return this.#ask(key, allowed, waitMs, {
      target,
      covered,
      prompt: {
        kind: 'new',
        agentId: agent.id,
        agent: agent.title,
        folder: agent.folder,
        name,
        username,
        origin,
      },
      answer: ({ type }) => this.#grant(type, key, origin, 'create', target),
      notify: () => {
        this.#notify(agent, texts().ask.notifyNew(new URL(origin).host), target)
      },
    })
  }

  /** Whether the agent may change its password: asked every time for an account of the person. */
  async allowChange(
    agent: Agent,
    login: LoginInfo,
    waitMs: number,
    target?: LoginPromptTarget,
  ): Promise<Outcome> {
    if (this.#isDisposed()) return 'no'
    if (login.byAgent) return this.allow(agent, login, waitMs, target)
    const key = `change ${agent.id} ${login.id}`
    const allowed = (): boolean => this.#onceFor(key) !== null
    if (allowed()) return 'yes'
    const { env } = this.#vault.siteFor(login.origin)
    const { name, origin } = login
    return this.#ask(key, allowed, waitMs, {
      target,
      covered: () => false,
      prompt: {
        kind: 'change',
        agentId: agent.id,
        agent: agent.title,
        folder: agent.folder,
        name,
        origin,
        env,
      },
      answer: () => {
        this.#allowOnce(key)
        return Promise.resolve()
      },
      notify: () => {
        this.#notify(agent, texts().ask.notifyChange(name), target)
      },
    })
  }

  /**
   * Keeps an account the agent is creating, before the site gets its password. Null when it may not:
   * a "just this time" makes one account.
   */
  async create(agent: Agent, form: LoginForm): Promise<LoginInfo | null> {
    if (this.#isDisposed()) throw new Error('LoginDesk is disposed')
    const origin = this.#vault.homeOf(form.origin)
    let once: Once | null = null
    if (!this.#may(agent, { action: 'create', origin })) {
      once = this.#onceFor(`new ${agent.id} ${origin}`)
      const isFree = once?.account === undefined || once.account === form.id
      if (!once || once.busy || !isFree) return null
      once.busy = true
    }
    let login: LoginInfo
    try {
      login = await this.#vault.save(form, true)
      if (once) once.account = login.id
    } finally {
      if (once) once.busy = false
    }
    if (this.#isDisposed()) return login
    this.#unproven.set(login.id, agent.id)
    await this.#vault.allow(login.id, agent)
    return login
  }

  /** Whether the agent created it just now, and the site may not have it. */
  isUnproven(agent: Agent, id: string): boolean {
    return this.#unproven.get(id) === agent.id
  }

  /** The site took the password that was waiting, or did not. */
  async settlePassword(agent: Agent, login: LoginInfo, accepted: boolean): Promise<void> {
    if (this.#isDisposed()) return
    if (!accepted && this.isUnproven(agent, login.id)) await this.#vault.remove(login.id)
    else if (login.isChanging) await this.#vault.settleNext(login.id, accepted)
    if (this.#isDisposed()) return
    this.#unproven.delete(login.id)
    const key = `new ${agent.id} ${login.origin}`
    const once = this.#once.get(key)
    // An account the site refused was not created: the same yes serves the next try.
    if (once?.account === login.id) {
      if (accepted) this.#once.delete(key)
      else delete once.account
    }
    this.#once.delete(`change ${agent.id} ${login.id}`)
    // Changing the password of an account it created is the use it was allowed.
    if (login.isChanging) this.#once.delete(`use ${agent.id} ${login.id}`)
    this.#onChange()
  }

  /** Takes away the questions that the person has answered for good. */
  settle(): void {
    if (this.#isDisposed()) return
    for (const pending of this.#pending.filter(({ covered }) => covered())) {
      this.#close(pending)
    }
  }

  /** The person said that agents need not ask to send files to this site. */
  maySend(origin: string): boolean {
    if (this.#isDisposed()) return false
    return this.#fileRules.takesFiles(origin)
  }

  /** Whether the agent may give these files to the site: this time, or always on that site. */
  async allowFiles(
    agent: Agent,
    { origin, paths }: { origin: string; paths: string[] },
    waitMs: number,
    target?: LoginPromptTarget,
  ): Promise<Outcome> {
    if (this.#isDisposed()) return 'no'
    if (this.maySend(origin)) return 'yes'
    const key = `files ${agent.id} ${origin} ${JSON.stringify(paths)}`
    const allowed = (): boolean => this.#onceFor(key) !== null || this.maySend(origin)
    const outcome = await this.#ask(key, allowed, waitMs, {
      target,
      covered: () => this.maySend(origin),
      prompt: { kind: 'files', agentId: agent.id, agent: agent.title, origin, paths },
      answer: ({ type }) => {
        if (this.#isDisposed()) return Promise.resolve()
        if (type === 'always') this.#fileRules.takeFiles(origin)
        else this.#allowOnce(key)
        return Promise.resolve()
      },
      notify: () => {
        this.#notify(agent, texts().ask.notifyFiles(new URL(origin).host), target)
      },
    })
    this.#once.delete(key)
    return outcome
  }

  /** Asks the person to add an account that an agent needs. */
  async request(
    agent: Agent,
    wanted: LoginForm,
    waitMs: number,
    target?: LoginPromptTarget,
  ): Promise<Outcome> {
    if (this.#isDisposed()) return 'no'
    const form = { ...wanted, origin: this.#vault.homeOf(wanted.origin) }
    const key = `add ${agent.id} ${form.origin} ${form.name.toLowerCase()}`
    const added = (): boolean =>
      this.#vault
        .list(form.origin)
        .some((login) => login.name.toLowerCase() === form.name.toLowerCase())
    if (added()) return 'yes'
    const existingDraft = this.#draftByKey(key)
    if (existingDraft) {
      return this.#until(
        added,
        waitMs,
        () => existingDraft.dropped || this.#isRefused(key),
        existingDraft.signal,
      )
    }
    return this.#ask(key, added, waitMs, {
      target,
      covered: () => false,
      prompt: {
        kind: 'add',
        agentId: agent.id,
        agent: agent.title,
        name: form.name,
        username: form.username,
        origin: form.origin,
      },
      answer: async (answer, context) => {
        if (this.#isDisposed() || !context.isActive()) return
        if (answer.type !== 'fill') {
          const draftWindowId = context.windowId ?? target?.windowId ?? 0
          const previous = this.#drafts.get(draftWindowId)
          if (previous) {
            this.#drafts.delete(draftWindowId)
            previous.dropped = true
            previous.wake()
          }
          const { promise, resolve } = Promise.withResolvers<undefined>()
          const draft: DraftEntry = {
            form,
            agent,
            key,
            windowId: draftWindowId,
            target,
            dropped: false,
            signal: promise,
            wake: () => {
              resolve(undefined)
            },
          }
          this.#drafts.set(draftWindowId, draft)
          context.rollback = () => {
            if (this.#drafts.get(draftWindowId) === draft) this.#cancelDraft(draftWindowId)
          }
          return
        }
        const { username, password, allowAgents } = answer
        const login = await this.#vault.save({ ...form, username, password })
        if (this.#isDisposed() || !context.isActive()) return
        await this.#letSignIn(agent, login, allowAgents, target)
      },
      notify: () => {
        this.#notify(agent, texts().ask.notifyAdd(form.name), target)
      },
    })
  }

  async save(
    form: LoginForm,
    /** Every agent may go on signing in on that site, not only the one that asked, this time. */
    allowAgents: boolean,
    options?: { readonly consumeDraft?: boolean; readonly windowId?: number },
  ): Promise<boolean> {
    if (this.#isDisposed()) return false
    const consumeDraft = options?.consumeDraft !== false
    const draft = consumeDraft ? (this.#drafts.get(options?.windowId ?? 0) ?? null) : null
    const before = this.#vault.list().find(({ id }) => id === form.id)
    const login = await this.#vault.save(form)
    if (this.#isDisposed()) return false
    // With another username it is another account, for which nobody has said yes.
    if (before && before.username !== login.username) this.#endNow(login.id)
    let consumed = false
    if (draft !== null && this.#drafts.get(draft.windowId) === draft && !draft.dropped) {
      this.#drafts.delete(draft.windowId)
      consumed = true
      if (login.origin === draft.form.origin) {
        try {
          await this.#letSignIn(draft.agent, login, allowAgents, draft.target)
        } catch (error) {
          draft.dropped = true
          draft.wake()
          this.#onChange()
          throw error
        }
        if (this.#isDisposed()) return false
      } else {
        draft.dropped = true
      }
      draft.wake()
    }
    this.settle()
    this.#onChange()
    return consumed
  }

  dropDraft(options?: { readonly windowId?: number }): void {
    if (this.#isDisposed() || this.#drafts.size === 0) return
    if (options?.windowId !== undefined) {
      const draft = this.#drafts.get(options.windowId)
      if (!draft) return
      this.#drafts.delete(options.windowId)
      draft.dropped = true
      this.#refused.set(draft.key, Date.now() + NO_LASTS)
      draft.wake()
      this.#onChange()
      return
    }
    const drafts = [...this.#drafts.values()]
    this.#drafts.clear()
    for (const draft of drafts) {
      draft.dropped = true
      this.#refused.set(draft.key, Date.now() + NO_LASTS)
      draft.wake()
    }
    this.#onChange()
  }

  /** Drops any page-bound pending prompts or unbound draft owned by `tabId`. */
  dropForTab(tabId: number): void {
    if (this.#disposed) return
    let changed = false
    for (const pending of [...this.#pending]) {
      if (!pending.targets.tabIds.delete(tabId)) continue
      if (!hasAnyTarget(pending.targets)) this.#cancel(pending)
      else changed = true
    }
    for (const [winId, draft] of [...this.#drafts]) {
      if (winId === 0 && draft.target?.tabId === tabId) this.#cancelDraft(winId)
    }
    if (changed && !this.#isDisposed()) this.#onChange()
  }

  /** Drops any pending prompts or draft bound to `windowId` or to tabs matched by `ownsTab`. */
  dropForWindow(windowId: number, ownsTab: (tabId: number) => boolean): void {
    if (this.#disposed) return
    let changed = false
    for (const pending of [...this.#pending]) {
      let removed = pending.targets.windowIds.delete(windowId)
      for (const tabId of [...pending.targets.tabIds]) {
        if (ownsTab(tabId)) {
          pending.targets.tabIds.delete(tabId)
          removed = true
        }
      }
      if (!removed) continue
      if (!hasAnyTarget(pending.targets)) this.#cancel(pending)
      else changed = true
    }
    for (const [winId, draft] of [...this.#drafts]) {
      if (
        winId === windowId ||
        (winId === 0 &&
          draft.target !== undefined &&
          (draft.target.tabId !== undefined
            ? ownsTab(draft.target.tabId)
            : draft.target.windowId === windowId))
      ) {
        this.#cancelDraft(winId)
      }
    }
    if (changed && !this.#isDisposed()) this.#onChange()
  }

  /** The person signed in by hand: offers to keep the account. */
  offer({ origin: page, username, password }: TypedLogin, target?: LoginPromptTarget): void {
    if (this.#isDisposed()) return
    const origin = this.#vault.homeOf(page)
    const kind: LoginKind = password === '' ? 'email' : 'password'
    const accounts = this.#vault.list(origin)
    const known = accounts.filter((login) => login.username === username)
    // Without a username, the password tells whether it is one of the accounts of the site.
    const same = (username === '' ? accounts : known).some(
      (login) => kind === 'email' || this.#vault.reveal(login.id).password === password,
    )
    const key = `save ${origin} ${username}`
    // A password that follows the email in the next step completes the same question.
    const asked = this.#pending.find((pending) => pending.key === key)
    if (asked) this.#close(asked)
    if (same || this.#isRefused(key)) return
    const [login] = known
    if (login) {
      this.#add(
        key,
        { kind: 'update', origin, username, name: login.name },
        () => this.#vault.setPassword(login.id, password),
        target,
      )
      return
    }
    this.#add(
      key,
      { kind: 'save', origin, username, hasPassword: password !== '' },
      async (answer) => {
        if (answer.type !== 'save') return
        // The page may not have said who signed in, or said it wrong: the person's word counts.
        const typed = answer.username.trim()
        const owner = this.#vault.list(origin).find((account) => account.username === typed)
        if (owner && kind === 'password') await this.#vault.setPassword(owner.id, password)
        if (owner) return
        const name = answer.name.trim() || this.#freeName(origin, nicknameOf(typed, origin))
        await this.#vault.save({ origin, name, username: typed, kind, password, code: '' })
      },
      target,
    )
  }

  /** Also ends the "just this time" it covered, or the agent would go on with it. */
  async removePermission(id: string): Promise<void> {
    if (this.#isDisposed()) return
    const removed = this.#vault.permissions().find((permission) => permission.id === id)
    await this.#vault.removePermission(id)
    if (!removed) return
    const { origin, account } = removed
    const ids = account ? [account.id] : this.#vault.list(origin).map((login) => login.id)
    for (const login of ids) this.#endNow(login)
    this.#endNow(origin)
    this.#onChange()
  }

  #endNow(subject: string): void {
    for (const key of this.#once.keys()) {
      if (key.endsWith(` ${subject}`)) this.#once.delete(key)
    }
  }

  /** The one place that says what an agent may do without being asked. */
  #may(
    agent: Agent,
    deed: { action: 'sign-in'; login: LoginInfo } | { action: 'create'; origin: string },
  ): boolean {
    const level = this.#level()
    if (deed.action === 'create') {
      const { origin } = deed
      return (
        level === 'create' ||
        this.#vault.isSiteAllowed(origin, 'create') ||
        this.#vault.mayAdd(origin, agent)
      )
    }
    const { id, origin, byAgent } = deed.login
    return (
      level !== 'ask' ||
      this.#vault.isSiteAllowed(origin, 'sign-in') ||
      (byAgent && this.#vault.isSiteAllowed(origin, 'create')) ||
      this.#vault.isAllowed(id, agent)
    )
  }

  #onceFor(key: string): Once | null {
    const once = this.#once.get(key)
    if (!once) return null
    if (once.busy || once.until > Date.now()) return once
    this.#once.delete(key)
    return null
  }

  #allowOnce(key: string): void {
    if (this.#isDisposed()) return
    this.#once.set(key, { until: Date.now() + ONCE_LASTS, busy: false })
  }

  /** What "just this time" or "always on this site" gives. */
  async #grant(
    type: LoginAnswer['type'],
    key: string,
    origin: string,
    action: AgentAction,
    target: LoginPromptTarget | undefined,
  ): Promise<void> {
    if (type === 'always' && target?.isPrivate !== true) {
      await this.#vault.allowSite(origin, action)
    } else this.#allowOnce(key)
  }

  /** For the account the person saved because an agent asked for it. */
  #letSignIn(
    agent: Agent,
    login: LoginInfo,
    allowAgents: boolean,
    target: LoginPromptTarget | undefined,
  ): Promise<void> {
    return this.#grant(
      allowAgents ? 'always' : 'now',
      `use ${agent.id} ${login.id}`,
      login.origin,
      'sign-in',
      target,
    )
  }

  /** "For now" ends when the agent leaves, and so do its questions and active drafts. */
  forget(agentId: string): void {
    if (this.#isDisposed()) return
    for (const key of this.#once.keys()) {
      if (key.split(' ')[1] === agentId) this.#once.delete(key)
    }
    for (const [id, agent] of this.#unproven) if (agent === agentId) this.#unproven.delete(id)
    for (const pending of this.#pending.filter(({ key }) => key.split(' ')[1] === agentId)) {
      this.#cancel(pending)
    }
    for (const [winId, draft] of [...this.#drafts]) {
      if (draft.agent.id === agentId) this.#cancelDraft(winId)
    }
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    const pending = this.#pending
    this.#pending = []
    const drafts = [...this.#drafts.values()]
    this.#drafts.clear()
    this.#once.clear()
    this.#unproven.clear()
    this.#refused.clear()
    for (const draft of drafts) {
      draft.dropped = true
      draft.wake()
    }
    for (const item of pending) {
      item.cancelled = true
      item.finish()
    }
    this.#disposedSignal.resolve(undefined)
  }

  #isDisposed(): boolean {
    return this.#disposed
  }

  #freeName(origin: string, base: string): string {
    const taken = this.#vault.list(origin).map((login) => login.name)
    let name = base
    for (let count = 2; taken.includes(name); count++) name = `${base}-${count}`
    return name
  }

  #isRefused(key: string): boolean {
    return (this.#refused.get(key) ?? 0) > Date.now()
  }

  async #ask(
    key: string,
    met: () => boolean,
    waitMs: number,
    { prompt, answer, notify, target, covered }: Ask,
  ): Promise<Outcome> {
    if (this.#isDisposed() || this.#isRefused(key)) return 'no'
    let asked = this.#pending.find((pending) => pending.key === key)
    if (!asked) {
      asked = this.#add(key, prompt, answer, target, covered)
      notify()
    } else if (addTarget(asked.targets, target)) {
      this.#onChange()
    }
    const deadline = Date.now() + waitMs
    await within(asked.done, waitMs)
    if (this.#isDisposed() || asked.cancelled || this.#isRefused(key)) return 'no'
    const activeDraft = this.#draftByKey(key)
    return this.#until(
      met,
      Math.max(0, deadline - Date.now()),
      () => this.#isRefused(key) || (activeDraft !== null && activeDraft.dropped),
      activeDraft?.signal,
    )
  }

  async #until(
    met: () => boolean,
    waitMs: number,
    stopped: () => boolean = () => false,
    wakeSignal?: Promise<undefined>,
  ): Promise<Outcome> {
    if (this.#isDisposed() || stopped()) return 'no'
    const deadline = Date.now() + waitMs
    const signal =
      wakeSignal !== undefined
        ? Promise.race([this.#disposedSignal.promise, wakeSignal])
        : this.#disposedSignal.promise
    while (!this.#isDisposed() && !stopped() && !met()) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) return 'waiting'
      await within(signal, Math.min(200, remaining))
    }
    return this.#isDisposed() || stopped() ? 'no' : 'yes'
  }

  #add(
    key: string,
    prompt: Question,
    answer: (answer: LoginAnswer, context: AnswerContext) => Promise<void>,
    target?: LoginPromptTarget,
    covered: () => boolean = () => false,
  ): Pending {
    const { promise, resolve } = Promise.withResolvers<undefined>()
    const pending: Pending = {
      key,
      targets: makeTargets(target),
      cancelled: false,
      covered,
      answer,
      prompt: { ...prompt, id: this.#nextId++ },
      done: promise,
      finish: () => {
        resolve(undefined)
      },
    }
    this.#pending.push(pending)
    this.#onChange()
    return pending
  }

  #draftByKey(key: string): DraftEntry | null {
    for (const draft of this.#drafts.values()) {
      if (draft.key === key) return draft
    }
    return null
  }

  #cancel(pending: Pending): void {
    if (this.#isDisposed()) return
    pending.cancelled = true
    this.#close(pending)
  }

  #cancelDraft(windowId: number): void {
    if (this.#isDisposed()) return
    const draft = this.#drafts.get(windowId)
    if (!draft) return
    this.#drafts.delete(windowId)
    draft.dropped = true
    draft.wake()
    this.#onChange()
  }

  #close(pending: Pending): void {
    if (this.#isDisposed()) return
    this.#pending = this.#pending.filter((other) => other !== pending)
    pending.finish()
    this.#onChange()
  }
}

interface Ask {
  prompt: Question
  answer: (answer: LoginAnswer, context: AnswerContext) => Promise<void>
  notify: () => void
  covered: () => boolean
  target?: LoginPromptTarget | undefined
}
type WithoutId<Prompt> = Prompt extends unknown ? Omit<Prompt, 'id'> : never
type Question = WithoutId<LoginPrompt>

async function within(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  const tooLate = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms)
  })
  await Promise.race([promise, tooLate])
  clearTimeout(timer)
}
