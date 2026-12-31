import {
  isAgentPrompt,
  nicknameOf,
  type LoginAnswer,
  type LoginForm,
  type LoginInfo,
  type LoginKind,
  type LoginPrompt,
} from '../../shared/logins.ts'
import { texts } from '../language.ts'
import type { Asker, Vault } from './vault.ts'

/** After a "no", the same question is not asked again for this long. */
const NO_LASTS = 5 * 60_000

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
}

/** Resolves a targeted prompt/draft to its owning window ID, or null if that target is gone. */
export type LoginOwnerResolver = (target: LoginPromptTarget) => number | null

export interface AnswerLoginOptions {
  readonly windowId?: number | undefined
  readonly canAnswer?: ((target: LoginPromptTarget | undefined) => boolean) | undefined
}

/** The sites that take files from agents without asking. */
export interface FileRules {
  takesFiles: (origin: string) => boolean
  takeFiles: (origin: string) => void
}

interface Pending {
  prompt: LoginPrompt
  key: string
  target: LoginPromptTarget | undefined
  cancelled: boolean
  answer: (answer: LoginAnswer, windowId?: number) => Promise<void>
  /** Resolves once the person decided. */
  done: Promise<void>
  finish: () => void
}

interface Draft {
  form: LoginForm
  agent: Agent
  key: string
  windowId: number | undefined
  target: LoginPromptTarget | undefined
  dropped: boolean
  signal: Promise<undefined>
  wake: () => void
}

function isTablessTarget(target: LoginPromptTarget | undefined): boolean {
  return target === undefined || (target.tabId === undefined && target.windowId === undefined)
}

function ownerWindowOf(
  target: LoginPromptTarget | undefined,
  resolveOwner: LoginOwnerResolver,
  fallbackWindowId: number | null,
): number | null {
  if (isTablessTarget(target) || target === undefined) return fallbackWindowId
  return resolveOwner(target)
}

/** Every question about accounts, one at a time, and what the person answered. */
export class LoginDesk {
  readonly #vault: Vault
  readonly #onChange: () => void
  readonly #notify: (agent: Agent, request: string, target?: LoginPromptTarget) => void
  readonly #allowsAll: () => boolean
  readonly #fileRules: FileRules
  readonly #now = new Set<string>()
  readonly #refused = new Map<string, number>()
  /** Where an agent may go on creating accounts, for the ones it creates to say so. */
  readonly #addsAlways = new Set<string>()
  /** The accounts an agent created and that the site may still refuse, with that agent. */
  readonly #unproven = new Map<string, string>()
  #pending: Pending[] = []
  #draft: Draft | null = null
  #nextId = 1
  #disposed = false
  readonly #disposedSignal = Promise.withResolvers<undefined>()

  constructor(
    vault: Vault,
    onChange: () => void,
    notify: (agent: Agent, request: string, target?: LoginPromptTarget) => void,
    /** The person chose that agents need not ask to use any account. */
    allowsAll: () => boolean,
    fileRules: FileRules,
  ) {
    this.#fileRules = fileRules
    this.#allowsAll = allowsAll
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
      (pending) => ownerWindowOf(pending.target, resolveOwner, fallbackWindowId) === windowId,
    )
    const picked = matching.find(({ prompt }) => isAgentPrompt(prompt)) ?? matching[0]
    return picked?.prompt ?? null
  }

  /** True when at least one pending prompt has no tab/window binding and tracks MRU focus. */
  get hasTablessPrompt(): boolean {
    return this.#pending.some(({ target }) => isTablessTarget(target))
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

  /** The form the person agreed to fill in for an agent. */
  get draft(): LoginForm | null {
    return this.#draft?.form ?? null
  }

  /** The active account draft only for the window that owns it. */
  draftFor(
    windowId: number,
    resolveOwner: LoginOwnerResolver,
    fallbackWindowId: number | null,
  ): LoginForm | null {
    if (!this.#draft) return null
    const owner =
      this.#draft.windowId !== undefined
        ? this.#draft.windowId
        : ownerWindowOf(this.#draft.target, resolveOwner, fallbackWindowId)
    return owner === windowId ? this.#draft.form : null
  }

  async answer(id: number, answer: LoginAnswer, options?: AnswerLoginOptions): Promise<boolean> {
    if (this.#isDisposed()) return false
    const asked = this.#pending.find((pending) => pending.prompt.id === id)
    if (!asked) return false
    if (options?.canAnswer !== undefined && !options.canAnswer(asked.target)) return false
    if (answer.type === 'no') this.#refused.set(asked.key, Date.now() + NO_LASTS)
    // Saving can fail: the question stays until it worked.
    else await asked.answer(answer, options?.windowId)
    if (this.#isDisposed()) return false
    this.#close(asked)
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
    const allowed = (): boolean =>
      this.#allowsAll() || this.#now.has(key) || this.#vault.isAllowed(login.id, agent)
    if (allowed()) return 'yes'
    const { env } = this.#vault.siteFor(login.origin)
    return this.#ask(key, allowed, waitMs, {
      target,
      prompt: {
        kind: 'use',
        agentId: agent.id,
        agent: agent.title,
        folder: agent.folder,
        name: login.name,
        origin: login.origin,
        env,
      },
      answer: async ({ type }) => {
        if (type === 'always') await this.#vault.allow(login.id, agent)
        else if (!this.#isDisposed()) this.#now.add(key)
      },
      notify: () => {
        this.#notify(agent, texts().ask.notifyUse(login.name), target)
      },
    })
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
    const allowed = (): boolean =>
      this.#allowsAll() || this.#now.has(key) || this.#vault.mayAdd(origin, agent)
    if (allowed()) return 'yes'
    return this.#ask(key, allowed, waitMs, {
      target,
      prompt: {
        kind: 'new',
        agentId: agent.id,
        agent: agent.title,
        folder: agent.folder,
        name,
        username,
        origin,
      },
      answer: ({ type }) => {
        if (!this.#isDisposed()) {
          this.#now.add(key)
          if (type === 'always') this.#addsAlways.add(key)
        }
        return Promise.resolve()
      },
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
    if (this.#now.has(key)) return 'yes'
    const { env } = this.#vault.siteFor(login.origin)
    const { name, origin } = login
    return this.#ask(key, () => this.#now.has(key), waitMs, {
      target,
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
        if (!this.#isDisposed()) this.#now.add(key)
        return Promise.resolve()
      },
      notify: () => {
        this.#notify(agent, texts().ask.notifyChange(name), target)
      },
    })
  }

  /** Keeps an account the agent is creating, before the site gets its password. */
  async create(agent: Agent, form: LoginForm): Promise<LoginInfo> {
    if (this.#isDisposed()) throw new Error('LoginDesk is disposed')
    const login = await this.#vault.save(form, true)
    if (this.#isDisposed()) return login
    this.#unproven.set(login.id, agent.id)
    const always = this.#addsAlways.has(`new ${agent.id} ${login.origin}`)
    await this.#vault.allow(login.id, agent, always)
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
    this.#now.delete(`change ${agent.id} ${login.id}`)
    this.#onChange()
  }

  /** Takes away the questions that the person has answered for good. */
  settle(): void {
    if (this.#isDisposed()) return
    const settled = this.#pending.filter(({ prompt: { kind, origin } }) => {
      if (kind === 'files') return this.maySend(origin)
      return this.#allowsAll() && (kind === 'use' || kind === 'new')
    })
    for (const pending of settled) {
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
    const allowed = (): boolean => this.#now.has(key) || this.maySend(origin)
    const outcome = await this.#ask(key, allowed, waitMs, {
      target,
      prompt: { kind: 'files', agentId: agent.id, agent: agent.title, origin, paths },
      answer: ({ type }) => {
        if (this.#isDisposed()) return Promise.resolve()
        if (type === 'always') {
          this.#fileRules.takeFiles(origin)
          this.settle()
        } else this.#now.add(key)
        return Promise.resolve()
      },
      notify: () => {
        this.#notify(agent, texts().ask.notifyFiles(new URL(origin).host), target)
      },
    })
    this.#now.delete(key)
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
    if (this.#draft?.key === key) {
      const existingDraft = this.#draft
      return this.#until(
        added,
        waitMs,
        () => existingDraft.dropped || this.#isRefused(key),
        existingDraft.signal,
      )
    }
    return this.#ask(key, added, waitMs, {
      target,
      prompt: {
        kind: 'add',
        agentId: agent.id,
        agent: agent.title,
        name: form.name,
        username: form.username,
        origin: form.origin,
      },
      answer: async (answer, windowId) => {
        if (this.#isDisposed()) return
        if (answer.type !== 'fill') {
          if (this.#draft) {
            const previous = this.#draft
            this.#draft = null
            previous.dropped = true
            previous.wake()
          }
          const { promise, resolve } = Promise.withResolvers<undefined>()
          this.#draft = {
            form,
            agent,
            key,
            windowId,
            target,
            dropped: false,
            signal: promise,
            wake: () => {
              resolve(undefined)
            },
          }
          return
        }
        const { username, password } = answer
        const login = await this.#vault.save({ ...form, username, password })
        if (this.#isDisposed()) return
        await this.#vault.allow(login.id, agent)
      },
      notify: () => {
        this.#notify(agent, texts().ask.notifyAdd(form.name), target)
      },
    })
  }

  async save(
    form: LoginForm,
    allowAgent: boolean,
    options?: { readonly consumeDraft?: boolean },
  ): Promise<void> {
    if (this.#isDisposed()) return
    const before = this.#vault.list().find(({ id }) => id === form.id)
    const login = await this.#vault.save(form)
    if (this.#isDisposed()) return
    // With another username it is another account, for which nobody has said yes.
    if (before && before.username !== login.username) this.#endNow(login.id)
    const consumeDraft = options?.consumeDraft !== false
    if (consumeDraft && this.#draft && allowAgent && login.origin === this.#draft.form.origin) {
      await this.#vault.allow(login.id, this.#draft.agent)
      if (this.#isDisposed()) return
    }
    if (consumeDraft && this.#draft) {
      const savedDraft = this.#draft
      this.#draft = null
      savedDraft.wake()
    }
    this.#onChange()
  }

  dropDraft(): void {
    if (this.#isDisposed() || !this.#draft) return
    const draft = this.#draft
    this.#draft = null
    draft.dropped = true
    this.#refused.set(draft.key, Date.now() + NO_LASTS)
    draft.wake()
    this.#onChange()
  }

  /** Drops any page-bound pending prompts or draft owned by `tabId`. */
  dropForTab(tabId: number): void {
    if (this.#disposed) return
    const targets = this.#pending.filter((pending) => pending.target?.tabId === tabId)
    for (const pending of targets) this.#cancel(pending)
    if (
      this.#draft !== null &&
      this.#draft.windowId === undefined &&
      this.#draft.target?.tabId === tabId
    ) {
      this.#cancelDraft()
    }
  }

  /** Drops any pending prompts or draft bound to `windowId` or to tabs matched by `ownsTab`. */
  dropForWindow(windowId: number, ownsTab: (tabId: number) => boolean): void {
    if (this.#disposed) return
    const matches = (target: LoginPromptTarget | undefined): boolean => {
      if (!target) return false
      if (target.tabId !== undefined) return ownsTab(target.tabId)
      return target.windowId === windowId
    }
    const targets = this.#pending.filter((pending) => matches(pending.target))
    for (const pending of targets) this.#cancel(pending)
    if (
      this.#draft !== null &&
      (this.#draft.windowId === windowId ||
        (this.#draft.windowId === undefined && matches(this.#draft.target)))
    ) {
      this.#cancelDraft()
    }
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

  /** Also ends what was allowed "for now" on the account, or the agent would go on using it. */
  async revoke(id: string, agent: string): Promise<void> {
    if (this.#isDisposed()) return
    await this.#vault.revoke(id, agent)
    this.#endNow(id)
  }

  #endNow(id: string): void {
    for (const key of this.#now) if (key.endsWith(` ${id}`)) this.#now.delete(key)
  }

  /** "For now" ends when the agent leaves, and so do its questions. */
  forget(agentId: string): void {
    if (this.#isDisposed()) return
    for (const keys of [this.#now, this.#addsAlways]) {
      for (const key of keys) if (key.split(' ')[1] === agentId) keys.delete(key)
    }
    for (const [id, agent] of this.#unproven) if (agent === agentId) this.#unproven.delete(id)
    for (const pending of this.#pending.filter(({ key }) => key.split(' ')[1] === agentId)) {
      this.#cancel(pending)
    }
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    const pending = this.#pending
    this.#pending = []
    const draft = this.#draft
    this.#draft = null
    this.#now.clear()
    this.#addsAlways.clear()
    this.#unproven.clear()
    this.#refused.clear()
    if (draft) {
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
    { prompt, answer, notify, target }: Ask,
  ): Promise<Outcome> {
    if (this.#isDisposed() || this.#isRefused(key)) return 'no'
    let asked = this.#pending.find((pending) => pending.key === key)
    if (!asked) {
      asked = this.#add(key, prompt, answer, target)
      notify()
    } else if (
      target !== undefined &&
      !isTablessTarget(target) &&
      (asked.target?.tabId !== target.tabId || asked.target?.windowId !== target.windowId)
    ) {
      asked.target = target
      this.#onChange()
    }
    const deadline = Date.now() + waitMs
    await within(asked.done, waitMs)
    if (this.#isDisposed() || asked.cancelled || this.#isRefused(key)) return 'no'
    const activeDraft = this.#draft?.key === key ? this.#draft : null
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
    answer: (answer: LoginAnswer, windowId?: number) => Promise<void>,
    target?: LoginPromptTarget,
  ): Pending {
    const { promise, resolve } = Promise.withResolvers<undefined>()
    const pending: Pending = {
      key,
      target,
      cancelled: false,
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

  #cancel(pending: Pending): void {
    if (this.#isDisposed()) return
    pending.cancelled = true
    this.#close(pending)
  }

  #cancelDraft(): void {
    if (this.#isDisposed() || !this.#draft) return
    const draft = this.#draft
    this.#draft = null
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
  answer: (answer: LoginAnswer, windowId?: number) => Promise<void>
  notify: () => void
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
