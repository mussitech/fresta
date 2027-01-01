import { brandNameOf, hostOf, isLocalHost } from './address.ts'
import type { AgentAccounts, Settings } from './settings.ts'
import { apart, quotedName, UNMARKED } from './unseen.ts'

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
  /**
   * An agent asked for it, and it still has the name or the username that agent gave. Only for the
   * labels: no permission, sign-in, password change or clean-up rule reads it.
   */
  namedByAgent?: boolean
  /** A new password waits until the site takes it; the old one is still in use. */
  isChanging: boolean
  /** The agent that created it said the site did not. */
  isRefused: boolean
  /** How many passwords are set aside for it; missing when there is none. */
  setAside?: number
  /** How often those changed since the browser started; missing when they did not. */
  setAsideRevision?: number
  /** How often its secrets changed since the browser started; missing when neither did. */
  revisions?: Revisions
}

export interface Revisions {
  password: number
  code: number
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
  /** Null for every agent; otherwise the one program and folder. */
  agent: { name: string; folder: string } | null
  /** The account it is limited to; null for the whole site. */
  account: { id: string; name: string } | null
  /** When it was given; null for one from before dates were kept. */
  at: number | null
}

/** What Settings, Agents, has chosen for all agents. */
export interface Choices {
  agentAccounts: AgentAccounts
  agentUploads: Settings['agentUploads']
  agentDownloads: Settings['agentDownloads']
}

/** The same, for what is done with accounts. */
export const isAccountAllowedByChoice = (
  action: 'sign-in' | 'create',
  level: AgentAccounts,
): boolean => (action === 'sign-in' ? level !== 'ask' : level === 'create')

/** Whether the choice in Settings, Agents, for all agents allows this by itself. */
export function isAllowedByChoice(
  action: AgentAction,
  { agentAccounts, agentUploads, agentDownloads }: Choices,
): boolean {
  if (action === 'sign-in' || action === 'create') {
    return isAccountAllowedByChoice(action, agentAccounts)
  }
  return (action === 'upload' ? agentUploads : agentDownloads) === 'any-site'
}

const STILL_ALLOWED = ['no', 'choice', 'permission', 'part'] as const

/**
 * What still allows what a removed permission did: nothing, the choice for all agents, other
 * permissions, or one of those only part of it.
 */
export type StillAllowed = (typeof STILL_ALLOWED)[number]

export const isStillAllowed = (value: unknown): value is StillAllowed =>
  STILL_ALLOWED.some((one) => one === value)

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

/** What a permission of a whole site must be to sign in: creating covers what agents created. */
export const signInSiteActions = (byAgent: boolean): readonly AgentAction[] =>
  byAgent ? ['sign-in', 'create'] : ['sign-in']

export type AccessScreen = 'agents/accounts' | 'agents/permissions'

/**
 * Everything that lets agents sign in to an account without asking, and each screen where one of
 * those is taken back: what the person is shown, by the rule that decides for an agent.
 */
export function signInAccessOf(
  permissions: readonly AgentPermission[],
  login: Pick<LoginInfo, 'id' | 'origin' | 'byAgent'>,
  level: AgentAccounts,
): { isChosen: boolean; grants: AgentPermission[]; screens: AccessScreen[] } {
  const siteActions = signInSiteActions(login.byAgent)
  // A permission of one program to create accounts, from 1.1.0, signs in to none.
  const grants = permissionsToUse(permissions, login).filter(({ action, agent }) =>
    agent === null ? siteActions.includes(action) : action === 'sign-in',
  )
  const isChosen = isAccountAllowedByChoice('sign-in', level)
  const screens: AccessScreen[] = []
  if (isChosen) screens.push('agents/accounts')
  if (grants.length > 0) screens.push('agents/permissions')
  return { isChosen, grants, screens }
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
  /** The account this request of an agent already saved, while not all it asked for is done. */
  savedId?: string
  /** Which of the forms agents asked for this is: each one starts clean. */
  asked?: number
  origin: string
  name: string
  username: string
  kind: LoginKind
  password: string
  /** What changes for the whole site along with the account. */
  site?: SiteDetails
  /** The key a site shows when 2FA is set up: base32 or an otpauth:// address. */
  code: string
  /** What the editor showed, so that only what the person changed is saved. */
  shown?: ShownAccount
}

/** What an editor showed of an account. For a secret, its revision: never the secret. */
export interface ShownAccount extends SiteDetails, Revisions {
  name: string
  username: string
  kind: LoginKind
}
export type AccountField = keyof ShownAccount

const FIELDS = [
  'name',
  'username',
  'kind',
  'password',
  'code',
  'group',
  'env',
  'domains',
] as const satisfies readonly (keyof ShownAccount)[]

/** What the person typed or chose in a field, and the account as it was shown when they did. */
export interface Edit {
  value: string
  was: ShownAccount
}
export type Edits = ReadonlyMap<AccountField, Edit>

/**
 * What an editor sends of how the account signs in, and what the person had seen. A field left alone
 * follows the saved account, but not what they acted on: a typed password keeps its field, and it and
 * a choice of email are compared with the passwords of that moment.
 */
export function editedSignIn(
  edits: Edits,
  now: ShownAccount,
): { kind: LoginKind; password: string; shown: ShownAccount } {
  const shown: ShownAccount = { ...now }
  for (const [field, { was }] of edits) Object.assign(shown, { [field]: was[field] })
  const chosen = edits.get('kind')
  const typed = edits.get('password')
  const picked = chosen?.value
  const kind: LoginKind =
    picked === 'password' || picked === 'email' ? picked : typed ? 'password' : now.kind
  if (typed && !chosen) shown.kind = typed.was.kind
  if (chosen && kind === 'email') {
    shown.password = Math.min(shown.password, chosen.was.password)
  }
  return { kind, password: kind === 'password' ? (typed?.value ?? '') : '', shown }
}

/**
 * The edits after the person typed or chose `value` in a field while the account is as `now`.
 * `shows` is what that field holds for an account.
 */
export function typedInto(
  edits: Edits,
  field: AccountField,
  value: string,
  now: ShownAccount,
  shows: (account: ShownAccount) => string,
): Edits {
  const fields = new Map(edits)
  // A choice is made on what is on screen now; typing goes on from what it began with.
  const was = field === 'kind' ? now : (fields.get(field)?.was ?? now)
  // Back to what it showed is no change.
  const isBack = field === 'password' || field === 'code' ? value === '' : value === shows(was)
  if (isBack) {
    fields.delete(field)
    // Back to signing in by email, which has no password field: what was typed goes with it.
    if (field === 'kind' && value === 'email') fields.delete('password')
  } else fields.set(field, { value, was })
  return fields
}

/** What the person changed in the editor. An empty secret keeps the saved one. */
function changedBy(form: LoginForm, shown: ShownAccount): Record<AccountField, boolean> {
  const { site } = form
  const isOther = (field: keyof SiteDetails): boolean =>
    site !== undefined && String(site[field]) !== String(shown[field])
  return {
    name: form.name.trim() !== shown.name,
    username: form.username.trim() !== shown.username,
    // A typed password is also a word on how the account signs in.
    kind: form.kind !== shown.kind || (form.kind === 'password' && form.password !== ''),
    // Signing in by email takes the saved password away.
    password: form.kind === 'password' ? form.password !== '' : shown.kind === 'password',
    code: form.code.trim() !== '',
    group: isOther('group'),
    env: isOther('env'),
    domains: isOther('domains'),
  }
}

/** The fields the person changed that were changed elsewhere too, to something else. */
export function conflictsOf(
  form: LoginForm,
  shown: ShownAccount,
  now: ShownAccount,
): AccountField[] {
  const typed: Partial<ShownAccount> = {
    name: form.name.trim(),
    username: form.username.trim(),
    kind: form.kind,
    ...form.site,
  }
  const changed = changedBy(form, shown)
  return FIELDS.flatMap((field) => {
    const isChanged = changed[field]
    const isElsewhere = String(now[field]) !== String(shown[field])
    // A secret cannot be compared: any other change of it counts. Except that by email there is none.
    const isSame =
      field === 'password'
        ? form.kind === 'email' && now.kind === 'email'
        : field !== 'code' && String(typed[field]) === String(now[field])
    return isChanged && isElsewhere && !isSame ? [field] : []
  })
}

/** What to write: what the person changed, over the account as it is now. */
export function mergedForm(form: LoginForm, shown: ShownAccount, now: ShownAccount): LoginForm {
  const changed = changedBy(form, shown)
  const { site } = form
  return {
    ...form,
    name: changed.name ? form.name : now.name,
    username: changed.username ? form.username : now.username,
    kind: changed.kind ? form.kind : now.kind,
    ...(site && {
      site: {
        group: changed.group ? site.group : now.group,
        env: changed.env ? site.env : now.env,
        domains: changed.domains ? site.domains : now.domains,
      },
    }),
  }
}

/** The field of a sign-in form that the person is in. */
export type FieldKind = 'username' | 'password' | 'code'
/** The accounts offered next to that field; `chosen` is the one the arrow keys are on, or -1. */
export interface FillOffer {
  kind: FieldKind
  logins: LoginInfo[]
  chosen: number
  /** What `agentMarkIn` says of each of `logins`, by id. */
  marks: Partial<Record<string, AgentMark>>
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
/** The saved account a question is about, as the person tells it from others. */
interface AskedAbout {
  name: string
  username: string
  /** As `agentMarkIn` says, when the question is read. */
  agentMark?: AgentMark | null
}
/** What an agent asks for, and waits for. */
export type AgentPrompt = AskedLogin & { agentId: string; agent: string } & (
    | ({ kind: 'use'; folder: string; env: string } & AskedAbout)
    | { kind: 'files'; paths: string[] }
    | { kind: 'download'; names: string[] }
    | { kind: 'new'; folder: string; name: string; username: string }
    | ({ kind: 'change'; folder: string; env: string } & AskedAbout)
    /**
     * When the question is read: `saved` is how many accounts the site has, and `isNameTaken`
     * whether one of them reads as `name`.
     */
    | { kind: 'add'; name: string; username: string; saved?: number; isNameTaken?: boolean }
  )
/** A saved account as the card to save one names it. No secret is in it. */
export interface ShownOwner {
  id: string
  name: string
  username: string
  /** How often its password changed, as `revisions` counts. */
  revision: number
}

/**
 * The account a typed username and nickname point at, for the card and for the write. Without a
 * nickname, the only one with that username. With one, the one with both: a nickname it does not
 * have names another account, so what was typed is saved as a new one and no password is written
 * over.
 */
export function ownerOf<Account extends Pick<ShownOwner, 'name' | 'username'>>(
  accounts: readonly Account[],
  username: string,
  nickname: string,
): Account | undefined {
  const typed = username.trim()
  if (typed === '') return undefined
  const named = accounts.filter((account) => account.username === typed)
  if (nameKey(nickname) === '') return named.length === 1 ? named[0] : undefined
  return named.find((account) => sameName(account.name, nickname))
}

/** What the browser offers after the person signed in by hand. */
export type SavePrompt = AskedLogin &
  (
    | {
        kind: 'save'
        username: string
        hasPassword: boolean
        /** When the question is read: how many accounts the host has, and those of the site. */
        saved?: number
        accounts?: (ShownOwner & { hasSavedPassword: boolean; agentMark: AgentMark | null })[]
        /** The account the card named changed before the press: a new one is saved. */
        isCopy?: boolean
      }
    | {
        kind: 'update'
        username: string
        name: string
        /** False for an account saved with an email only: saving replaces no password. */
        hasSavedPassword: boolean
        agentMark?: AgentMark | null
        /** The account is no longer as the card took it: a new one is saved. */
        isCopy?: boolean
      }
  )
export type LoginPrompt = AgentPrompt | SavePrompt

export const isAgentPrompt = (prompt: LoginPrompt): prompt is AgentPrompt =>
  prompt.kind !== 'save' && prompt.kind !== 'update'

export type LoginAnswer =
  | { type: 'no' }
  /** `isCopy`: the card to update had said that a new account is saved. */
  | { type: 'now'; isCopy?: boolean }
  | { type: 'always' }
  /** The account just used; without a nickname it gets one from its username. */
  /** `over` is the account the card said this changes: no other one is written over. */
  | { type: 'save'; username: string; name: string; over?: ShownOwner | undefined }
  /** The account an agent asked for. */
  /** `name` is another nickname, once the one the agent gave was refused. */
  | { type: 'fill'; username: string; password: string; allowAgents: boolean; name?: string }

const UNREAD = new RegExp(String.raw`[\p{Default_Ignorable_Code_Point}${UNMARKED}]`, 'gu')

/** How a name reads at a glance, whatever its letter forms, case, spaces and unseen signs are. */
export const readingOf = (text: string): string =>
  text.normalize('NFKC').replace(UNREAD, '').replace(/\s+/gu, ' ').trim().toLowerCase()

/** The one of these accounts that a new one with this name would pass for. */
export const twinOf = <Account extends { name: string }>(
  accounts: readonly Account[],
  name: string,
): Account | undefined => accounts.find((other) => readingOf(other.name) === readingOf(name))

/** A nickname as the vault keeps it: 60 characters, with no blank left at the cut. */
export const keptName = (name: string): string => name.trim().slice(0, 60).trim()

/** What tells two nicknames apart: blanks around and letter case do not count. */
export const nameKey = (name: string): string => name.trim().toLowerCase()

/** Whether two nicknames are of one account. */
export const sameName = (one: string, other: string): boolean => nameKey(one) === nameKey(other)

/** An account name in a line of the agent's log. */
export const inLog = (name: string): string => apart(quotedName(name, ''))

/** Said to the agent that chose such a name. */
export const readsAsAnother = (name: string, other: string): string =>
  `"${name}" reads the same as "${other}", already saved for this site. Choose another nickname: one that differs in more than spaces, letter case or letter forms.`

/** The other accounts of the host: http and https of one read alike to the person. */
export function othersOnHost<Account extends Pick<LoginInfo, 'id' | 'origin'>>(
  login: Pick<LoginInfo, 'id' | 'origin'>,
  accounts: readonly Account[],
): Account[] {
  const host = hostOf(login.origin)
  return accounts.filter((other) => other.id !== login.id && hostOf(other.origin) === host)
}

/** What an agent had to do with an account: it created it, or it asked for it and chose its words. */
export type AgentMark = 'made' | 'asked'

/**
 * Whether the screens say that an agent created this account, or asked for it: wherever the host has
 * another that it could be taken for, whatever their names. An account alone there has no such label.
 * Made once for a list: each host is worked out once, and none while no account asks.
 */
export function agentMarkIn(
  accounts: readonly Pick<LoginInfo, 'id' | 'origin'>[],
): (login: Pick<LoginInfo, 'origin' | 'byAgent' | 'namedByAgent'>) => AgentMark | null {
  let onHost: Map<string, number> | undefined
  const countByHost = (): Map<string, number> => {
    const counts = new Map<string, number>()
    for (const { origin } of accounts) {
      const host = hostOf(origin)
      counts.set(host, (counts.get(host) ?? 0) + 1)
    }
    return counts
  }
  return ({ origin, byAgent, namedByAgent }) => {
    const mark = byAgent ? 'made' : namedByAgent === true ? 'asked' : null
    if (mark === null) return null
    onHost ??= countByHost()
    return (onHost.get(hostOf(origin)) ?? 0) > 1 ? mark : null
  }
}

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
