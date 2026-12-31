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

export interface PermissionPageLike {
  readonly session: object
  isDestroyed(): boolean
  send(channel: string): void
  once(event: 'did-navigate' | 'destroyed', listener: () => void): unknown
  off(event: 'did-navigate' | 'destroyed', listener: () => void): unknown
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
            readonly externalURL?: string
          },
        ) => void)
      | null,
  ): void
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
interface Pending<P> extends Asked {
  id: number
  page: P
  settle: (allowed: boolean) => void
}

const schemeOf = (url = ''): string => (URL.canParse(url) ? new URL(url).protocol : '')
const originOf = (url: string): string => (URL.canParse(url) ? new URL(url).origin : 'null')
const keyOf = (rule: Omit<SiteRule, 'answer'>, scope = ''): string =>
  [scope, rule.origin, rule.permission, rule.app].join(' ')

function parse(value: unknown): SiteRule[] {
  if (!Array.isArray(value)) return []
  return (value as unknown[]).flatMap((entry) => {
    const raw: { origin?: unknown; permission?: unknown; app?: unknown } =
      typeof entry === 'object' && entry !== null ? entry : {}
    const { origin, permission, app } = raw
    if (typeof origin !== 'string' || originOf(origin) !== origin) return []
    if (typeof permission !== 'string' || !isRuleSubject(permission)) return []
    return [{ origin, permission, app: typeof app === 'string' ? app : '', answer: 'always' }]
  })
}

const defaultRuntime = <P extends PermissionPageLike>(): PermissionsRuntime<P> => ({
  getAllPages: () => [],
  systemAllows: () => Promise.resolve(true),
})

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
  #pending: Pending<P>[] = []
  #nextId = 1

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
    const scope = this.#scopes.get(page.session)
    if (scope === undefined || typeof name !== 'string' || !isPermission(name)) return null
    const known = this.#known({ origin, permissions: [name], app: '', scope })
    if (known === undefined) return 'prompt'
    return known ? 'granted' : 'denied'
  }

  /** Pages may be showing what they were told before. */
  #changed(): void {
    for (const page of this.#runtime.getAllPages()) {
      if (!page.isDestroyed() && this.#scopes.has(page.session)) page.send('permissions-changed')
    }
    this.#onChange()
  }

  /** Decides for the sites of this session too. */
  watch(session: PermissionSessionLike<P>): void {
    // What was allowed in a tab that leaves nothing behind is only for that tab, and the reverse.
    const scope = session.isPersistent() ? '' : randomUUID()
    this.#scopes.set(session, scope)
    session.setPermissionCheckHandler((_page, name, url, details) => {
      const permissions = askedBy(name, [details.mediaType])
      if (typeof permissions === 'string') return permissions === 'allow'
      return this.#known({ origin: originOf(url), permissions, app: '', scope }) === true
    })
    session.setPermissionRequestHandler((page, name, settle, details) => {
      const permissions = askedBy(name, details.mediaTypes ?? [])
      const origin = originOf(details.requestingUrl)
      if (typeof permissions === 'string' || origin === 'null') {
        settle(permissions === 'allow')
        return
      }
      // One answer per app: letting a site open one does not let it open the others.
      const app = details.externalURL !== undefined ? schemeOf(details.externalURL) : ''
      this.#ask({ origin, permissions, app, scope }, page, settle)
    })
  }

  /** Drops an ended ephemeral session so its scope and temporary rules do not linger. */
  forgetSession(session: object): void {
    const scope = this.#scopes.get(session)
    this.#scopes.delete(session)
    if (scope === undefined || scope === '') return
    const prefix = `${scope} `
    for (const key of [...this.#passing.keys()]) {
      if (key.startsWith(prefix)) this.#passing.delete(key)
    }
  }

  /** The question of the page in front of the person. */
  get prompt(): PermissionPrompt | null {
    const asked = this.#pending.find(({ page }) => !this.#isBehind(page))
    if (!asked) return null
    const { id, origin, permissions, app, scope } = asked
    return { id, origin, permissions, app, canKeep: scope === '' && !isShare(permissions) }
  }

  get rules(): SiteRule[] {
    return [...this.#rules.values()].sort((one, other) => one.origin.localeCompare(other.origin))
  }

  async answer(id: number, answer: PermissionAnswer): Promise<void> {
    const asked = this.#pending.find((pending) => pending.id === id)
    if (!asked) return
    const { origin, permissions, app, scope } = asked
    if (isShare(permissions)) {
      if (answer === 'no') this.#settle((pending) => (pending === asked ? false : undefined))
      return
    }
    if (answer !== 'no') {
      for (const permission of permissions) {
        if (!(await this.#runtime.systemAllows(permission))) {
          throw new Error(texts().permission.systemBlocks(texts().permission.names[permission]))
        }
      }
    }
    const rules = scope === '' ? this.#rules : this.#passing
    for (const permission of permissions) {
      const rule = { origin, permission, app, answer }
      rules.set(keyOf(rule, scope), rule)
    }
    this.#save()
    // The same site may be asking in other tabs too.
    this.#settle((pending) => this.#known(pending))
    this.#changed()
  }

  /** The page that waits to be shown something. */
  sharingWith(id: number): P | undefined {
    return this.#pending.find((pending) => pending.id === id && isShare(pending.permissions))?.page
  }

  /** Only `give` knows what the page may see, so nothing else can say yes. */
  share(id: number): void {
    this.#settle((pending) => (pending.id === id ? true : undefined))
  }

  /** Whether agents may send files to the site without asking. */
  takesFiles(origin: string): boolean {
    return this.#rules.has(keyOf({ origin, permission: 'files', app: '' }))
  }

  /** From now on, until the person takes it back. */
  takeFiles(origin: string): void {
    const rule: SiteRule = { origin, permission: 'files', app: '', answer: 'always' }
    this.#rules.set(keyOf(rule), rule)
    this.#save()
    this.#onChange()
  }

  /** The site has to ask again. */
  forget(rule: SiteRule): void {
    this.#rules.delete(keyOf(rule))
    this.#save()
    this.#changed()
  }

  forgetAll(): void {
    this.#rules.clear()
    this.#passing.clear()
    this.#save()
    this.#changed()
  }

  dispose(): void {
    const pending = this.#pending
    this.#pending = []
    this.#scopes.clear()
    this.#passing.clear()
    for (const item of pending) item.settle(false)
  }

  #save(): void {
    writeJson(
      this.#path,
      this.rules.filter(({ answer }) => answer === 'always'),
    )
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
    this.#onChange()
  }

  #ask(asked: Asked, page: P, settle: (allowed: boolean) => void): void {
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
    page.once('did-navigate', drop)
    page.once('destroyed', drop)
    const finish = (allowed: boolean): void => {
      page.off('did-navigate', drop)
      page.off('destroyed', drop)
      settle(allowed)
    }
    // Asked only for what is not known yet.
    const permissions = asked.permissions.filter(
      (permission) => this.#known({ ...asked, permissions: [permission] }) === undefined,
    )
    this.#pending.push({ ...asked, permissions, id, page, settle: finish })
    this.#onChange()
  }
}
