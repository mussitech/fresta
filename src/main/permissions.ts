import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import {
  askedBy,
  isPermission,
  isRuleSubject,
  isShare,
  type Permission,
  type PermissionAnswer,
  type PermissionPrompt,
  type SiteRule,
} from '../shared/permissions.ts'
import { readJson, writeJson } from './json-file.ts'
import { texts } from './language.ts'

/** After any of these nobody waits for an answer. */
const GONE = ['did-navigate', 'destroyed', 'render-process-gone'] as const
type PageGone = (typeof GONE)[number]
/** What `did-fail-provisional-load` says. */
type LoadFailed = (
  event: unknown,
  errorCode: number,
  errorDescription: string,
  validatedURL: string,
  isMainFrame: boolean,
) => void
/** Chromium's `ERR_ABORTED`: the load was given up, and the page that was there still is. */
const ABORTED = -3

export interface PermissionPageLike {
  readonly session: object
  readonly mainFrame?: {
    readonly origin: string
    readonly framesInSubtree: readonly { readonly url: string; readonly origin: string }[]
  }
  isDestroyed(): boolean
  send(channel: string): void
  once(event: PageGone, listener: () => void): unknown
  off(event: PageGone, listener: () => void): unknown
  on(event: 'did-fail-provisional-load', listener: LoadFailed): unknown
  off(event: 'did-fail-provisional-load', listener: LoadFailed): unknown
}

export interface PermissionSessionLike<P extends PermissionPageLike = PermissionPageLike> {
  isPersistent(): boolean
  setPermissionCheckHandler(
    handler:
      | ((
          webContents: P | null,
          permission: string,
          requestingOrigin: string,
          details: { readonly mediaType?: string },
        ) => boolean)
      | null,
  ): void
  setPermissionRequestHandler(
    handler:
      | ((
          webContents: P,
          permission: string,
          callback: (permissionGranted: boolean) => void,
          details: {
            readonly requestingUrl: string
            readonly mediaTypes?: readonly string[]
            readonly isMainFrame?: boolean
            readonly externalURL?: string
          },
        ) => void)
      | null,
  ): void
}

export interface ForgettablePermissionSession {
  isPersistent?(): boolean
}

export interface PermissionsRuntime<P extends PermissionPageLike = WebContents> {
  readonly getAllPages: () => readonly P[]
  readonly systemAllows: (permission: Permission) => Promise<boolean>
}

interface Asked {
  origin: string
  permissions: Permission[]
  app: string
  /** Empty for the tabs that share what is kept; of its own for one that leaves nothing behind. */
  scope: string
}
export interface PendingPermissionEntry<P> {
  readonly id: number
  readonly page: P
  readonly origin: string
  readonly permissions: Permission[]
  readonly app: string
  readonly canKeep: boolean
}

export interface PermissionAgentRef {
  readonly id: string
  readonly title: string
}

type Settle = (allowed: boolean) => void

interface Pending<P> extends Asked {
  id: number
  page: P
  settle: Settle
  /** Who else waits for the same answer. */
  also: Settle[]
}

/** Whether anything about the question is kept, a No at least: not of a private tab or a screen. */
const keepsAnswers = ({ permissions, scope }: Asked): boolean =>
  scope === '' && !isShare(permissions)

/**
 * Whether an answer can be kept: nothing of a private tab or of a screen, nor a yes to reach the
 * local network for a site that anyone on the way to it can write.
 */
const canKeep = (asked: Asked): boolean =>
  keepsAnswers(asked) &&
  (!asked.permissions.includes('local-network') || asked.origin.startsWith('https://'))

const schemeOf = (url = ''): string => (URL.canParse(url) ? new URL(url).protocol : '')
const originOf = (url: string): string => (URL.canParse(url) ? new URL(url).origin : 'null')
/**
 * Whether the frame that asks has no site of its own, as a sandboxed one: its address names the site
 * it came from, whose answers are not for it. Of frames at that address, any such one is enough.
 */
function isOfNoSite(
  { mainFrame }: PermissionPageLike,
  { requestingUrl, isMainFrame }: { requestingUrl?: string; isMainFrame?: boolean },
): boolean {
  if (!mainFrame) return false
  const asking =
    isMainFrame === false
      ? mainFrame.framesInSubtree.filter(({ url }) => url === requestingUrl)
      : [mainFrame]
  return asking.length === 0 || asking.some(({ origin }) => origin === 'null')
}

const keyOf = (rule: Omit<SiteRule, 'answer'>, scope = ''): string =>
  [scope, rule.origin, rule.permission, rule.app].join(' ')

function parse(value: unknown): SiteRule[] {
  if (!Array.isArray(value)) return []
  return (value as unknown[]).flatMap((entry) => {
    const raw: { origin?: unknown; permission?: unknown; app?: unknown; answer?: unknown } =
      typeof entry === 'object' && entry !== null ? entry : {}
    const { origin, permission, app } = raw
    if (typeof origin !== 'string' || originOf(origin) !== origin) return []
    if (typeof permission !== 'string' || !isRuleSubject(permission)) return []
    const answer = permission === 'local-network' && raw.answer === 'no' ? 'no' : 'always'
    return [{ origin, permission, app: typeof app === 'string' ? app : '', answer }]
  })
}

const defaultRuntime = <P extends PermissionPageLike>(): PermissionsRuntime<P> => ({
  getAllPages: () => [],
  systemAllows: () => Promise.resolve(true),
})

/** Stateless fail-closed handlers installed when detaching sessions without retaining `Permissions`. */
const DENY_CHECK = (): boolean => false
const DENY_REQUEST = (
  _page: unknown,
  _permission: string,
  settle: (permissionGranted: boolean) => void,
): void => {
  settle(false)
}

/** Decides what sites may use. Questions wait in a card and never block the window. */
export class Permissions<P extends PermissionPageLike = WebContents> {
  readonly #path: string
  readonly #onChange: () => void
  readonly #isBehind: (page: P) => boolean
  readonly #runtime: PermissionsRuntime<P>
  readonly #rules = new Map<string, SiteRule>()
  /** The answers of the tabs that leave nothing behind. */
  readonly #passing = new Map<string, SiteRule>()
  /** The scope of each session that asks here. */
  readonly #scopes = new Map<object, string>()
  readonly #sessions = new Map<object, PermissionSessionLike<P>>()
  #pending: Pending<P>[] = []
  #nextId = 1
  #disposed = false

  /** `isBehind` tells the tabs that the person is not looking at: their questions wait. */
  constructor(
    path: string,
    isBehind: (page: P) => boolean,
    onChange: () => void,
    runtime: PermissionsRuntime<P> = defaultRuntime<P>(),
  ) {
    this.#path = path
    this.#isBehind = isBehind
    this.#onChange = onChange
    this.#runtime = runtime
    for (const rule of parse(readJson(path))) this.#rules.set(keyOf(rule), rule)
  }

  /** What a page is told about a permission; null for what the person is never asked. */
  handlePagePermission(page: P, origin: string, name: unknown): PermissionState | null {
    if (this.#disposed) return null
    const scope = this.#scopes.get(page.session)
    if (scope === undefined || typeof name !== 'string' || !isPermission(name)) return null
    const known = this.#known({ origin, permissions: [name], app: '', scope })
    if (known === undefined) return 'prompt'
    return known ? 'granted' : 'denied'
  }

  /** What was answered about `origin` reaching the local network; undefined when nothing was. */
  localNetworkAnswer(session: object, origin: string): boolean | undefined {
    const scope = this.#scopes.get(session)
    if (this.#disposed || scope === undefined) return false
    return this.#known({ origin, permissions: ['local-network'], app: '', scope })
  }

  /** One question for a page and a site, however many requests wait for its answer. */
  askLocalNetwork(page: P, origin: string, settle: Settle): void {
    const scope = this.#scopes.get(page.session)
    if (this.#disposed || scope === undefined) {
      settle(false)
      return
    }
    const waiting = this.#pending.find(
      (pending) =>
        pending.page === page &&
        pending.origin === origin &&
        pending.permissions[0] === 'local-network',
    )
    if (waiting) waiting.also.push(settle)
    else this.#ask({ origin, permissions: ['local-network'], app: '', scope }, page, settle)
  }

  /** Pages may be showing what they were told before. */
  #changed(): void {
    if (this.#disposed) return
    for (const page of this.#runtime.getAllPages()) {
      if (!page.isDestroyed() && this.#scopes.has(page.session)) page.send('permissions-changed')
    }
    this.#onChange()
  }

  /** Decides for the sites of this session too. */
  watch(session: PermissionSessionLike<P>): void {
    if (this.#disposed) {
      session.setPermissionCheckHandler(DENY_CHECK)
      session.setPermissionRequestHandler(DENY_REQUEST)
      return
    }
    // What was allowed in a tab that leaves nothing behind is only for that tab, and the reverse.
    const scope = session.isPersistent() ? '' : randomUUID()
    this.#scopes.set(session, scope)
    this.#sessions.set(session, session)
    session.setPermissionCheckHandler((_page, name, url, details) => {
      if (this.#disposed || this.#scopes.get(session) !== scope) return false
      const permissions = askedBy(name, [details.mediaType])
      if (typeof permissions === 'string') return permissions === 'allow'
      return this.#known({ origin: originOf(url), permissions, app: '', scope }) === true
    })
    session.setPermissionRequestHandler((page, name, settle, details) => {
      if (this.#disposed || this.#scopes.get(session) !== scope) {
        settle(false)
        return
      }
      const permissions = askedBy(name, details.mediaTypes ?? [])
      const origin = isOfNoSite(page, details) ? 'null' : originOf(details.requestingUrl)
      if (typeof permissions === 'string' || origin === 'null') {
        settle(permissions === 'allow')
        return
      }
      // One answer per app: letting a site open one does not let it open the others.
      const app = details.externalURL !== undefined ? schemeOf(details.externalURL) : ''
      this.#ask({ origin, permissions, app, scope }, page, settle)
    })
  }

  /** Drops an ended session, denying its pending prompts and detaching its handlers. */
  forgetSession(own: ForgettablePermissionSession): void {
    const watched = this.#sessions.get(own)
    if (!watched) return
    const scope = this.#scopes.get(own)
    this.#scopes.delete(own)
    this.#sessions.delete(own)
    watched.setPermissionCheckHandler(DENY_CHECK)
    watched.setPermissionRequestHandler(DENY_REQUEST)
    if (this.#pending.some(({ page }) => page.session === own)) {
      this.#settle((pending) => (pending.page.session === own ? false : undefined))
    }
    if (scope === undefined || scope === '') return
    const prefix = `${scope} `
    for (const key of [...this.#passing.keys()]) {
      if (key.startsWith(prefix)) this.#passing.delete(key)
    }
  }

  /** Denies and removes any pending prompts belonging to pages matched by `ownsPage`. */
  dropFor(ownsPage: (page: P) => boolean): void {
    if (this.#disposed) return
    if (this.#pending.some(({ page }) => ownsPage(page))) {
      this.#settle((pending) => (ownsPage(pending.page) ? false : undefined))
    }
  }

  /** Pending permission prompts across all tabs (including background tabs). */
  pendingEntries(): readonly PendingPermissionEntry<P>[] {
    return this.#pending.map((asked) => {
      const { id, page, origin, permissions, app } = asked
      const kept = canKeep(asked)
      return { id, page, origin, permissions: [...permissions], app, canKeep: kept }
    })
  }

  /** The question of the page in front of the person within a single window. */
  promptFor(
    ownsPage: (page: P) => boolean,
    agentOf?: (page: P) => PermissionAgentRef | undefined,
  ): PermissionPrompt | null {
    const asked = this.#pending.find(({ page }) => ownsPage(page) && !this.#isBehind(page))
    if (!asked) return null
    const { id, origin, permissions, app, page } = asked
    const agent = agentOf?.(page)
    return {
      id,
      origin,
      permissions,
      app,
      canKeep: canKeep(asked),
      canChange: keepsAnswers(asked),
      ...(agent !== undefined ? { agentId: agent.id, agentName: agent.title } : {}),
    }
  }

  /** The question of the page in front of the person. */
  get prompt(): PermissionPrompt | null {
    return this.promptFor(() => true)
  }

  /** What sites may use. Rules about files are the vault's: one place for each permission. */
  get rules(): SiteRule[] {
    return [...this.#rules.values()]
      .filter((rule) => rule.permission !== 'files')
      .sort((one, other) => one.origin.localeCompare(other.origin))
  }

  async answer(
    id: number,
    answer: PermissionAnswer,
    ownsPage?: (page: P) => boolean,
  ): Promise<void> {
    if (this.#isDisposed()) return
    const asked = this.#pending.find((pending) => pending.id === id)
    if (!asked || (ownsPage !== undefined && !ownsPage(asked.page))) return
    const session = asked.page.session
    const scope = this.#scopes.get(session)
    if (scope === undefined || scope !== asked.scope) return
    const { origin, permissions, app } = asked
    if (isShare(permissions)) {
      if (answer === 'no') this.#settle((pending) => (pending === asked ? false : undefined))
      return
    }
    const stillOwned = (): boolean =>
      !this.#isDisposed() &&
      this.#pending.includes(asked) &&
      this.#scopes.get(session) === scope &&
      (ownsPage === undefined || ownsPage(asked.page))
    if (answer !== 'no') {
      for (const permission of permissions) {
        const allowed = await this.#runtime.systemAllows(permission)
        if (!stillOwned()) return
        if (!allowed) {
          throw new Error(texts().permission.systemBlocks(texts().permission.names[permission]))
        }
      }
    }
    if (!stillOwned()) return
    const rules = scope === '' ? this.#rules : this.#passing
    // A card that offers no "Always here" keeps none, whatever is sent.
    const given = answer === 'always' && !canKeep(asked) ? 'now' : answer
    for (const permission of permissions) {
      const rule = { origin, permission, app, answer: given }
      rules.set(keyOf(rule, scope), rule)
    }
    this.#save()
    // The same site may be asking in other tabs too.
    this.#settle((pending) => this.#known(pending))
    this.#changed()
  }

  /** The page that waits to be shown something. */
  sharingWith(id: number, ownsPage?: (page: P) => boolean): P | undefined {
    return this.#pending.find(
      (pending) =>
        pending.id === id &&
        isShare(pending.permissions) &&
        (ownsPage === undefined || ownsPage(pending.page)),
    )?.page
  }

  /** Only `give` knows what the page may see, so nothing else can say yes. */
  share(id: number): void {
    if (this.#disposed) return
    this.#settle((pending) => (pending.id === id ? true : undefined))
  }

  /** The sites 1.1.0 let agents send files to, still to be moved to the vault. */
  get uploadSites(): string[] {
    return [...this.#rules.values()]
      .filter((rule) => rule.permission === 'files')
      .map((rule) => rule.origin)
  }

  /** Once the vault holds them. */
  forgetUploadSites(origins: string[]): void {
    if (this.#disposed) return
    this.#drop(origins.map((origin) => keyOf({ origin, permission: 'files', app: '' })))
  }

  /** The site has to ask again. */
  forget(rule: SiteRule): void {
    if (this.#disposed) return
    this.#drop([keyOf(rule)])
    this.#changed()
  }

  forgetAll(): void {
    if (this.#disposed) return
    // What agents may do is not browsing data: rules still to be moved stay.
    const kept = [...this.#rules].filter(([, rule]) => rule.permission !== 'files')
    this.#drop(kept.map(([key]) => key))
    this.#passing.clear()
    this.#changed()
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    const pending = this.#pending
    this.#pending = []
    const sessions = [...this.#sessions.values()]
    this.#sessions.clear()
    this.#scopes.clear()
    this.#passing.clear()
    for (const session of sessions) {
      session.setPermissionCheckHandler(DENY_CHECK)
      session.setPermissionRequestHandler(DENY_REQUEST)
    }
    for (const item of pending) item.settle(false)
  }

  #isDisposed(): boolean {
    return this.#disposed
  }

  /** All of them, also the ones about files that wait to be moved and that `rules` leaves out. */
  #save(rules: readonly SiteRule[] = [...this.#rules.values()]): void {
    writeJson(
      this.#path,
      // A no to the local network is kept too: sites that probe would ask again and again.
      rules.filter(
        ({ permission, answer }) =>
          answer === 'always' || (permission === 'local-network' && answer === 'no'),
      ),
    )
  }

  /** Forgotten only once the file says so: what could not be saved is still there. */
  #drop(keys: readonly string[]): void {
    const gone = new Set(keys.map((key) => this.#rules.get(key)))
    this.#save([...this.#rules.values()].filter((rule) => !gone.has(rule)))
    for (const key of keys) this.#rules.delete(key)
  }

  /** What was answered already; undefined while something is still to be asked. */
  #known({ origin, permissions, app, scope }: Asked): boolean | undefined {
    if (isShare(permissions)) return undefined
    const rules = scope === '' ? this.#rules : this.#passing
    const answers = permissions.map(
      (permission) => rules.get(keyOf({ origin, permission, app }, scope))?.answer,
    )
    if (answers.includes('no')) return false
    return answers.includes(undefined) ? undefined : true
  }

  /** Ends the questions that have an answer. */
  #settle(answerOf: (pending: Pending<P>) => boolean | undefined): void {
    const waiting: Pending<P>[] = []
    for (const pending of this.#pending) {
      const allowed = answerOf(pending)
      if (allowed === undefined) waiting.push(pending)
      else pending.settle(allowed)
    }
    this.#pending = waiting
    if (!this.#disposed) this.#onChange()
  }

  #ask(asked: Asked, page: P, settle: Settle): void {
    if (this.#disposed || this.#scopes.get(page.session) !== asked.scope) {
      settle(false)
      return
    }
    const known = this.#known(asked)
    if (known !== undefined) {
      settle(known)
      return
    }
    const id = this.#nextId++
    // Nobody is waiting for the answer once the page is gone.
    const drop = (): void => {
      this.#settle((pending) => (pending.id === id ? false : undefined))
    }
    for (const gone of GONE) page.once(gone, drop)
    // An error page took the place of the one that asked, with no `did-navigate`. Not
    // `did-fail-load`, which also tells of a page that came and whose body broke off.
    const failed: LoadFailed = (_event, errorCode, _description, _url, isMainFrame) => {
      if (isMainFrame && errorCode !== ABORTED) drop()
    }
    page.on('did-fail-provisional-load', failed)
    const also: Settle[] = []
    const finish = (allowed: boolean): void => {
      if (!page.isDestroyed()) {
        for (const gone of GONE) page.off(gone, drop)
        page.off('did-fail-provisional-load', failed)
      }
      for (const one of [settle, ...also]) one(allowed)
    }
    // Asked only for what is not known yet.
    const permissions = asked.permissions.filter(
      (permission) => this.#known({ ...asked, permissions: [permission] }) === undefined,
    )
    this.#pending.push({ ...asked, permissions, id, page, settle: finish, also })
    this.#onChange()
  }
}
