import type {
  LoginAnswer,
  LoginForm,
  LoginInfo,
  LoginKind,
  LoginPrompt,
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

type Outcome = 'yes' | 'no' | 'waiting'
type Agent = Asker & { readonly id: string }

interface Pending {
  prompt: LoginPrompt
  key: string
  answer: (answer: LoginAnswer) => Promise<void>
  /** Resolves once the person decided. */
  done: Promise<void>
  finish: () => void
}

/** Every question about accounts, one at a time, and what the person answered. */
export class LoginDesk {
  readonly #vault: Vault
  readonly #onChange: () => void
  readonly #notify: (agent: Agent, request: string) => void
  readonly #allowsAll: () => boolean
  readonly #now = new Set<string>()
  readonly #refused = new Map<string, number>()
  #pending: Pending[] = []
  #draft: { form: LoginForm; agent: Agent; key: string } | null = null
  #nextId = 1

  constructor(
    vault: Vault,
    onChange: () => void,
    notify: (agent: Agent, request: string) => void,
    /** The person chose that agents need not ask to use any account. */
    allowsAll: () => boolean,
  ) {
    this.#allowsAll = allowsAll
    this.#notify = notify
    this.#vault = vault
    this.#onChange = onChange
  }

  get prompt(): LoginPrompt | null {
    return this.#pending[0]?.prompt ?? null
  }

  /** The agent that waits for the answer to the question on screen. */
  get askedBy(): string | null {
    const asked = this.#pending[0]
    return asked && 'agent' in asked.prompt ? (asked.key.split(' ')[1] ?? null) : null
  }

  /** The form the person agreed to fill in for an agent. */
  get draft(): LoginForm | null {
    return this.#draft?.form ?? null
  }

  async answer(id: number, answer: LoginAnswer): Promise<void> {
    const asked = this.#pending.find((pending) => pending.prompt.id === id)
    if (!asked) return
    if (answer.type === 'no') this.#refused.set(asked.key, Date.now() + NO_LASTS)
    // Saving can fail: the question stays until it worked.
    else await asked.answer(answer)
    this.#close(asked)
  }

  /** Whether the agent may use the account; asks the person when they have not said. */
  async allow(agent: Agent, login: LoginInfo, waitMs: number): Promise<Outcome> {
    const key = `use ${agent.id} ${login.id}`
    const allowed = (): boolean =>
      this.#allowsAll() || this.#now.has(key) || this.#vault.isAllowed(login.id, agent)
    if (allowed()) return 'yes'
    const { env } = this.#vault.siteFor(login.origin)
    return this.#ask(key, allowed, waitMs, {
      prompt: {
        kind: 'use',
        agent: agent.name,
        folder: agent.folder,
        name: login.name,
        origin: login.origin,
        env,
      },
      answer: async ({ type }) => {
        if (type === 'always') await this.#vault.allow(login.id, agent)
        else this.#now.add(key)
      },
      notify: () => {
        this.#notify(agent, texts().ask.notifyUse(login.name))
      },
    })
  }

  /** Takes away the questions that the person's settings now answer. */
  settle(): void {
    if (!this.#allowsAll()) return
    for (const pending of this.#pending.filter(({ prompt }) => prompt.kind === 'use')) {
      this.#close(pending)
    }
  }

  /** Whether the agent may give these files to the site. Each answer is for one time. */
  async allowFiles(
    agent: Agent,
    { origin, paths }: { origin: string; paths: string[] },
    waitMs: number,
  ): Promise<Outcome> {
    const key = `files ${agent.id} ${origin} ${JSON.stringify(paths)}`
    const outcome = await this.#ask(key, () => this.#now.has(key), waitMs, {
      prompt: { kind: 'files', agent: agent.name, origin, paths },
      answer: () => {
        this.#now.add(key)
        return Promise.resolve()
      },
      notify: () => {
        this.#notify(agent, texts().ask.notifyFiles(new URL(origin).host))
      },
    })
    this.#now.delete(key)
    return outcome
  }

  /** Asks the person to add an account that an agent needs. */
  async request(agent: Agent, wanted: LoginForm, waitMs: number): Promise<Outcome> {
    const form = { ...wanted, origin: this.#vault.homeOf(wanted.origin) }
    const key = `add ${agent.id} ${form.origin} ${form.name.toLowerCase()}`
    const added = (): boolean =>
      this.#vault
        .list(form.origin)
        .some((login) => login.name.toLowerCase() === form.name.toLowerCase())
    if (added()) return 'yes'
    if (this.#draft?.key === key) return this.#until(added, waitMs)
    return this.#ask(key, added, waitMs, {
      prompt: {
        kind: 'add',
        agent: agent.name,
        name: form.name,
        username: form.username,
        origin: form.origin,
      },
      answer: async (answer) => {
        if (answer.type !== 'fill') {
          this.#draft = { form, agent, key }
          return
        }
        const { username, password } = answer
        const login = await this.#vault.save({ ...form, username, password })
        await this.#vault.allow(login.id, agent)
      },
      notify: () => {
        this.#notify(agent, texts().ask.notifyAdd(form.name))
      },
    })
  }

  async save(form: LoginForm, allowAgent: boolean): Promise<void> {
    const before = this.#vault.list().find(({ id }) => id === form.id)
    const login = await this.#vault.save(form)
    // With another username it is another account, for which nobody has said yes.
    if (before && before.username !== login.username) this.#endNow(login.id)
    if (this.#draft && allowAgent && login.origin === this.#draft.form.origin) {
      await this.#vault.allow(login.id, this.#draft.agent)
    }
    this.#draft = null
    this.#onChange()
  }

  dropDraft(): void {
    if (!this.#draft) return
    this.#refused.set(this.#draft.key, Date.now() + NO_LASTS)
    this.#draft = null
    this.#onChange()
  }

  /** The person signed in by hand: offers to keep the account. */
  offer({ origin: page, username, password }: TypedLogin): void {
    const origin = this.#vault.homeOf(page)
    // Without a name nobody can tell which of the accounts of the site it is.
    if (username === '' && this.#vault.list(origin).some((login) => login.username !== '')) return
    const kind: LoginKind = password === '' ? 'email' : 'password'
    const known = this.#vault.list(origin).filter((login) => login.username === username)
    const same = known.some(
      (login) => kind === 'email' || this.#vault.reveal(login.id).password === password,
    )
    const key = `save ${origin} ${username}`
    // A password that follows the email in the next step completes the same question.
    const asked = this.#pending.find((pending) => pending.key === key)
    if (asked) this.#close(asked)
    if (same || this.#isRefused(key)) return
    const [login] = known
    if (login) {
      this.#add(key, { kind: 'update', origin, username, name: login.name }, () =>
        this.#vault.setPassword(login.id, password),
      )
      return
    }
    const suggestion = this.#freeName(
      origin,
      username.replace(/@.*/, '') || new URL(origin).hostname,
    )
    this.#add(
      key,
      { kind: 'save', origin, username, hasPassword: password !== '', suggestion },
      async (answer) => {
        if (answer.type !== 'save') return
        const name = answer.name.trim() || suggestion
        await this.#vault.save({ origin, name, username, kind, password, code: '' })
      },
    )
  }

  /** Also ends what was allowed "for now" on the account, or the agent would go on using it. */
  async revoke(id: string, agent: string): Promise<void> {
    await this.#vault.revoke(id, agent)
    this.#endNow(id)
  }

  #endNow(id: string): void {
    for (const key of this.#now) if (key.endsWith(` ${id}`)) this.#now.delete(key)
  }

  /** "For now" ends when the agent leaves, and so do its questions. */
  forget(agentId: string): void {
    for (const key of this.#now) if (key.split(' ')[1] === agentId) this.#now.delete(key)
    for (const pending of this.#pending.filter(({ key }) => key.split(' ')[1] === agentId)) {
      this.#close(pending)
    }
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
    { prompt, answer, notify }: Ask,
  ): Promise<Outcome> {
    if (this.#isRefused(key)) return 'no'
    let asked = this.#pending.find((pending) => pending.key === key)
    if (!asked) {
      asked = this.#add(key, prompt, answer)
      notify()
    }
    const deadline = Date.now() + waitMs
    await within(asked.done, waitMs)
    if (this.#isRefused(key)) return 'no'
    return this.#until(met, Math.max(0, deadline - Date.now()))
  }

  async #until(met: () => boolean, waitMs: number): Promise<Outcome> {
    const deadline = Date.now() + waitMs
    while (!met()) {
      if (Date.now() >= deadline) return 'waiting'
      await within(new Promise(() => undefined), 200)
    }
    return 'yes'
  }

  #add(key: string, prompt: Question, answer: (answer: LoginAnswer) => Promise<void>): Pending {
    const { promise, resolve } = Promise.withResolvers<undefined>()
    const pending: Pending = {
      key,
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

  #close(pending: Pending): void {
    this.#pending = this.#pending.filter((other) => other !== pending)
    pending.finish()
    this.#onChange()
  }
}

interface Ask {
  prompt: Question
  answer: (answer: LoginAnswer) => Promise<void>
  notify: () => void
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
