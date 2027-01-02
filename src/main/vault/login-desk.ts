import {
  isAgentPrompt,
  isAllowedByChoice,
  isFileAction,
  agentMarkIn,
  othersOnHost,
  readsAsAnother,
  twinOf,
  nicknameOf,
  nameKey,
  ownerOf,
  type AgentPermission,
  type StillAllowed,
  type Choices,
  type AgentAction,
  type LoginAnswer,
  type LoginForm,
  type LoginInfo,
  type LoginKind,
  type LoginPrompt,
  type ShownOwner,
  signInSiteActions,
  siteOf,
  type SiteInfo,
  keptName,
  sameName,
} from '../../shared/logins.ts'
import type { AgentAccounts, Settings } from '../../shared/settings.ts'
import { quotedName } from '../../shared/unseen.ts'
import { AgentError } from '../agents/agent-error.ts'
import { texts } from '../language.ts'
import {
  addTarget,
  bodyOfAgentPrompt,
  canAnswerTargets,
  hasAnyTarget,
  makeTargets,
  ownerWindowOfTargets,
  type AnswerLoginOptions,
  type LoginOwnerResolver,
  type LoginPromptTarget,
  type PendingTargets,
} from './prompt-targets.ts'
import { MOST_ON_A_CARD } from './card-limit.ts'
import {
  CannotSaveError,
  ChangedSinceSeenError,
  freeName,
  type Over,
  type Asker,
  type Seen,
  type Asked,
  type Vault,
} from './vault.ts'

/** After a "no", the same question is not asked again for this long. */
const NO_LASTS = 5 * 60_000
/** How long a "just this time" may wait for what it was given for, or for a retry of it. */
const ONCE_LASTS = 5 * 60_000
/** A download nobody allows in this long is cancelled. */
const DOWNLOAD_WAIT = 5 * 60_000

/** An agent the browser knows nothing of: what it may do, every agent may. */
const NOBODY: Asker = { client: '', folder: '', name: '' }

type Deed = { action: 'sign-in'; login: LoginInfo } | { action: 'create'; origin: string }

/** One "just this time": one sign-in, one new account or one password change. */
interface Once {
  readonly agent: string
  /** The account it is for: to sign in to it, or to change its password. */
  readonly account?: string
  /** The site it creates an account on. */
  readonly origin?: string
  until: number
  /** It is being used right now: a second use at the same time asks again. */
  busy: boolean
  /** The account being created with it: it serves no other. */
  created?: string
}

type OnceFor = Pick<Once, 'agent' | 'account' | 'origin'>

export interface TypedLogin {
  origin: string
  username: string
  password: string
}

/** An account the person was asked to add and saved under another nickname. */
export interface SavedAs {
  readonly savedAs: string
}

/** What one question to add an account led to, shared by every call that waits on it. */
interface Added {
  /** The account saved for it, even when what came after failed: trying again reuses it. */
  saved?: Seen
  /** The nickname it was saved as, once all that was asked for is done. */
  name?: string
}

/**
 * 'changed' is a question that no longer stands: the person changed or removed the account. 'closed'
 * is one that went away unanswered, with its tab or window. 'elsewhere' is an account the person was
 * asked to add and saved for another site.
 */
export type Outcome = 'yes' | 'no' | 'waiting' | 'changed' | 'closed' | 'elsewhere'
type Agent = Asker & {
  readonly id: string
  readonly title: string
  /** False once it left. */
  readonly connected?: boolean
}

/**
 * A password an agent gave a site and has not confirmed: a new account's, or a changed one. Only the
 * fill that got it back may withdraw it.
 */
export interface Claim {
  readonly by: Agent
  readonly isNew: boolean
  /** The account as it was when the password was saved. */
  readonly login: LoginInfo
  /** The one that fill saved. */
  readonly password: string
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

/** What the person chose about files agents send and download. */
export type FileLevels = Pick<Settings, 'agentUploads' | 'agentDownloads'>

interface AnswerContext {
  readonly windowId: number | undefined
  readonly isActive: () => boolean
  rollback?: (() => void) | undefined
  /** Nothing was written: the press was for something the card no longer does. */
  mustAskAgain?: boolean
}

interface Pending {
  prompt: LoginPrompt
  key: string
  /** What a "no" to this question is remembered as: wider than `key` for a new account. */
  refusal: string
  targets: PendingTargets
  cancelled: boolean
  /** Cancelled because the person changed or removed its account. */
  changed?: boolean
  /** An answer is being written: a second one on the same card is not taken. */
  answering?: boolean
  /** The account the question is about, when it is about one already saved. */
  account: string | undefined
  /** The saved account the question names, for its label: see `#read`. */
  about?: string | undefined
  /** That account as the card took it: its label, should it be removed. */
  asSeen?: Seen | undefined
  /** Whether what the card would write goes to a new account. */
  isCopy?: (() => boolean) | undefined
  added?: Added | undefined
  /** Shows the person one of the files it is about. */
  show?: (index: number) => void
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
  /** Its number among all the forms opened: see `LoginForm.asked`. */
  asked: number
  windowId: number
  target: LoginPromptTarget | undefined
  dropped: boolean
  /** Dropped because the person saved the account for another site. */
  elsewhere?: boolean
  added: Added
  signal: Promise<undefined>
  wake: () => void
}

/** One file on a download card, and who waits for the answer on it. */
interface Wanted {
  readonly name: string
  readonly tabId: number | undefined
  readonly settle: (isAllowed: boolean) => void
}

/** The one card of an agent and a site, and the files it asks for. */
interface DownloadCard {
  readonly pending: Pending
  isAllowed: boolean
  wanted: Wanted[]
  /** How many were ever on it. */
  total: number
  /** The files it showed under each id it had: a yes to one of them is for those only. */
  readonly shown: Map<number, readonly Wanted[]>
  deadline?: NodeJS.Timeout
}

/** Files an agent wants to send to a site. Another content, as `stamps` tell, is another question. */
export interface FilesToSend {
  readonly origin: string
  readonly paths: string[]
  readonly stamps?: string[]
}

/** What the card of files to send holds besides their names. */
interface AskedFiles {
  readonly show: (index: number) => void
  /** Called when the card goes without a yes. */
  readonly discard: () => void
}

const filesKey = (agent: Agent, { origin, paths, stamps = [] }: FilesToSend): string =>
  `files ${agent.id} ${origin} ${JSON.stringify([paths, stamps])}`

const shownOwner = ({ id, name, username, revisions }: LoginInfo): ShownOwner => ({
  id,
  name,
  username,
  revision: revisions?.password ?? 0,
})

/** Whether the account is still the one a card named. */
const isAsShown = (login: LoginInfo, shown: ShownOwner | undefined): boolean => {
  const now = shownOwner(login)
  return (
    shown?.id === now.id &&
    shown.name === now.name &&
    shown.username === now.username &&
    shown.revision === now.revision
  )
}

/** Every question about accounts, one at a time, and what the person answered. */
export class LoginDesk {
  readonly #vault: Vault
  readonly #onChange: () => void
  /** A new question waits for the person. */
  readonly #notify: () => void
  readonly #level: () => AgentAccounts
  readonly #files: () => FileLevels
  readonly #once = new Map<string, Once>()
  readonly #refused = new Map<string, number>()
  /** What ends the copies of a yes no call has collected, by question. */
  readonly #uncollected = new Map<string, NodeJS.Timeout>()
  /** By account. Only its agent may confirm it or go on with it. */
  readonly #claims = new Map<string, Claim>()
  /** Accounts the person is writing right now: no agent writes to them meanwhile. */
  readonly #writing = new Set<string>()
  #pending: Pending[] = []
  readonly #downloads = new Map<string, DownloadCard>()
  readonly #drafts = new Map<number, DraftEntry>()
  #draftsOpened = 0
  #nextId = 1
  #disposed = false
  readonly #disposedSignal = Promise.withResolvers<undefined>()

  constructor(
    vault: Vault,
    onChange: () => void,
    notify: () => void,
    /** What the person chose that agents need not ask for. */
    level: () => AgentAccounts,
    files: () => FileLevels,
  ) {
    this.#files = files
    this.#level = level
    this.#notify = notify
    this.#vault = vault
    this.#onChange = onChange
  }

  get prompt(): LoginPrompt | null {
    const current = this.#current
    return current ? this.#read(current) : null
  }

  /** A question as it is read: what it says of the saved accounts is of this moment. */
  #read({ prompt, about, asSeen, isCopy, added }: Pending): LoginPrompt {
    if (prompt.kind === 'add') {
      const { origin, name } = prompt
      // Not the one this card saved already, when the permission after it failed.
      const isOther = ({ id }: LoginInfo): boolean => id !== added?.saved?.id
      const saved = othersOnHost({ id: '', origin }, this.#vault.list().filter(isOther)).length
      const others = this.#vault.list(origin).filter(isOther)
      const isNameTaken = twinOf(others, name) !== undefined
      return { ...prompt, saved, isNameTaken }
    }
    if (prompt.kind === 'save') {
      const saved = othersOnHost({ id: '', origin: prompt.origin }, this.#vault.list()).length
      const markOf = agentMarkIn(this.#vault.list())
      const accounts = this.#vault.list(prompt.origin).map((login) => {
        const hasSavedPassword = login.kind === 'password'
        return { ...shownOwner(login), hasSavedPassword, agentMark: markOf(login) }
      })
      return { ...prompt, saved, accounts }
    }
    const login = about === undefined ? undefined : this.#vault.find(about)
    const names = prompt.kind === 'use' || prompt.kind === 'change' || prompt.kind === 'update'
    if (!names) return prompt
    // Removed or changed since the card was made: what is typed becomes a copy.
    const copied = prompt.kind === 'update' && isCopy?.() === true
    if (login && !copied) return { ...prompt, agentMark: agentMarkIn(this.#vault.list())(login) }
    const shown = copied ? { ...prompt, isCopy: true } : prompt
    const { name, username } = asSeen?.agentsWords ?? {}
    if (name === undefined && username === undefined) return shown
    // A copy is labelled by the words the agent chose.
    const copy = { id: '', origin: prompt.origin, byAgent: false, namedByAgent: true }
    return { ...shown, agentMark: agentMarkIn([...this.#vault.list(), copy])(copy) }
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
    return picked ? this.#read(picked) : null
  }

  /** True when at least one pending prompt has no tab/window binding and tracks MRU focus. */
  get hasTablessPrompt(): boolean {
    return this.#pending.some(({ targets }) => targets.hasTabless)
  }

  /** An agent waits for its answer, so it goes before an offer to save. */
  get #current(): Pending | undefined {
    return this.#pending.find(({ prompt }) => isAgentPrompt(prompt)) ?? this.#pending[0]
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

  /** The active account draft only for the window that owns it. */
  draftFor(windowId: number): LoginForm | null {
    const draft = this.#drafts.get(windowId)
    if (!draft) return null
    const savedId = draft.added.saved?.id
    const form = { ...draft.form, asked: draft.asked }
    return savedId === undefined ? form : { ...form, savedId }
  }

  /** True when `windowId` currently has an active agent `request_login` draft open in Settings. */
  hasDraft(windowId: number): boolean {
    return this.#drafts.has(windowId)
  }

  async answer(id: number, answer: LoginAnswer, options?: AnswerLoginOptions): Promise<boolean> {
    if (this.#isDisposed()) return false
    const current = this.#pending.find((pending) => pending.prompt.id === id)
    // A list that grew while the person was answering: the answer is for what it showed.
    const card = current
      ? undefined
      : [...this.#downloads.values()].find(
          ({ shown, pending }) => shown.has(id) && this.#pending.includes(pending),
        )
    const asked = current ?? card?.pending
    if (!asked || asked.answering) return false
    if (!canAnswerTargets(asked.targets, options)) return false
    const { prompt } = asked
    const isForThose = answer.type === 'now' || (answer.type === 'always' && prompt.origin === '')
    if (card && isForThose) {
      this.#allowShown(card, card.shown.get(id) ?? [])
      return true
    }
    const isActive = (): boolean =>
      !this.#isDisposed() && !asked.cancelled && this.#pending.includes(asked)
    const context: AnswerContext = { windowId: options?.windowId, isActive }
    if (answer.type === 'no') {
      this.#refused.set(asked.refusal, Date.now() + NO_LASTS)
      for (const other of this.#pending) {
        if (other !== asked && other.refusal === asked.refusal) this.#cancel(other)
      }
    } else {
      asked.answering = true
      // Saving can fail: the question stays until it worked.
      try {
        await asked.answer(answer, context)
      } finally {
        asked.answering = false
      }
    }
    if (!isActive()) {
      context.rollback?.()
      // What was written before it went away still shows.
      this.#onChange()
      return false
    }
    if (context.mustAskAgain) {
      // The card to update tells this by itself; the card to save is told here.
      if (prompt.kind === 'save') asked.prompt = { ...prompt, isCopy: true }
      this.#onChange()
      return false
    }
    this.#close(asked)
    // "Always" also answers what others wait for on the same site.
    this.settle()
    return true
  }

  /** Shows a file of the card, to who may answer it. */
  showFile(id: number, index: number, options?: AnswerLoginOptions): void {
    const asked = this.#pending.find((pending) => pending.prompt.id === id)
    if (asked && canAnswerTargets(asked.targets, options)) asked.show?.(index)
  }

  /** Whether the agent may use the account; asks the person when they have not said. */
  async allow(
    agent: Agent,
    login: LoginInfo,
    waitMs: number,
    target?: LoginPromptTarget,
  ): Promise<Outcome> {
    if (this.#isDisposed()) return 'no'
    if (!this.#vault.find(login.id)) return 'changed'
    const key = `use ${agent.id} ${login.id}`
    const covered = (): boolean => this.#may(agent, { action: 'sign-in', login })
    const allowed = (): boolean =>
      covered() ||
      this.#onceFor(this.#useKey(agent, login.id, target?.tabId, target?.openerTabId)) !== null
    if (allowed()) return 'yes'
    const { env } = this.#vault.siteFor(login.origin)
    return this.#ask(key, allowed, waitMs, {
      agent,
      target,
      covered,
      prompt: {
        kind: 'use',
        agentId: agent.id,
        agent: agent.title,
        folder: agent.folder,
        name: login.name,
        username: login.username,
        origin: login.origin,
        env,
      },
      account: login.id,
      about: login.id,
      answer: ({ type }) =>
        this.#grant(type, key, { agent: agent.id, account: login.id }, login.origin, 'sign-in'),
    })
  }

  /**
   * Takes a "just this time" for one tab opened as the account, before the tab exists. The result
   * gives it to that tab, or back when there is none. Null when there is nothing left to take.
   */
  reserveTab(agent: Agent, login: LoginInfo): ((tabId: number | null) => void) | null {
    if (this.#isDisposed()) return null
    if (this.#may(agent, { action: 'sign-in', login })) return () => undefined
    const free = `use ${agent.id} ${login.id}`
    const once = this.#onceFor(free)
    if (!once || once.busy) return null
    const held = `use@${this.#nextId++} ${agent.id} ${login.id}`
    this.#once.delete(free)
    this.#once.set(held, once)
    return (tabId) => {
      // Gone when the person changed the account meanwhile.
      if (this.#once.get(held) !== once) return
      this.#once.delete(held)
      this.#once.set(tabId === null ? free : `use@tab${tabId} ${agent.id} ${login.id}`, once)
    }
  }

  /**
   * Starts one sign-in, and returns what ends it: complete once the site has what it needed, or not,
   * so that trying again does not ask again. Null when the permission is gone or in use.
   */
  startSignIn(
    agent: Agent,
    login: LoginInfo,
    tabId?: number,
    openerTabId?: number,
  ): ((isComplete: boolean) => void) | null {
    if (this.#isDisposed() || !this.#vault.find(login.id)) return null
    if (this.#may(agent, { action: 'sign-in', login })) return () => undefined
    const key = this.#useKey(agent, login.id, tabId, openerTabId)
    const once = this.#onceFor(key)
    if (!once || once.busy) return null
    once.busy = true
    return (isComplete) => {
      if (this.#once.get(key) !== once) return
      if (isComplete) this.#once.delete(key)
      else once.busy = false
    }
  }

  /** Whether the agent may create that account, with a password the browser makes up. */
  async allowNew(
    agent: Agent,
    { origin: page, name, username }: { origin: string; name: string; username: string },
    waitMs: number,
    target?: LoginPromptTarget,
  ): Promise<Outcome> {
    if (this.#isDisposed()) return 'no'
    const origin = this.#vault.homeOf(page)
    const key = newKey(agent, origin, name, username)
    const covered = (): boolean => this.#may(agent, { action: 'create', origin })
    const allowed = (): boolean => {
      if (covered()) return true
      const once = this.#onceFor(key)
      if (!once) return false
      const named = this.#vault.list(origin).find((login) => sameName(login.name, name))
      return once.created === undefined || once.created === named?.id
    }
    if (allowed()) return 'yes'
    return this.#ask(key, allowed, waitMs, {
      agent,
      // A "no" is to this agent creating there, whatever nickname or username comes next.
      refusal: `create ${agent.id} ${origin}`,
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
      answer: ({ type }) => this.#grant(type, key, { agent: agent.id, origin }, origin, 'create'),
    })
  }

  /**
   * Whether the agent may change its password. An account of the person is asked every time; one an
   * agent created follows the permission to sign in.
   */
  async allowChange(
    agent: Agent,
    login: LoginInfo,
    waitMs: number,
    target?: LoginPromptTarget,
  ): Promise<Outcome> {
    if (this.#isDisposed()) return 'no'
    if (!this.#vault.find(login.id)) return 'changed'
    const key = `change ${agent.id} ${login.id}`
    const covered = (): boolean => this.#changesFreely(agent, login)
    const allowed = (): boolean => this.#mayChange(agent, login)
    if (allowed()) return 'yes'
    const { env } = this.#vault.siteFor(login.origin)
    const { origin } = login
    const { name, username } = login
    return this.#ask(key, allowed, waitMs, {
      agent,
      target,
      covered,
      prompt: {
        kind: 'change',
        agentId: agent.id,
        agent: agent.title,
        folder: agent.folder,
        name,
        username,
        origin,
        env,
      },
      account: login.id,
      about: login.id,
      answer: () => {
        this.#allowOnce(key, { agent: agent.id, account: login.id })
        return Promise.resolve()
      },
    })
  }

  /**
   * Keeps an account the agent is creating, before the site gets its password. Null when it may not:
   * a "just this time" makes one account, and only its own unconfirmed one is written over, with
   * another username or password only once it may be replaced.
   */
  async create(agent: Agent, form: LoginForm): Promise<Claim | null> {
    if (this.#isDisposed()) throw new Error('LoginDesk is disposed')
    const { id } = form
    /** Claimed before the write, so that a sign-in that ends meanwhile says nothing of it. */
    let held: Claim | null = null
    if (id !== undefined) {
      const own = this.claimOf(agent, id)
      const login = this.#vault.find(id)
      if (this.#writing.has(id) || !own?.isOwn || !own.isNew || !login) return null
      const { username, password } = this.#vault.reveal(id)
      const isSame = username === form.username.trim() && password === form.password
      // Another one only once the site refused this one.
      if (!isSame && !login.isRefused) return null
      held = { by: agent, isNew: true, login, password: form.password }
    }
    const origin = this.#vault.homeOf(form.origin)
    const key = newKey(agent, origin, form.name, form.username)
    // A grant of its own outlasts the level and the site permission: only for what they do not cover.
    const isOld = this.#vault.mayAdd(origin, agent)
    let once: Once | null = null
    if (!this.#may(agent, { action: 'create', origin })) {
      once = this.#onceFor(key)
      const isFree = once?.created === undefined || once.created === id
      if (!once || once.busy || !isFree) return null
      once.busy = true
    }
    if (held) this.#claims.set(held.login.id, held)
    let login: LoginInfo
    try {
      login = await this.#vault.save(form, true)
      if (once) once.created = login.id
    } finally {
      if (once) once.busy = false
    }
    const claim: Claim = { by: agent, isNew: true, login, password: form.password }
    if (this.#isDisposed()) return claim
    // The person took it over while it was being written.
    if (this.#writing.has(login.id) || (held && this.#claims.get(login.id) !== held)) return null
    this.#claims.set(login.id, claim)
    // A grant taken back while the account was being written gives nothing.
    const stands = once ? undefined : (): boolean => this.#vault.mayAdd(origin, agent)
    if (once || isOld) await this.#vault.allow(login.id, agent, stands)
    this.#onChange()
    return claim
  }

  /**
   * Keeps the new password of an account next to the old one, before the site gets it. Null when
   * the agent may not, or another password already waits there.
   */
  async change(agent: Agent, id: string, next: string): Promise<Claim | null> {
    const login = this.#vault.find(id)
    if (this.#isDisposed() || !login || this.#writing.has(id)) return null
    if (!this.#mayChange(agent, login)) return null
    const held = this.claimOf(agent, id)
    if (held ? !held.isOwn : login.isChanging) return null
    // An account whose password is changed is on the site: it is no longer a new one.
    const claim: Claim = { by: agent, isNew: false, login, password: next }
    const before = this.#claims.get(id)
    this.#claims.set(id, claim)
    try {
      await this.#vault.setNext(id, next)
    } catch (error) {
      if (this.#claims.get(id) === claim) {
        if (before) this.#claims.set(id, before)
        else this.#claims.delete(id)
      }
      throw error
    }
    // A card about this account shows it as it is now.
    this.#onChange()
    const isHeldStill = this.#claims.get(id) === claim && !this.#writing.has(id)
    return isHeldStill && this.#vault.reveal(id).next === next ? claim : null
  }

  /**
   * Takes back what a fill saved and the page did not get, unless another has gone on with it or the
   * person is writing the account, as seen when the vault gets to it.
   */
  async withdraw(claim: Claim): Promise<void> {
    const { id } = claim.login
    const isHeld = (): boolean => this.#claims.get(id) === claim && !this.#writing.has(id)
    if (this.#isDisposed() || !isHeld()) return
    const isWithdrawn = claim.isNew
      ? await this.#vault.withdrawNew(claim.login, claim.password, isHeld)
      : await this.#vault.withdrawNext(id, claim.password, isHeld)
    if (!isWithdrawn) return
    // Another may have gone on with the account while the vault was writing.
    if (this.#claims.get(id) === claim) this.#claims.delete(id)
    // The account was not created: the same yes serves the next try.
    if (claim.isNew) {
      for (const once of this.#once.values()) {
        if (once.created === id) delete once.created
      }
    }
    this.#onChange()
  }

  /** Who may still say whether the site has the password given to it; null when nobody. */
  claimOf(agent: Agent, id: string): { isOwn: boolean; isNew: boolean } | null {
    const claim = this.#claims.get(id)
    return claim ? { isOwn: claim.by.id === agent.id, isNew: claim.isNew } : null
  }

  /** The accounts this agent gave a password to, and may still say something about. */
  claimedBy(agent: Agent): LoginInfo[] {
    return [...this.#claims].flatMap(([id, claim]) =>
      claim.by.id === agent.id ? (this.#vault.find(id) ?? []) : [],
    )
  }

  /** The agent says whether the site took its password. False when it is not for it to say. */
  async settlePassword(agent: Agent, id: string, accepted: boolean): Promise<boolean> {
    const claim = this.#claims.get(id)
    if (this.#isDisposed() || claim?.by.id !== agent.id || this.#writing.has(id)) return false
    // A refused change spends the yes before it is written: one yes makes one password.
    if (!accepted && !claim.isNew) this.#spendChange(agent.id, id)
    if (claim.isNew) await this.#vault.setRefused(id, !accepted)
    else await this.#vault.settleNext(id, accepted)
    // The person may have taken the account meanwhile, or another fill gone on with it.
    if (this.#claims.get(id) !== claim) return true
    if (accepted) this.#accepted(id)
    else {
      // A new account stays claimed, so that its agent may correct itself. After a refused change
      // the agent asks again.
      if (!claim.isNew) this.#claims.delete(id)
      this.#onChange()
    }
    return true
  }

  /**
   * A sign-in that worked showed which password the site has: `typed`, after it saw `refused` not
   * work. That settles what it proves, whoever was to confirm.
   */
  async learned(id: string, typed: string, refused: string | null): Promise<void> {
    const claim = this.#claims.get(id)
    // Most sign-ins have nothing waiting, and write nothing.
    const account = this.#vault.find(id)
    const isRefused = account?.isRefused === true
    const isWaiting = claim !== undefined || account?.isChanging === true || isRefused
    // Writing would ask the system again, and nobody asked for that: it was closed at the last try.
    if (this.#isDisposed() || !isWaiting || this.#vault.knownProblem !== null) return
    const isHeld = (): boolean =>
      this.#claims.get(id) !== undefined && this.#claims.get(id)?.by.connected !== false
    const outcome = await this.#vault.signedIn(id, { typed, refused }, isHeld)
    // The password in use working says nothing of a change that is not written yet.
    if (outcome === 'nothing') return
    if (outcome === 'current' && claim?.isNew !== true) {
      if (isRefused) this.#onChange()
      return
    }
    if (this.#claims.get(id) !== claim) return
    if (outcome !== 'dropped') this.#accepted(id)
    else {
      this.#claims.delete(id)
      if (claim) this.#spendChange(claim.by.id, id)
      this.#onChange()
    }
  }

  /** The person removed the account. */
  async remove(id: string): Promise<void> {
    if (this.#isDisposed()) return
    await this.#byPerson(id, async () => {
      await this.#vault.remove(id)
      return undefined
    })
    this.#onChange()
  }

  /** The person changed a site. With another address, its accounts are no longer where agents saw them. */
  async saveSite(site: SiteInfo, address: string): Promise<void> {
    if (this.#isDisposed()) return
    const moved = siteOf(address) === site.origin ? [] : this.#vault.list(site.origin)
    await this.#vault.saveSite(site, address)
    for (const { id } of moved) this.#release(id)
    this.settle()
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
    return (
      isAllowedByChoice('upload', this.#choices()) || this.#vault.isSiteAllowed(origin, 'upload')
    )
  }

  /** The person said that agents need not ask to download from this site. */
  mayDownload(origin: string): boolean {
    if (this.#isDisposed()) return false
    return (
      isAllowedByChoice('download', this.#choices()) ||
      this.#vault.isSiteAllowed(origin, 'download')
    )
  }

  /**
   * Whether the agent may have the file: true now, else once the person answers the one card of the
   * site, which lists all that wait. A file is on the card as long as it waits: `signal` or its tab
   * closing takes it off, and the card goes when empty. Without a yes in time, no. A card takes so
   * many files while it is up; the rest are refused without a question.
   */
  allowDownload(
    agent: Agent,
    { origin, name, isRetry }: { origin: string; name: string; isRetry: boolean },
    target?: LoginPromptTarget,
    signal?: AbortSignal,
  ): true | Promise<boolean | 'too-many'> {
    if (this.mayDownload(origin)) return true
    const key = `download ${agent.id} ${origin}`
    // The person asked for it again: an earlier "no" does not answer for them.
    if (isRetry) this.#refused.delete(key)
    if (this.#isDisposed() || agent.connected === false || this.#isRefused(key)) {
      return Promise.resolve(false)
    }
    if (signal?.aborted) return Promise.resolve(false)
    let card = this.#downloads.get(key)
    const isNew = !card || !this.#pending.includes(card.pending)
    if (!card || isNew) card = this.#downloadCard(agent, key, origin, target)
    // A Retry is a press of the person: the limit is on what pages and agents bring.
    else if (card.total >= MOST_ON_A_CARD && !isRetry) return Promise.resolve('too-many')
    else addTarget(card.pending.targets, target)
    const { pending } = card
    // Each file added gets the whole time to be answered.
    clearTimeout(card.deadline)
    card.deadline = setTimeout(() => {
      this.#cancel(pending)
    }, DOWNLOAD_WAIT)
    const answer = Promise.withResolvers<boolean>()
    const wanted = { name, tabId: target?.tabId, settle: answer.resolve }
    card.wanted.push(wanted)
    card.total++
    // A new card for a longer list: a click meant for the shorter one is not taken for it.
    this.#list(card, isNew ? pending.prompt.id : this.#nextId++)
    if (isNew) this.#notify()
    const added = card
    signal?.addEventListener('abort', () => {
      this.#withdraw(added, (one) => one === wanted)
    })
    return answer.promise
  }

  #downloadCard(
    agent: Agent,
    key: string,
    origin: string,
    target: LoginPromptTarget | undefined,
  ): DownloadCard {
    const pending = this.#add({
      key,
      target,
      covered: () => this.mayDownload(origin),
      prompt: { kind: 'download', agentId: agent.id, agent: agent.title, origin, names: [] },
      answer: async ({ type }) => {
        // Without a site to name there is nothing to keep.
        if (type === 'always' && origin !== '') await this.#vault.allowSite(origin, 'download')
        card.isAllowed = true
      },
    })
    const card: DownloadCard = {
      pending,
      isAllowed: false,
      wanted: [],
      total: 0,
      shown: new Map(),
    }
    this.#downloads.set(key, card)
    void pending.done.then(() => {
      clearTimeout(card.deadline)
      if (this.#downloads.get(key) === card) this.#downloads.delete(key)
      const yes = card.isAllowed || (!pending.cancelled && this.mayDownload(origin))
      for (const { settle } of card.wanted) settle(yes)
    })
    return card
  }

  /** A yes to a shorter list than the card has now: the others stay to be answered. */
  #allowShown(card: DownloadCard, shown: readonly Wanted[]): void {
    const allowed = card.wanted.filter((wanted) => shown.includes(wanted))
    card.wanted = card.wanted.filter((wanted) => !shown.includes(wanted))
    for (const { settle } of allowed) settle(true)
    if (card.wanted.length === 0) this.#close(card.pending)
    else this.#list(card, card.pending.prompt.id)
  }

  #list({ pending, wanted, shown }: DownloadCard, id: number): void {
    if (pending.prompt.kind !== 'download') return
    shown.set(id, [...wanted])
    pending.prompt = { ...pending.prompt, id, names: wanted.map(({ name }) => name) }
    this.#onChange()
  }

  #withdraw(card: DownloadCard, isGone: (wanted: Wanted) => boolean): void {
    if (this.#isDisposed() || !this.#pending.includes(card.pending)) return
    const gone = card.wanted.filter(isGone)
    if (gone.length === 0) return
    card.wanted = card.wanted.filter((wanted) => !isGone(wanted))
    for (const { settle } of gone) settle(false)
    if (card.wanted.length === 0) this.#cancel(card.pending)
    else this.#list(card, card.pending.prompt.id)
  }

  /** The downloads of tabs that closed leave their cards. */
  #withdrawTabs(isClosed: (tabId: number) => boolean): void {
    for (const card of [...this.#downloads.values()]) {
      this.#withdraw(card, ({ tabId }) => tabId !== undefined && isClosed(tabId))
    }
  }

  /** True while a download of the agent waits for the person, from a tab not `isGiven` to them. */
  awaitsDownload(agentId: string, isGiven: (tabId: number) => boolean): boolean {
    return [...this.#downloads.values()].some(
      ({ pending: { prompt }, pending, wanted }) =>
        this.#pending.includes(pending) &&
        prompt.kind === 'download' &&
        prompt.agentId === agentId &&
        wanted.some(({ tabId }) => tabId === undefined || !isGiven(tabId)),
    )
  }

  /** Whether a "no" to sending these files still stands. */
  hasRefusedFiles(agent: Agent, files: FilesToSend): boolean {
    return this.#isRefused(filesKey(agent, files))
  }

  /** Whether the agent may give these files to the site: this time, or always on that site. */
  async allowFiles(
    agent: Agent,
    asked: FilesToSend,
    waitMs: number,
    target?: LoginPromptTarget,
    files?: AskedFiles,
  ): Promise<Outcome> {
    if (this.#isDisposed()) return 'no'
    const { origin, paths } = asked
    if (this.maySend(origin)) return 'yes'
    const key = filesKey(agent, asked)
    // A yes that came after the last call returned serves this one, once.
    if (this.#onceFor(key) !== null) {
      this.#once.delete(key)
      return 'yes'
    }
    const allowed = (): boolean => this.#onceFor(key) !== null || this.maySend(origin)
    const outcome = await this.#ask(key, allowed, waitMs, {
      agent,
      target,
      covered: () => this.maySend(origin),
      prompt: { kind: 'files', agentId: agent.id, agent: agent.title, origin, paths },
      answer: ({ type }) => this.#grant(type, key, { agent: agent.id }, origin, 'upload'),
      // Only for a card just made: one already up has its own files.
      onNewCard: () => {
        const card = this.#pending.find((pending) => pending.key === key)
        if (card && files) {
          // The card of a question asked again may show the same copies: its own end says when they go.
          clearTimeout(this.#uncollected.get(key))
          card.show = files.show
          void card.done.then(() => {
            if (!allowed()) files.discard()
            // A yes that no call collects ends, and so do the copies made for it.
            else this.#uncollected.set(key, setTimeout(files.discard, ONCE_LASTS).unref())
          })
        }
      },
    })
    if (outcome !== 'yes') return outcome
    // Two calls that waited for the same "just this time": only one of them has it.
    return this.#once.delete(key) || this.maySend(origin) ? 'yes' : 'waiting'
  }

  /** Asks the person to add an account that an agent needs. */
  async request(
    agent: Agent,
    wanted: LoginForm,
    waitMs: number,
    target?: LoginPromptTarget,
  ): Promise<Outcome | SavedAs> {
    if (this.#isDisposed()) return 'no'
    const asked = { ...wanted, origin: this.#vault.homeOf(wanted.origin) }
    const key = `add ${agent.id} ${asked.origin} ${nameKey(asked.name)}`
    const existingDraft = this.#draftByKey(key)
    const form = existingDraft?.form ?? asked
    // A card or form already up for this answers this call too, whatever nickname it saves.
    const record =
      existingDraft?.added ?? this.#pending.find((pending) => pending.key === key)?.added ?? {}
    const savedName = (): string => record.name ?? form.name
    const added = (): boolean =>
      // Saved, but not yet all that was asked for: not done.
      (record.saved === undefined || record.name !== undefined) &&
      this.#vault.list(form.origin).some((login) => sameName(login.name, savedName()))
    const told = (outcome: Outcome): Outcome | SavedAs =>
      outcome === 'yes' && !sameName(savedName(), keptName(wanted.name))
        ? { savedAs: savedName() }
        : outcome
    if (added()) return told('yes')
    // Known not to be saved: nobody is asked to type a password.
    this.#vault.checkKnown()
    if (existingDraft) return told(await this.#until(added, waitMs, key, existingDraft))
    // As for one the agent creates, and before the person is asked. A card already up was checked.
    const isUp = this.#pending.some((pending) => pending.key === key)
    const twin = isUp ? undefined : twinOf(this.#vault.list(form.origin), form.name)
    if (twin) {
      const other = readsAsAnother(form.name, twin.name)
      throw new AgentError(`${other} To sign in with that one, call login with "${twin.name}".`)
    }
    const outcome = await this.#ask(key, added, waitMs, {
      agent,
      target,
      added: record,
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
          this.#openDraft({ agent, form, key, target, added: record }, context)
          return
        }
        const { username, password, allowAgents } = answer
        const name = answer.name?.trim() || form.name
        const typed = { ...form, name, username, password }
        const login = await this.#write(typed, record.saved, form)
        record.saved = this.#seen(login)
        if (this.#isDisposed() || !context.isActive()) return
        await this.#letSignIn(agent, login, allowAgents)
        record.name = login.name
      },
    })
    return told(outcome)
  }

  /** The person fills in the whole form, in Settings, of the window they answered from. */
  #openDraft(
    asked: Pick<DraftEntry, 'agent' | 'form' | 'key' | 'target' | 'added'>,
    context: AnswerContext,
  ): void {
    const windowId = context.windowId ?? asked.target?.windowId ?? 0
    const previous = this.#drafts.get(windowId)
    if (previous) {
      this.#drafts.delete(windowId)
      previous.dropped = true
      previous.wake()
    }
    const { promise, resolve } = Promise.withResolvers<undefined>()
    const draft: DraftEntry = {
      ...asked,
      asked: ++this.#draftsOpened,
      windowId,
      dropped: false,
      signal: promise,
      wake: () => {
        resolve(undefined)
      },
    }
    this.#drafts.set(windowId, draft)
    context.rollback = () => {
      if (this.#drafts.get(windowId) === draft) this.#cancelDraft(windowId)
    }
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
    const isNew = form.id === undefined
    const login = await this.#write(
      form,
      isNew ? draft?.added.saved : undefined,
      isNew ? draft?.form : undefined,
    )
    if (this.#isDisposed()) return false
    const isAsked = draft !== null && this.#drafts.get(draft.windowId) === draft && !draft.dropped
    // It stays until all worked, so that saving again finds the account already there.
    if (isAsked && login.origin === draft.form.origin) draft.added.saved = this.#seen(login)
    // The account shows even if what comes next fails.
    this.#onChange()
    let consumed = false
    if (isAsked) {
      if (login.origin === draft.form.origin) {
        await this.#letSignIn(draft.agent, login, allowAgents)
        if (this.#isDisposed()) return false
        draft.added.name = login.name
      } else {
        draft.dropped = true
        draft.elsewhere = true
      }
      if (this.#drafts.get(draft.windowId) === draft) this.#drafts.delete(draft.windowId)
      consumed = true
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
    this.#withdrawTabs((id) => id === tabId)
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

  /**
   * The tab was given to the person: what an agent asked about it no longer waits for them. The
   * downloads stay, as the files are theirs to decide on.
   */
  withdrawFromTab(tabId: number): void {
    if (this.#disposed) return
    let changed = false
    for (const pending of [...this.#pending]) {
      const { prompt, targets } = pending
      if (!isAgentPrompt(prompt) || prompt.kind === 'download') continue
      if (!targets.tabIds.delete(tabId)) continue
      if (!hasAnyTarget(targets)) this.#cancel(pending)
      else changed = true
    }
    if (changed && !this.#isDisposed()) this.#onChange()
  }

  /** Drops any pending prompts or draft bound to `windowId` or to tabs matched by `ownsTab`. */
  dropForWindow(windowId: number, ownsTab: (tabId: number) => boolean): void {
    if (this.#disposed) return
    this.#withdrawTabs(ownsTab)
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
      const seen = this.#seen(login)
      this.#add({
        key,
        about: login.id,
        asSeen: seen,
        isCopy: () => !this.#vault.isAsSeen(seen, origin, password),
        prompt: {
          kind: 'update',
          origin,
          username,
          name: login.name,
          hasSavedPassword: login.kind === 'password',
        },
        // Only the account the card showed, as it showed it: else what they typed is a new one.
        answer: async (answer, context) => {
          // What the card said is what is done: "Update" never makes a new account, and a card
          // that said it saves a new one never writes over.
          const only = answer.type === 'now' && answer.isCopy === true ? 'new' : 'over'
          const form = { origin, name: seen.name, username, kind, password, code: '' }
          await this.#writeOnCard(form, { ...seen, only }, context)
        },
        target,
      })
      return
    }
    // The account the card named at a press, should it have to ask again.
    let named: string | undefined
    this.#add({
      key,
      prompt: { kind: 'save', origin, username, hasPassword: password !== '' },
      answer: async (answer, context) => {
        if (answer.type !== 'save') return
        // The page may not have said who signed in, or said it wrong: the person's word counts.
        const typed = answer.username.trim()
        const nickname = answer.name.trim()
        named = answer.over?.id ?? named
        const owner = ownerOf(this.#vault.list(origin), typed, nickname)
        if (owner && kind !== 'password') {
          const name = quotedName(owner.name, new URL(origin).host)
          throw new Error(texts().save.alreadySaved(name))
        }
        // Only the account the card named, as it was then: else what they typed is a new one.
        const over = owner && isAsShown(owner, answer.over) ? owner : undefined
        if (answer.over && !over) {
          context.mustAskAgain = true
          return
        }
        const base = nickname || (owner?.name ?? nicknameOf(typed, origin))
        // A nickname of theirs that is taken is refused, unless it is the one of that account,
        // or of the one the card named before it changed.
        const ofNamed = this.#vault.find(named ?? '')?.name
        const isOfNamed = ofNamed !== undefined && sameName(nickname, ofNamed)
        const isKept = nickname !== '' && !owner && !isOfNamed
        const name = over?.name ?? (isKept ? nickname : freeName(base, this.#namesOn(origin), '-'))
        const form = { origin, name, username: typed, kind, password, code: '' }
        await this.#writeOnCard(form, over && { ...this.#seen(over), only: 'over' }, context)
      },
      target,
    })
  }

  /** Also ends the "just this time" it covered, or the agent would go on with it. */
  async removePermission(id: string): Promise<StillAllowed> {
    if (this.#isDisposed()) return 'no'
    const removed = this.#vault.permissions().find((permission) => permission.id === id)
    const askers = removed ? this.#vault.askers(removed.origin) : []
    await this.#vault.removePermission(id)
    if (!removed) return 'no'
    const { origin, account, action } = removed
    if (!isFileAction(action)) {
      const ids = account ? [account.id] : this.#vault.list(origin).map((login) => login.id)
      this.#dropOnce((once) => once.origin === origin || ids.some((id) => once.account === id))
    }
    this.#onChange()
    return this.#stillAllowed(removed, askers)
  }

  /** What still allows what `removed` did, asked of the same rule as an agent at work. */
  #stillAllowed(
    { origin, action, agent, account }: AgentPermission,
    askers: readonly Asker[],
  ): StillAllowed {
    const isChosen = isAllowedByChoice(action, this.#choices())
    if (isChosen) return 'choice'
    if (isFileAction(action)) return 'no'
    const all = this.#vault.list(origin)
    const own = account ? all.filter((login) => login.id === account.id) : all
    const signIns = (logins: LoginInfo[]): Deed[] =>
      logins.map((login) => ({ action: 'sign-in', login }))
    // A permission for the site to create also signs in to what agents created.
    const covered: Deed[] =
      action === 'sign-in'
        ? signIns(own)
        : [
            { action, origin },
            ...signIns(agent === null ? all.filter(({ byAgent }) => byAgent) : []),
          ]
    const whom =
      agent === null
        ? [NOBODY, ...askers]
        : askers.filter(({ name, folder }) => name === agent.name && folder === agent.folder)
    const still = covered.map((deed) => whom.some((asker) => this.#may(asker, deed)))
    if (!still.includes(true)) return 'no'
    // One for the whole site also covered what is saved later.
    return agent !== null && still.every(Boolean) ? 'permission' : 'part'
  }

  #choices(): Choices {
    return { agentAccounts: this.#level(), ...this.#files() }
  }

  /** The person changed or removed the account: no agent has any claim left on it. */
  #release(id: string): void {
    this.#claims.delete(id)
    this.#dropOnce((once) => once.account === id || once.created === id)
    for (const pending of this.#pending.filter(({ account }) => account === id)) {
      pending.changed = true
      this.#cancel(pending)
    }
  }

  /** Ends the "just this time" that `isOver` says. */
  #dropOnce(isOver: (once: Once) => boolean): void {
    for (const [key, once] of this.#once) {
      if (isOver(once)) this.#once.delete(key)
    }
  }

  /** A write of the person: agents keep their claims on the account only if it fails. */
  async #byPerson<Result extends LoginInfo | undefined>(
    id: string,
    write: () => Promise<Result>,
  ): Promise<Result> {
    this.#writing.add(id)
    try {
      const result = await write()
      // Saved as a new one, the account was left alone.
      if ((result?.id ?? id) === id) this.#release(id)
      return result
    } finally {
      this.#writing.delete(id)
    }
  }

  /** What a card writes. When the account it showed changed first, they are asked again. */
  async #writeOnCard(
    form: LoginForm,
    over: Over | undefined,
    context: AnswerContext,
  ): Promise<void> {
    try {
      await this.#write(form, over)
    } catch (error) {
      // Typed in a page, it is nowhere else: signing in again is what brings this card back.
      if (error instanceof CannotSaveError && form.password !== '') {
        throw new CannotSaveError(`${error.message} ${texts().save.notKept}`)
      }
      if (!(error instanceof ChangedSinceSeenError)) throw error
      context.mustAskAgain = true
    }
  }

  /** What the person typed, saved. With `over`, see `Vault.save`. */
  #write(form: LoginForm, over: Over | undefined, asked?: Asked): Promise<LoginInfo> {
    const write = (): Promise<LoginInfo> => this.#vault.save(form, false, over, asked)
    const id = over?.id ?? form.id
    return id === undefined ? write() : this.#byPerson(id, write)
  }

  #seen({ id, name, username }: LoginInfo): Seen {
    const { password } = this.#vault.reveal(id)
    return { id, name, username, password, agentsWords: this.#vault.agentsWords(id) }
  }

  #namesOn(origin: string): Set<string> {
    return new Set(this.#vault.list(origin).map((login) => nameKey(login.name)))
  }

  /** The site took the password: what was for now and led to it is spent. */
  #accepted(id: string): void {
    const claim = this.#claims.get(id)
    this.#claims.delete(id)
    if (claim && !claim.isNew) this.#spendChange(claim.by.id, id)
    this.#dropOnce((once) => once.created === id)
    this.#onChange()
  }

  /** Ends the "just this time" for a password change. */
  #spendChange(agentId: string, id: string): void {
    this.#once.delete(`change ${agentId} ${id}`)
  }

  /** The one place that says what an agent may do without being asked. */
  #may(agent: Asker, deed: Deed): boolean {
    const isChosen = isAllowedByChoice(deed.action, this.#choices())
    if (deed.action === 'create') {
      const { origin } = deed
      return (
        isChosen || this.#vault.isSiteAllowed(origin, 'create') || this.#vault.mayAdd(origin, agent)
      )
    }
    const login = this.#vault.find(deed.login.id)
    // Moved to another address, it is not what was asked about.
    if (login?.origin !== deed.login.origin) return false
    const { id, origin, byAgent } = login
    return (
      isChosen ||
      signInSiteActions(byAgent).some((action) => this.#vault.isSiteAllowed(origin, action)) ||
      this.#vault.isAllowed(id, agent)
    )
  }

  /** Changing the password of an account an agent created is one more use of it. */
  #changesFreely(agent: Agent, login: LoginInfo): boolean {
    return (
      this.#vault.find(login.id)?.byAgent === true && this.#may(agent, { action: 'sign-in', login })
    )
  }

  #mayChange(agent: Agent, login: LoginInfo): boolean {
    return (
      this.#changesFreely(agent, login) || this.#onceFor(`change ${agent.id} ${login.id}`) !== null
    )
  }

  /**
   * The "just this time" of the tab it was opened for, or of the tab that opened this one, else the
   * one not tied to a tab.
   */
  #useKey(agent: Agent, id: string, ...tabs: (number | undefined)[]): string {
    for (const tabId of tabs) {
      const own = `use@tab${tabId ?? ''} ${agent.id} ${id}`
      if (tabId !== undefined && this.#onceFor(own)) return own
    }
    return `use ${agent.id} ${id}`
  }

  #onceFor(key: string): Once | null {
    const once = this.#once.get(key)
    if (!once) return null
    if (once.busy || once.until > Date.now()) return once
    this.#once.delete(key)
    return null
  }

  #allowOnce(key: string, what: OnceFor): void {
    if (this.#isDisposed()) return
    this.#once.set(key, { ...what, until: Date.now() + ONCE_LASTS, busy: false })
  }

  /** What "just this time" or "always on this site" gives. */
  async #grant(
    type: LoginAnswer['type'],
    key: string,
    what: OnceFor,
    origin: string,
    action: AgentAction,
  ): Promise<void> {
    if (type === 'always') await this.#vault.allowSite(origin, action)
    else this.#allowOnce(key, what)
  }

  /** For the account the person saved because an agent asked for it. */
  #letSignIn(agent: Agent, login: LoginInfo, allowAgents: boolean): Promise<void> {
    return this.#grant(
      allowAgents ? 'always' : 'now',
      `use ${agent.id} ${login.id}`,
      { agent: agent.id, account: login.id },
      login.origin,
      'sign-in',
    )
  }

  /** "For now" ends when the agent leaves, and so do its questions and active drafts. */
  forget(agentId: string): void {
    if (this.#isDisposed()) return
    this.#dropOnce((once) => once.agent === agentId)
    // A changed password still waits for it to come back; a sign-in or the person settle it too.
    for (const [id, claim] of this.#claims) {
      if (claim.by.id === agentId && claim.isNew) this.#claims.delete(id)
    }
    for (const pending of [...this.#pending]) {
      const { prompt } = pending
      if (isAgentPrompt(prompt) && prompt.agentId === agentId) this.#cancel(pending)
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
    this.#claims.clear()
    this.#refused.clear()
    for (const { deadline } of this.#downloads.values()) clearTimeout(deadline)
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

  #isRefused(key: string): boolean {
    return (this.#refused.get(key) ?? 0) > Date.now()
  }

  async #ask(
    key: string,
    met: () => boolean,
    waitMs: number,
    { agent, onNewCard, ...question }: Ask,
  ): Promise<Outcome> {
    const { target, refusal = key } = question
    // A call still running after its agent left gets no card, and nothing is stored for it.
    if (this.#isDisposed() || agent.connected === false || this.#isRefused(refusal)) return 'no'
    let asked = this.#pending.find((pending) => pending.key === key)
    if (!asked) {
      asked = this.#add({ ...question, key })
      onNewCard?.()
      this.#notify()
    } else if (addTarget(asked.targets, target)) {
      this.#onChange()
    }
    const deadline = Date.now() + waitMs
    await within(asked.done, waitMs)
    if (asked.changed) return 'changed'
    if (this.#isRefused(refusal)) return 'no'
    if (asked.cancelled) return 'closed'
    return this.#until(met, Math.max(0, deadline - Date.now()), refusal, this.#draftByKey(key))
  }

  async #until(
    met: () => boolean,
    waitMs: number,
    refusal: string,
    draft: DraftEntry | null,
  ): Promise<Outcome> {
    const stopped = (): boolean =>
      this.#isDisposed() || this.#isRefused(refusal) || draft?.dropped === true
    const deadline = Date.now() + waitMs
    const signal = draft
      ? Promise.race([this.#disposedSignal.promise, draft.signal])
      : this.#disposedSignal.promise
    // Once it woke it says nothing more: waiting on it again would spin without ever yielding.
    let wake: Promise<unknown> = signal
    void signal.then(() => {
      wake = new Promise(() => undefined)
    })
    while (!stopped() && !met()) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) return 'waiting'
      await within(wake, Math.min(200, remaining))
    }
    if (this.#isRefused(refusal)) return 'no'
    if (draft?.elsewhere === true) return 'elsewhere'
    return stopped() ? 'closed' : 'yes'
  }

  #add({
    key,
    prompt,
    answer,
    target,
    account,
    about,
    asSeen,
    isCopy,
    added,
    covered = () => false,
    refusal = key,
  }: Card): Pending {
    const { promise, resolve } = Promise.withResolvers<undefined>()
    const pending: Pending = {
      key,
      refusal,
      account,
      about,
      asSeen,
      isCopy,
      added,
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

/** What goes on a card, and what its answer does. */
interface Card {
  key: string
  prompt: Question
  answer: (answer: LoginAnswer, context: AnswerContext) => Promise<void>
  target?: LoginPromptTarget | undefined
  account?: string
  about?: string
  asSeen?: Seen
  isCopy?: () => boolean
  added?: Added
  covered?: () => boolean
  refusal?: string
}
/** A card an agent waits on. */
type Ask = Omit<Card, 'key'> & { agent: Agent; onNewCard?: () => void; covered: () => boolean }
type WithoutId<Prompt> = Prompt extends unknown ? Omit<Prompt, 'id'> : never
type Question = WithoutId<LoginPrompt>

/** One card, and one "just this time", for each account an agent wants to create. */
function newKey(agent: Agent, origin: string, name: string, username: string): string {
  const account = JSON.stringify([keptName(name).toLowerCase(), username.trim()])
  return `new ${agent.id} ${account} ${origin}`
}

async function within(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  const tooLate = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms)
  })
  await Promise.race([promise, tooLate])
  clearTimeout(timer)
}
