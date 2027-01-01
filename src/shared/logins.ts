import { brandNameOf, isLocalHost } from './address.ts'

/** How a site lets this account in. */
export type LoginKind = 'password' | 'email'

/** How long a password stays on screen or on the clipboard, in milliseconds. */
export const SECRET_SHOWN_FOR = 30_000

/** What its owner sees after the system has checked who is asking. */
export interface SeenPassword {
  password: string
  /** A newer one, which the site may have or not. */
  next: string | null
  /** Others, put aside by an agent or a sign-in: the site may have one of them. */
  discarded: string[]
}

/** What may be known about an account without asking its owner. */
export interface LoginInfo {
  id: string
  origin: string
  /** A nickname, such as "admin": the only name agents get. */
  name: string
  username: string
  kind: LoginKind
  hasCode: boolean
  /** An agent created it, with a password that nobody has seen. */
  byAgent: boolean
  /** A new password waits until the site takes it; the old one is still in use. */
  isChanging: boolean
  /** The agent that created it said the site did not. */
  isRefused: boolean
  /** How many passwords are set aside for it; missing when there is none. */
  setAside?: number
}

export type AgentAction = 'sign-in' | 'create' | FileAction
export type FileAction = 'upload' | 'download'

/** About files of this computer, not about accounts. */
export const isFileAction = (action: AgentAction): action is FileAction =>
  action === 'upload' || action === 'download'

/** Something the person said agents may go on doing. It never holds a username or a secret. */
export interface AgentPermission {
  /** What `remove-agent-permission` takes. */
  id: string
  origin: string
  action: AgentAction
  /** Null for every agent; otherwise the one program and folder, as "Claude in ~/my-project". */
  agent: string | null
  /** The account it is limited to; null for the whole site. */
  account: { id: string; name: string } | null
  /** When it was given; null for one from before dates were kept. */
  at: number | null
}

/** The permissions to show with an account: its own, and those of its whole site. */
export function permissionsToUse(
  permissions: readonly AgentPermission[],
  login: Pick<LoginInfo, 'id' | 'origin'>,
): AgentPermission[] {
  return permissions.filter(
    ({ origin, action, account }) =>
      !isFileAction(action) &&
      origin === login.origin &&
      (account === null || account.id === login.id),
  )
}

/** The usual environments, in order; any other name works too. */
export const ENVIRONMENTS = ['Dev', 'Staging', 'Production']

/** What all the accounts of a site share. */
export interface SiteInfo {
  origin: string
  /** Such as a client or a product; empty for none. */
  group: string
  env: string
  /** Other origins where the accounts of this site also sign in. */
  domains: string[]
}

export type SiteDetails = Omit<SiteInfo, 'origin'>

export interface LoginForm {
  /** The account being edited: an empty password or key then keeps the saved one. */
  id?: string
  origin: string
  name: string
  username: string
  kind: LoginKind
  password: string
  /** What changes for the whole site along with the account. */
  site?: SiteDetails
  /** The key a site shows when 2FA is set up: base32 or an otpauth:// address. */
  code: string
}

/** The field of a sign-in form that the person is in. */
export type FieldKind = 'username' | 'password' | 'code'
/** The accounts offered next to that field; `chosen` is the one the arrow keys are on, or -1. */
export interface FillOffer {
  kind: FieldKind
  logins: LoginInfo[]
  chosen: number
}
/** What goes into the page once the person chose; empty for what it does not get. */
export interface Fill {
  origin: string
  username: string
  password: string
  code: string
}

interface AskedLogin {
  id: number
  origin: string
}
/** What an agent asks for, and waits for. */
export type AgentPrompt = AskedLogin & { agentId: string; agent: string } & (
    | { kind: 'use'; folder: string; name: string; env: string }
    | { kind: 'files'; paths: string[] }
    | { kind: 'download'; names: string[] }
    | { kind: 'new'; folder: string; name: string; username: string }
    | { kind: 'change'; folder: string; name: string; env: string }
    | { kind: 'add'; name: string; username: string }
  )
/** What the browser offers after the person signed in by hand. */
export type SavePrompt = AskedLogin &
  (
    | { kind: 'save'; username: string; hasPassword: boolean }
    | { kind: 'update'; username: string; name: string }
  )
export type LoginPrompt = AgentPrompt | SavePrompt

export const isAgentPrompt = (prompt: LoginPrompt): prompt is AgentPrompt =>
  prompt.kind !== 'save' && prompt.kind !== 'update'

export type LoginAnswer =
  | { type: 'no' }
  | { type: 'now' }
  | { type: 'always' }
  /** The account just used; without a nickname it gets one from its username. */
  | { type: 'save'; username: string; name: string }
  /** The account an agent asked for. */
  | { type: 'fill'; username: string; password: string; allowAgents: boolean }

/** The nickname of an account that was not given one. */
export const nicknameOf = (username: string, origin: string): string =>
  username.trim().replace(/@.*/, '') || new URL(origin).hostname

/** The site an address belongs to; https unless it says otherwise. */
export function siteOf(input: string): string | null {
  const text = input.trim()
  if (text === '') return null
  const hasScheme = /^https?:\/\//i.test(text)
  const candidate = hasScheme ? text : `https://${text}`
  if (!URL.canParse(candidate)) return null
  const parsed = new URL(candidate)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (!hasScheme && isLocalHost(parsed.hostname)) return new URL(`http://${text}`).origin
  return parsed.origin
}

/** Whether an account nickname just repeats the site host (e.g. from a browser CSV export). */
export function isRedundantAccountName(name: string, host: string): boolean {
  const cleanName = name
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '')
    .replace(/^www\./, '')
  if (cleanName === '') return true
  const baseName = cleanName.replace(/\s+\d+$/, '')
  const cleanHost = host
    .trim()
    .toLowerCase()
    .replace(/^www\./, '')
  const hostNoPort = cleanHost.replace(/:\d+$/, '')
  const brand = brandNameOf(host).toLowerCase()
  const matchesHost = (candidate: string): boolean =>
    candidate !== '' && (candidate === cleanHost || candidate === hostNoPort || candidate === brand)
  return matchesHost(cleanName) || matchesHost(baseName)
}

/**
 * Primary and optional secondary display labels for an account row.
 * Avoids repeating the site host or duplicating an identical nickname and username.
 */
export function accountDisplayOf(
  login: Pick<LoginInfo, 'name' | 'username'>,
  host: string,
): { primary: string; secondary: string | null } {
  const name = login.name.trim()
  const username = login.username.trim()
  const redundant = isRedundantAccountName(name, host)
  if (username !== '') {
    if (redundant || name.toLowerCase() === username.toLowerCase()) {
      return { primary: username, secondary: null }
    }
    return { primary: name, secondary: username }
  }
  if (redundant) {
    return { primary: '', secondary: null }
  }
  return { primary: name, secondary: '' }
}

/** Filters a site's accounts against a search query across site metadata and account fields. */
export function filterSiteAccounts(
  site: SiteInfo,
  accounts: readonly LoginInfo[],
  rawQuery: string,
): LoginInfo[] {
  const needle = rawQuery.trim().toLowerCase()
  if (needle === '') return [...accounts]
  const host = URL.canParse(site.origin) ? new URL(site.origin).host : site.origin
  const siteMatches = [
    site.origin,
    host,
    brandNameOf(host),
    site.group,
    site.env,
    ...site.domains,
  ].some((field) => field.toLowerCase().includes(needle))
  if (siteMatches) return [...accounts]
  return accounts.filter(
    (login) =>
      login.name.toLowerCase().includes(needle) || login.username.toLowerCase().includes(needle),
  )
}
