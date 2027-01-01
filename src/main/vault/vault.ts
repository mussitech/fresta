import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import {
  ENVIRONMENTS,
  nicknameOf,
  isFileAction,
  siteOf,
  conflictsOf,
  readingOf,
  mergedForm,
  readsAsAnother,
  twinOf,
  type Revisions,
  type ShownAccount,
  type AgentAction,
  type FileAction,
  type AgentPermission,
  type LoginForm,
  type LoginInfo,
  type SiteInfo,
} from '../../shared/logins.ts'
import { originOfCsvUrl, type CsvLoginRow } from './csv.ts'
import { codeAt, parseCodeKey, type CodeGenerator } from './one-time-code.ts'
import { quotedName } from '../../shared/unseen.ts'
import { codeOf } from '../error-code.ts'
import { texts } from '../language.ts'
import { writeFileAtomic } from '../profiles.ts'

/** Turns text into something only this computer's user can read back. */
export interface Cipher {
  /** Why it cannot be used here, if it cannot. */
  problem: () => Promise<string | null>
  encrypt: (text: string) => Promise<Buffer>
  decrypt: (data: Buffer) => Promise<string>
  /** Written with a key that anyone has: to be written again with the system's own. */
  isExposed?: (data: Buffer) => boolean
  /** Only the system keyring has its key: it stays closed while the keyring does. */
  needsKeyring?: (data: Buffer) => boolean
}

/** No password can be kept safely here now. The message is for the person. */
export class CannotSaveError extends Error {}

/** Who asks, in the words the person sees. */
export interface Asker {
  readonly client: string
  /** All of it: two projects can end in the same name. */
  readonly folder: string
  readonly name: string
}

/** What an agent asked an account to be called, and whose it is. */
export type Asked = Pick<LoginForm, 'name' | 'username'>

/**
 * What an agent chose of an account. Versions that did not keep it leave only `byAgent`: then the
 * agent that created it chose both.
 */
const agentsWordsOf = ({
  namedByAgent,
  byAgent,
  name,
  username,
}: Login): Partial<Asked> | undefined => namedByAgent ?? (byAgent ? { name, username } : undefined)

interface Grant {
  client: string
  folder: string
  label: string
  /** It may also create other accounts on this site. Only grants from 1.1.0 and before have it. */
  canAdd?: boolean
  /** Missing in grants from before dates were kept. */
  at?: number
}

/** "Always on this site": for every agent and every account of the site. */
interface SiteGrant {
  origin: string
  action: AgentAction
  /** Missing in the upload rules from before 1.1.1, which kept no date. */
  at?: number
}

interface Login extends LoginForm {
  id: string
  grants: Grant[]
  /**
   * Grants from 1.1.0 whose "sign in" the person removed and whose "create accounts" they kept. Apart,
   * so that an older version does not read them as grants to sign in.
   */
  adders?: Grant[]
  byAgent?: boolean
  /**
   * What an agent that asked for the account chose, of what the account still has. Only for the
   * labels: no rule reads it.
   */
  namedByAgent?: Partial<Asked>
  /**
   * Digest of the password the person typed or imported. Theirs only while it is that of the one in
   * use: an older version keeps this field when it changes the password.
   */
  typedByPerson?: string
  /** A password given to the site that it has not taken yet. */
  next?: string
  /** A sign-in saw the site refuse the one waiting: the one in use is tried first. */
  nextRefused?: true
  /** What an agent or a sign-in put aside: the site may have any of them. */
  discarded?: string[]
  /** The agent that created it said the site did not. */
  isRefused?: true
}

interface Contents {
  version: 1
  logins: Login[]
  /** Missing in files from before sites could be configured. */
  sites?: SiteInfo[]
  /** Missing in files from before 1.1.1, which ignores it: going back asks again. */
  permissions?: SiteGrant[]
}

interface Secrets {
  username: string
  password: string
  /** A newer password, which the site may have or not. */
  next: string | null
  isNextRefused: boolean
  discarded: string[]
  code: CodeGenerator | null
}

/** What a sign-in that worked showed about the passwords of its account. */
export type SignedIn = 'promoted' | 'dropped' | 'current' | 'nothing'

/** An account as it was seen: what is typed goes over it only while it is still so. */
export interface Seen {
  readonly id: string
  readonly name: string
  readonly username: string
  readonly password: string
  /** For the labels of a copy, should the account be gone. */
  readonly agentsWords?: Partial<Asked> | undefined
}

/**
 * Whether this is still the account a card showed, or already holds the password to be written:
 * only then is it written over.
 */
const isStill = (login: Login | undefined, origin: string, seen: Seen, password: string): boolean =>
  login?.origin === origin &&
  login.name === seen.name &&
  login.username === seen.username &&
  (login.password === seen.password || login.password === password)

/**
 * The account to write over, as it was seen. It is written only while it is still so, or already
 * holds what is typed: else what is typed is a new one. A card says which of the two it offered:
 * `'over'` writes that one or nothing, and `'new'` never writes it.
 */
export type Over = Seen & { readonly only?: 'over' | 'new' }

/** The account a card showed changed before the write: nothing was written. */
export class ChangedSinceSeenError extends Error {}

/** `base`, or with a number after it: the vault ignores letter case and keeps 60 characters. */
export function freeName(base: string, taken: ReadonlySet<string>, separator: string): string {
  let name = base.slice(0, 60).trim()
  for (let count = 2; taken.has(name.toLowerCase()); count++) {
    const suffix = `${separator}${count}`
    name = `${base.slice(0, 60 - suffix.length).trim()}${suffix}`
  }
  return name
}

/** The spelling already in use, so that "dev" and "Dev" are one. */
function spelled(input: string, known: string[]): string {
  const text = input.trim().slice(0, 40)
  return known.find((other) => other.toLowerCase() === text.toLowerCase()) ?? text
}

const permissionId = (
  origin: string,
  action: AgentAction,
  agent: { name: string; folder: string } | null,
  account: string | null,
): string => JSON.stringify([origin, action, agent && [agent.name, agent.folder], account])

/**
 * How many passwords set aside an account keeps. None is dropped: when there is no room, no new one
 * is made.
 */
export const MOST_SET_ASIDE = 10

const withoutAdding = (grant: Grant): Grant => {
  const rest = { ...grant }
  delete rest.canAdd
  return rest
}

const withAdders = (login: Login, adders: Grant[]): Login => {
  const rest = { ...login }
  delete rest.adders
  return adders.length === 0 ? rest : { ...rest, adders }
}

/** What lets programs create accounts on the site of this one. */
const addingGrants = ({ grants, adders = [] }: Login): Grant[] => [
  ...grants.filter(({ canAdd }) => canAdd),
  ...adders,
]

/** The program of a grant, whose label is "<program> in <folder>". */
const programOf = ({ label, folder }: Grant): string =>
  label.endsWith(` in ${folder}`) ? label.slice(0, -` in ${folder}`.length) : label

const withoutNext = (login: Login): Login => {
  const rest = { ...login }
  delete rest.next
  delete rest.nextRefused
  return rest
}

const withoutRefusal = (login: Login): Login => {
  const rest = { ...login }
  delete rest.isRefused
  return rest
}

/** The one waiting takes the place of the one in use. */
const promoted = (login: Login, next: string): Login => ({
  ...withoutRefusal(withoutNext(login)),
  password: next,
  kind: 'password',
})

const digestOf = (password: string): string =>
  createHash('sha256').update(password).digest('base64')

/** Every password an account holds: the one in use, the one waiting and those set aside. */
const passwordsIn = ({ password, next = '', discarded = [] }: Login): string[] =>
  [password, next, ...discarded].filter((one) => one !== '')

/** The person typed or imported the one in use, and so knows it. Unknown means no. */
const isTypedByPerson = ({ password, typedByPerson }: Login): boolean =>
  typedByPerson === digestOf(password)

/**
 * The rule of every write: no password that may be the only copy is lost with it. The one waiting and
 * those set aside stay, here or as the one in use. So does the one replaced, unless the person typed
 * it, no agent is writing and the one waiting is not taking its place. Only `neverSent`, which no page
 * got, goes.
 */
function keepingPasswords(before: Login, after: Login, neverSent?: string): Login {
  const isKept = !isTypedByPerson(before) || after.byAgent || after.password === before.next
  const passwords = [
    ...(before.discarded ?? []),
    ...(after.discarded ?? []),
    before.next === neverSent ? '' : (before.next ?? ''),
    isKept ? before.password : '',
  ]
  const aside = [...new Set(passwords)].filter(
    (password) => password !== '' && password !== after.password && password !== after.next,
  )
  const rest = { ...after }
  delete rest.discarded
  const kept = aside.length === 0 ? rest : { ...rest, discarded: aside }
  // What says who typed a password goes with that password.
  if (!passwordsIn(kept).some((one) => digestOf(one) === kept.typedByPerson)) {
    delete kept.typedByPerson
  }
  return kept
}

/**
 * Whether no new password may be made. One place stays free: the new one is not the person's, so it
 * is set aside too when they type over it.
 */
const hasNoRoom = ({ discarded = [] }: Login): boolean => discarded.length >= MOST_SET_ASIDE - 1

const withoutSetAside = (login: Login): Login => {
  const rest = { ...login }
  delete rest.discarded
  return rest
}

/** How often each secret changed, counted from what was read. */
function revisionsOf(
  before: { login: Login; info: LoginInfo } | undefined,
  login: Login,
): Revisions {
  const { password = 0, code = 0 } = before?.info.revisions ?? {}
  if (!before) return { password, code }
  const { login: old } = before
  const isNewPassword = old.password !== login.password || old.next !== login.next
  return {
    password: password + (isNewPassword ? 1 : 0),
    code: code + (old.code !== login.code ? 1 : 0),
  }
}

/** How often the passwords set aside changed, counted from what was read. */
function asideRevisionOf(
  before: { login: Login; info: LoginInfo } | undefined,
  { discarded = [] }: Login,
): number {
  if (!before) return 0
  const { setAsideRevision = 0 } = before.info
  const isSame = JSON.stringify(before.login.discarded ?? []) === JSON.stringify(discarded)
  return setAsideRevision + (isSame ? 0 : 1)
}

/** Without any secret. */
const infoOf = (
  { id, origin, name, username, kind, ...login }: Login,
  revisions: Revisions,
  aside: number,
): LoginInfo => ({
  id,
  origin,
  name,
  username,
  kind,
  hasCode: login.code !== '',
  byAgent: login.byAgent === true,
  ...(Object.values(login.namedByAgent ?? {}).length > 0 && { namedByAgent: true }),
  isChanging: login.next !== undefined,
  isRefused: login.isRefused === true,
  ...(login.discarded && { setAside: login.discarded.length }),
  ...(aside > 0 && { setAsideRevision: aside }),
  ...((revisions.password > 0 || revisions.code > 0) && { revisions }),
})

/** One entry for each thing allowed, however many grants say it. */
function listedPermissions(logins: Login[], sites: SiteGrant[]): AgentPermission[] {
  const listed = new Map<string, AgentPermission>()
  const add = (entry: Omit<AgentPermission, 'id'>): void => {
    const { origin, action, agent, account } = entry
    const id = permissionId(origin, action, agent, account?.id ?? null)
    listed.set(id, { id, ...entry })
  }
  for (const { origin, action, at = null } of sites) {
    add({ origin, action, agent: null, account: null, at })
  }
  const grantee = (grant: Grant) => ({ name: programOf(grant), folder: grant.folder })
  for (const login of logins) {
    const { id, origin, name, grants } = login
    for (const grant of grants) {
      const { at = null } = grant
      add({ origin, action: 'sign-in', agent: grantee(grant), account: { id, name }, at })
    }
    for (const grant of addingGrants(login)) {
      const { at = null } = grant
      add({ origin, action: 'create', agent: grantee(grant), account: null, at })
    }
  }
  return [...listed.values()]
}

/** Anything damaged is left out: it then asks again. */
function siteGrantsOf(value: unknown): SiteGrant[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry: unknown): SiteGrant[] => {
    if (typeof entry !== 'object' || entry === null) return []
    const { origin, action, at }: { origin?: unknown; action?: unknown; at?: unknown } = entry
    if (typeof origin !== 'string') return []
    if (typeof at === 'number') {
      const isKnown =
        action === 'sign-in' || action === 'create' || action === 'upload' || action === 'download'
      return isKnown ? [{ origin, action, at }] : []
    }
    // Only an upload rule from before dates were kept comes without one.
    return at === undefined && action === 'upload' ? [{ origin, action }] : []
  })
}

/** The accounts of the person, in one encrypted file. */
export class Vault {
  readonly #path: string
  readonly #cipher: Cipher
  #logins: Login[] = []
  /** By id, and built on each write with what may be listed: the screen asks often. */
  #accounts = new Map<string, { login: Login; info: LoginInfo }>()
  #listed: AgentPermission[] = []
  #sites: SiteInfo[] = []
  #permissions: SiteGrant[] = []
  /** Each change starts from the result of the one before. */
  #queue: Promise<void>
  #isReadable = true
  #isKeyringClosed = false
  #isOpen = false

  constructor(path: string, cipher: Cipher) {
    this.#path = path
    this.#cipher = cipher
    this.#queue = this.#load()
      .catch((error: unknown) => {
        this.#isReadable = false
        // Never the message: a parse error quotes the decrypted text.
        const name = error instanceof Error ? error.name : typeof error
        console.error('The accounts cannot be read:', name)
      })
      .then(() => {
        this.#isOpen = true
      })
  }

  /** Resolves once the accounts were read. The system may ask the person for permission first. */
  get ready(): Promise<void> {
    return this.#queue
  }

  /** Until then the list is empty because nobody could read it yet, not for lack of accounts. */
  get isOpen(): boolean {
    return this.#isOpen
  }

  /** False when the file is there and could not be read. Meaningful once `ready`. */
  get isReadable(): boolean {
    return this.#isReadable
  }

  /** Why it could not be read: nothing is wrong with the file, the keyring is closed. */
  get isKeyringClosed(): boolean {
    return this.#isKeyringClosed
  }

  /** Throws what a write would, so that nobody types a password that cannot be saved. */
  async checkCanSave(): Promise<void> {
    const problem = await this.#cipher.problem()
    if (problem !== null) throw new CannotSaveError(problem)
  }

  /**
   * Writes the accounts again with the system's key, where they were written with the one anyone
   * has. While the system gives none, and when the write fails, the file stays as it was.
   */
  reseal(): Promise<void> {
    const done = this.#queue.then(async () => {
      if (!this.#isReadable || !existsSync(this.#path)) return
      const data = readFileSync(this.#path)
      if (!this.#cipher.isExposed?.(data) || (await this.#cipher.problem()) !== null) return
      const text = await this.#cipher.decrypt(data)
      const sealed = await this.#cipher.encrypt(text)
      // The old one is replaced only by one that reads back the same.
      if ((await this.#cipher.decrypt(sealed)) !== text) throw new Error('Read back differently')
      writeFileAtomic(this.#path, sealed)
    })
    this.#queue = done.catch((error: unknown) => {
      console.error(`The accounts were not written again (${codeOf(error)})`)
    })
    return this.#queue
  }

  /** The site whose accounts serve this origin: another one when it is an associated domain. */
  homeOf(origin: string): string {
    return this.#sites.find(({ domains }) => domains.includes(origin))?.origin ?? origin
  }

  siteFor(origin: string): SiteInfo {
    const home = this.homeOf(origin)
    const known = this.#sites.find((site) => site.origin === home)
    return known ?? { origin: home, group: '', env: '', domains: [] }
  }

  sites(): SiteInfo[] {
    return this.#sites
  }

  /** Moves the accounts too when the address is another one, with all they hold. */
  saveSite(site: SiteInfo, address = site.origin): Promise<void> {
    const origin = siteOf(address)
    if (origin === null) return Promise.reject(new Error(texts().vault.notASite))
    return this.#change((logins) => {
      if (origin === site.origin) return { logins, sites: this.#sitesWith(site, logins) }
      const { host } = new URL(origin)
      const there = new Set(
        logins.filter((login) => login.origin === origin).map(({ name }) => name.toLowerCase()),
      )
      const twin = logins.find(
        (login) => login.origin === site.origin && there.has(login.name.toLowerCase()),
      )
      if (twin) throw new Error(texts().vault.taken(quotedName(twin.name, host)))
      const others = this.#sites.filter((other) => other.origin !== site.origin)
      const owner = others.find(({ domains }) => domains.includes(origin))
      if (owner) throw new Error(texts().vault.belongsTo(host, new URL(owner.origin).host))
      // A 1.1.0 grant to create accounts was for its own site, not for one with accounts already.
      const moved = logins.map((login) => {
        if (login.origin !== site.origin) return login
        if (there.size === 0) return { ...login, origin }
        return { ...withAdders(login, []), origin, grants: login.grants.map(withoutAdding) }
      })
      // The site permissions go with it; of two for the same thing, the older stays. Onto an address
      // with accounts of its own they do not: nobody said "always" for those.
      // What was said about files was said about that address: it stays there.
      const moves = (grant: SiteGrant): boolean =>
        grant.origin === site.origin && !isFileAction(grant.action)
      const permissions = this.#permissions
        .filter((grant) => there.size === 0 || !moves(grant))
        .map((grant) => (moves(grant) ? { ...grant, origin } : grant))
        .sort((one, other) => (one.at ?? 0) - (other.at ?? 0))
        .filter(
          (grant, index, all) =>
            all.findIndex(
              (other) => other.origin === grant.origin && other.action === grant.action,
            ) === index,
        )
      // It may join accounts that are there already: what their site had stays.
      const known = this.#sites.find((other) => other.origin === origin)
      const joined = {
        origin,
        group: site.group || (known?.group ?? ''),
        env: site.env || (known?.env ?? ''),
        domains: [...site.domains, ...(known?.domains ?? [])],
      }
      const sites = this.#sitesWith(joined, moved)
      return {
        logins: moved,
        sites: sites.filter((other) => other.origin !== site.origin),
        permissions,
      }
    })
  }

  /** Without any secret. Empty until `ready`, and when the file cannot be read. */
  list(origin?: string): LoginInfo[] {
    const all = [...this.#accounts.values()].map(({ info }) => info)
    if (origin === undefined) return all
    const home = this.homeOf(origin)
    return all.filter((info) => info.origin === home)
  }

  /** The account as it is now, without any secret. */
  find(id: string): LoginInfo | undefined {
    return this.#accounts.get(id)?.info
  }

  /** Whether `save` would write `password` over the account seen, and not as a new one. */
  isAsSeen(seen: Seen, origin: string, password: string): boolean {
    return isStill(this.#accounts.get(seen.id)?.login, this.homeOf(origin), seen, password)
  }

  /** The account as an editor shows it. */
  #shownNow({ id, origin, name, username, kind }: Login): ShownAccount {
    const { password = 0, code = 0 } = this.#accounts.get(id)?.info.revisions ?? {}
    const { group, env, domains } = this.siteFor(origin)
    return { name, username, kind, password, code, group, env, domains }
  }

  /**
   * Only what the person changed in the editor is written. Nothing is, when one of those was changed
   * elsewhere meanwhile: they choose, seeing both.
   */
  #edited(form: LoginForm, known: Login): LoginForm {
    const { shown } = form
    if (!shown) return form
    const now = this.#shownNow(known)
    if (conflictsOf(form, shown, now).length > 0) throw new Error(texts().vault.changedElsewhere)
    return mergedForm(form, shown, now)
  }

  /**
   * Adds an account, or changes the one whose id is in the form. With `over`, see `Over`: a write
   * it does not allow throws `ChangedSinceSeenError`. `asked` is there when the person saves what
   * an agent asked for.
   */
  async save(form: LoginForm, byAgent = false, over?: Over, asked?: Asked): Promise<LoginInfo> {
    const typed = siteOf(form.origin)
    const name = form.name.trim().slice(0, 60)
    const code = form.code.trim()
    if (typed === null) throw new Error(texts().vault.notASite)
    if (name === '') throw new Error(texts().vault.noNickname)
    // A router, for one, asks only for a password.
    if (form.username.trim() === '' && form.kind === 'email') throw new Error(texts().vault.noEmail)
    if (code !== '' && !parseCodeKey(code)) throw new Error(texts().vault.notACodeKey)
    let id = over?.id ?? form.id ?? randomUUID()
    await this.#change((logins) => {
      const origin = this.homeOf(typed)
      let known = logins.find((login) => login.id === id)
      const wanted = known && !over ? this.#edited(form, known) : form
      const username = wanted.username.trim()
      let nickname = wanted.name.trim().slice(0, 60)
      const isChanged = over !== undefined && !isStill(known, origin, over, form.password)
      if (isChanged && over.only === 'over') {
        throw new ChangedSinceSeenError(texts().vault.changedElsewhere)
      }
      if (over && (isChanged || over.only === 'new')) {
        id = randomUUID()
        known = undefined
        const there = logins.filter((login) => login.origin === origin)
        nickname = freeName(name, new Set(there.map((login) => login.name.toLowerCase())), '-')
      }
      // An account that was to be changed must still be there.
      if ((id === form.id || id === over?.id) && known?.origin !== origin) {
        throw new Error(texts().vault.gone)
      }
      const isTaken = logins.some(
        (login) =>
          login !== known &&
          login.origin === origin &&
          login.name.toLowerCase() === nickname.toLowerCase(),
      )
      if (isTaken) {
        throw new Error(texts().vault.taken(quotedName(nickname, new URL(origin).host)))
      }
      // What the agent asked for or created, or, later, what is left of it. A new one whose name
      // was already taken keeps the agent's word, with a number.
      const before = known ? agentsWordsOf(known) : over?.agentsWords
      const given = asked ?? (byAgent ? form : before)
      const isAgentsWord = (chosen: string | undefined, now: string): boolean =>
        chosen !== undefined && readingOf(chosen) === readingOf(now)
      // Only a nickname is kept cut short; a username is compared whole.
      const chosenName = given?.name?.trim().slice(0, 60)
      const hasAgentsName = isAgentsWord(chosenName, known ? nickname : name)
      // The person tells accounts apart by eye; what they name themselves is theirs. Here, where
      // writes take turns, two names that read alike cannot both get in.
      if (!known && (byAgent || (asked !== undefined && hasAgentsName))) {
        const there = logins.filter((login) => login.origin === origin)
        const twin = twinOf(there, nickname)
        if (twin) {
          const host = new URL(origin).host
          throw new Error(
            byAgent
              ? readsAsAnother(nickname, twin.name)
              : texts().vault.readsAs(quotedName(nickname, host), quotedName(twin.name, host)),
          )
        }
      }
      const namedByAgent: Partial<Asked> = {
        ...(hasAgentsName && { name: nickname }),
        ...(username !== '' && isAgentsWord(given?.username, username) && { username }),
      }
      const password = wanted.kind === 'email' ? '' : wanted.password || (known?.password ?? '')
      if (wanted.kind === 'password' && password === '') throw new Error(texts().vault.noPassword)
      const isSame = wanted.password === '' && wanted.kind === 'password'
      // With another username, or a password typed by the person, it is no longer the agent's.
      const isAgents = byAgent || (isSame && known?.byAgent === true && known.username === username)
      // Whoever could use another account, or the one an agent made, must ask again for this one.
      const isTakenOver = known?.byAgent === true && !isAgents
      const isGranted = known?.username === username && !isTakenOver
      const grants = isGranted ? (known?.grants ?? []) : []
      const adders = isGranted ? (known?.adders ?? []) : []
      // The editor sends none by email; one that comes anyway is kept, never dropped.
      const unused = wanted.kind === 'email' ? wanted.password : ''
      if (byAgent && known && known.password !== password) this.#checkRoom(known)
      // One the vault already had, in any account, may have been made up and only copied from here.
      const held = logins.flatMap(passwordsIn)
      const isNews = !byAgent && wanted.password !== '' && !held.includes(wanted.password)
      const typedByPerson = isNews && !unused ? digestOf(password) : known?.typedByPerson
      const login: Login = {
        id,
        origin,
        name: nickname,
        username,
        kind: wanted.kind,
        password,
        code: code || (known?.code ?? ''),
        grants,
        ...(adders.length > 0 && { adders }),
        ...(unused !== '' && { discarded: [unused] }),
        ...(isAgents && { byAgent: true }),
        // Kept when nothing is left, so that the person's words are never taken for the agent's.
        ...(given && { namedByAgent }),
        ...(typedByPerson !== undefined && { typedByPerson }),
        ...(isSame && known?.next !== undefined && { next: known.next }),
        ...(isSame && known?.nextRefused && { nextRefused: true }),
      }
      const changed = known
        ? logins.map((other) => (other === known ? login : other))
        : [...logins, login]
      if (!wanted.site) return { logins: changed }
      return { logins: changed, sites: this.#sitesWith({ ...wanted.site, origin }, changed) }
    })
    const saved = this.find(id)
    if (!saved) throw new Error(texts().vault.notSaved)
    return saved
  }

  /** Imports parsed CSV logins in one atomic encrypted write, skipping exact duplicates. */
  async importLogins(
    rows: readonly CsvLoginRow[],
  ): Promise<{ added: number; skipped: number; failed: number }> {
    let added = 0
    let skipped = 0
    let failed = 0
    await this.#change((logins) => {
      const seen = new Set(
        logins.map((login) =>
          JSON.stringify([this.homeOf(login.origin), login.username, login.password]),
        ),
      )
      const takenByOrigin = new Map<string, Set<string>>()
      for (const login of logins) {
        const home = this.homeOf(login.origin)
        let names = takenByOrigin.get(home)
        if (!names) {
          names = new Set()
          takenByOrigin.set(home, names)
        }
        names.add(login.name.toLowerCase())
      }
      const pickName = (origin: string, rawBase: string): string => {
        let names = takenByOrigin.get(origin)
        if (!names) {
          names = new Set()
          takenByOrigin.set(origin, names)
        }
        const base = rawBase.slice(0, 60).trim() || new URL(origin).hostname.slice(0, 60)
        const candidate = freeName(base, names, ' ')
        names.add(candidate.toLowerCase())
        return candidate
      }

      const held = new Set(logins.flatMap(passwordsIn))
      const imported: Login[] = []
      for (const row of rows) {
        const typed = originOfCsvUrl(row.url)
        if (typed === null || row.password.trim() === '') {
          failed++
          continue
        }
        const origin = this.homeOf(typed)
        const username = row.username.trim()
        const dedupeKey = JSON.stringify([origin, username, row.password])
        if (seen.has(dedupeKey)) {
          skipped++
          continue
        }
        seen.add(dedupeKey)
        const baseName = row.name.trim() || nicknameOf(username, origin)
        const name = pickName(origin, baseName)
        const rawCode = row.code.trim()
        const code = rawCode !== '' && parseCodeKey(rawCode) !== null ? rawCode : ''
        imported.push({
          id: randomUUID(),
          origin,
          name,
          username,
          kind: 'password',
          password: row.password,
          ...(!held.has(row.password) && { typedByPerson: digestOf(row.password) }),
          code,
          grants: [],
        })
        added++
      }

      if (imported.length === 0) return { logins }
      return { logins: [...logins, ...imported] }
    })
    return { added, skipped, failed }
  }

  /**
   * Keeps a new password next to the one in use, until it is known which of them the site has. One
   * already waiting is never written over: the site may have it.
   */
  setNext(id: string, next: string): Promise<void> {
    return this.#edit(id, (login) => {
      if (login.next !== undefined) return login
      this.#checkRoom(login)
      return { ...login, next }
    })
  }

  /** A sign-in saw the site refuse the one waiting. It stays. */
  refuseNext(id: string, next: string): Promise<void> {
    return this.#edit(id, (login) =>
      login.next === next && !login.nextRefused ? { ...login, nextRefused: true } : login,
    )
  }

  /** What the agent that created it says of whether the site did. */
  setRefused(id: string, isRefused: boolean): Promise<void> {
    return this.#edit(id, (login) => {
      if ((login.isRefused === true) === isRefused) return login
      return isRefused ? { ...login, isRefused } : withoutRefusal(login)
    })
  }

  /** No room left to set one more aside. */
  isFull(id: string): boolean {
    const login = this.#accounts.get(id)?.login
    return login !== undefined && hasNoRoom(login)
  }

  /** What its agent says of the one waiting. */
  settleNext(id: string, accepted: boolean): Promise<void> {
    return this.#edit(id, (login) => {
      if (login.next === undefined) return login
      return accepted ? promoted(login, login.next) : withoutNext(login)
    })
  }

  /**
   * Takes back a changed password that never reached the page, if it still is the one waiting and
   * `isHeld` when this is written. False when it was left.
   */
  async withdrawNext(id: string, next: string, isHeld: () => boolean): Promise<boolean> {
    let isWithdrawn = false
    await this.#change(
      (logins) => {
        const edited = logins.map((login) => {
          if (login.id !== id || login.next !== next || !isHeld()) return login
          isWithdrawn = true
          return withoutNext(login)
        })
        return { logins: isWithdrawn ? edited : logins }
      },
      { neverSent: next },
    )
    return isWithdrawn
  }

  /**
   * Takes back a new account the page got nothing of, if it still holds exactly what was saved and
   * `isHeld` when this is written. False when it was left.
   */
  async withdrawNew(
    { id, origin, name, username }: LoginInfo,
    password: string,
    isHeld: () => boolean,
  ): Promise<boolean> {
    let isWithdrawn = false
    await this.#change((logins) => {
      const left = logins.filter(
        (login) =>
          login.id !== id ||
          login.origin !== origin ||
          login.name !== name ||
          login.username !== username ||
          login.password !== password ||
          login.next !== undefined ||
          login.discarded !== undefined ||
          !isHeld(),
      )
      isWithdrawn = left.length < logins.length
      return { logins: isWithdrawn ? left : logins }
    })
    return isWithdrawn
  }

  /**
   * What a sign-in that worked with `typed` shows, judged against the account as it is when written:
   * a sign-in may have begun before a change. The one waiting goes only when this sign-in saw it
   * `refused` and nobody `isHeld` to confirm it.
   */
  async signedIn(
    id: string,
    { typed, refused }: { typed: string; refused: string | null },
    isHeld: () => boolean,
  ): Promise<SignedIn> {
    let outcome: SignedIn = 'nothing'
    await this.#edit(id, (login) => {
      if (typed !== login.next && typed !== login.password) return login
      // The site has the account after all.
      const proven = login.isRefused ? withoutRefusal(login) : login
      if (typed === login.next) {
        outcome = 'promoted'
        return promoted(proven, typed)
      }
      if (login.next === undefined) {
        outcome = 'current'
      } else if (login.next === refused && !isHeld()) {
        outcome = 'dropped'
        return withoutNext(proven)
      }
      return proven
    })
    return outcome
  }

  /**
   * The person throws away the passwords set aside for an account: the only write that loses one of
   * them with the account still there. The one in use and the one waiting stay. `shown` is the
   * `setAsideRevision` of the list they saw: nothing goes once it changed.
   */
  clearSetAside(id: string, shown: number): Promise<void> {
    return this.#change(
      (logins) => {
        const account = this.#accounts.get(id)?.info
        if (!account) throw new Error(texts().vault.gone)
        if ((account.setAsideRevision ?? 0) !== shown) {
          throw new Error(texts().vault.setAsideChanged)
        }
        const cleared = logins.map((login) =>
          login.id === id && login.discarded ? withoutSetAside(login) : login,
        )
        return { logins: cleared.every((one, index) => one === logins[index]) ? logins : cleared }
      },
      { cleared: id },
    )
  }

  remove(id: string): Promise<void> {
    return this.#change((logins) => ({ logins: logins.filter((login) => login.id !== id) }))
  }

  /**
   * One account for one program in one folder: what an agent gets for what it creates. Nothing when
   * what allows it no longer `stands` once this is written.
   */
  allow(id: string, { client, folder, name }: Asker, stands = () => true): Promise<void> {
    const label = `${name.replace(/ \d+$/, '')} in ${folder}`
    return this.#edit(id, (login) => {
      if (!stands()) return login
      const others = login.grants.filter((one) => one.client !== client || one.folder !== folder)
      const before = login.grants.find((one) => !others.includes(one))
      // One given before dates were kept does not get one now.
      const grant: Grant = { ...(before ?? { at: Date.now() }), client, folder, label }
      return { ...login, grants: [...others, grant] }
    })
  }

  /** "Always on this site". The date of one already given stays. */
  allowSite(origin: string, action: AgentAction): Promise<void> {
    return this.#change((logins) => {
      if (this.isSiteAllowed(origin, action)) return { logins }
      const home = this.#grantedTo(origin, action)
      const grant = { origin: home, action, at: Date.now() }
      return { logins, permissions: [...this.#permissions, grant] }
    })
  }

  /** Takes in the "always send files here" that 1.1.0 kept apart, in one write. */
  adoptUploadSites(origins: string[]): Promise<void> {
    return this.#change((logins) => {
      const action: FileAction = 'upload'
      const added = origins
        .filter((origin) => !this.isSiteAllowed(origin, action))
        .map((origin) => ({ origin, action }))
      return added.length === 0
        ? { logins }
        : { logins, permissions: [...this.#permissions, ...added] }
    })
  }

  /** Files are allowed to the very address; accounts also serve the associated domains. */
  #grantedTo(origin: string, action: AgentAction): string {
    return isFileAction(action) ? origin : this.homeOf(origin)
  }

  isSiteAllowed(origin: string, action: AgentAction): boolean {
    const home = this.#grantedTo(origin, action)
    return this.#permissions.some((grant) => grant.origin === home && grant.action === action)
  }

  /** Every "always" the person gave. Empty until `ready`, and when the file cannot be read. */
  permissions(): AgentPermission[] {
    return this.#listed
  }

  removePermission(id: string): Promise<void> {
    return this.#change((logins) => ({
      permissions: this.#permissions.filter(
        ({ origin, action }) => permissionId(origin, action, null, null) !== id,
      ),
      // Only what the row said goes: a grant from 1.1.0 holds two things.
      logins: logins.map((login) => {
        const grantee = (grant: Grant) => ({ name: programOf(grant), folder: grant.folder })
        const isSignIn = (grant: Grant): boolean =>
          permissionId(login.origin, 'sign-in', grantee(grant), login.id) === id
        const isCreate = (grant: Grant): boolean =>
          permissionId(login.origin, 'create', grantee(grant), null) === id
        if (!login.grants.some(isSignIn) && !addingGrants(login).some(isCreate)) return login
        const kept = login.grants.filter((grant) => !isSignIn(grant))
        const adders = [
          ...(login.adders ?? []),
          ...login.grants.filter((grant) => grant.canAdd && isSignIn(grant)),
        ]
        const edited = {
          ...login,
          grants: kept.map((grant) => (isCreate(grant) ? withoutAdding(grant) : grant)),
        }
        return withAdders(
          edited,
          adders.filter((grant) => !isCreate(grant)),
        )
      }),
    }))
  }

  /** Every program and folder given something on this site, account by account. */
  askers(origin: string): Asker[] {
    const home = this.homeOf(origin)
    return this.#logins
      .filter((login) => login.origin === home)
      .flatMap((login) => [...login.grants, ...(login.adders ?? [])])
      .map((grant) => ({ client: grant.client, folder: grant.folder, name: programOf(grant) }))
  }

  isAllowed(id: string, { client, folder }: Asker): boolean {
    const grants = this.#accounts.get(id)?.login.grants ?? []
    return grants.some((grant) => grant.client === client && grant.folder === folder)
  }

  /** Whether the person lets it create accounts there. It ends with the accounts that say so. */
  mayAdd(origin: string, { client, folder }: Asker): boolean {
    const home = this.homeOf(origin)
    return this.#logins.some(
      (login) =>
        login.origin === home &&
        addingGrants(login).some((one) => one.client === client && one.folder === folder),
    )
  }

  /** What must never come back from the pages of a site. */
  passwordsOf(origin: string): { passwords: string[]; origins: string[] } {
    const site = this.siteFor(origin)
    const own = this.#logins.filter((login) => login.origin === site.origin)
    return { passwords: own.flatMap(passwordsIn), origins: [site.origin, ...site.domains] }
  }

  /** Only for the labels, as `namedByAgent` is. */
  agentsWords(id: string): Partial<Asked> | undefined {
    const login = this.#accounts.get(id)?.login
    return login && agentsWordsOf(login)
  }

  /** The account with its secrets: only for filling a page in. */
  reveal(id: string): Secrets {
    const login = this.#accounts.get(id)?.login
    if (!login) throw new Error(texts().vault.gone)
    const key = parseCodeKey(login.code)
    return {
      username: login.username,
      password: login.password,
      next: login.next ?? null,
      isNextRefused: login.nextRefused === true,
      discarded: login.discarded ?? [],
      code: key && { period: key.period, at: (time: number) => codeAt(key, time) },
    }
  }

  /** Only agents get here, so it is said in English. */
  #checkRoom(login: Login): void {
    if (!hasNoRoom(login)) return
    throw new Error(`"${login.name}" already keeps all the other passwords it can.`)
  }

  #sitesWith({ origin, group, env, domains }: SiteInfo, logins: Login[]): SiteInfo[] {
    if (!logins.some((login) => login.origin === origin)) {
      throw new Error(texts().vault.siteWithoutAccounts)
    }
    const others = this.#sites.filter((site) => site.origin !== origin)
    const associated = new Set<string>()
    for (const text of domains) {
      const domain = siteOf(text)
      if (domain === null) throw new Error(texts().vault.notASiteNamed(text))
      if (domain === origin) continue
      const { host } = new URL(domain)
      // Its accounts would be out of reach, or it would be unclear which ones to use.
      if (logins.some((login) => login.origin === domain)) {
        throw new Error(texts().vault.ownAccounts(host))
      }
      const owner = others.find((site) => site.domains.includes(domain))
      if (owner) throw new Error(texts().vault.belongsTo(host, new URL(owner.origin).host))
      associated.add(domain)
    }
    const site = {
      origin,
      group: spelled(
        group,
        others.map((other) => other.group),
      ),
      env: spelled(env, [...ENVIRONMENTS, ...others.map((other) => other.env)]),
      domains: [...associated],
    }
    return [...others, site]
  }

  #edit(id: string, edit: (login: Login) => Login): Promise<void> {
    return this.#change((logins) => {
      // Removed meanwhile: saying nothing would pass for having written it.
      if (!logins.some((login) => login.id === id)) throw new Error(texts().vault.gone)
      const edited = logins.map((login) => (login.id === id ? edit(login) : login))
      return { logins: edited.every((login, index) => login === logins[index]) ? logins : edited }
    })
  }

  async #load(): Promise<void> {
    if (!existsSync(this.#path)) return
    const data = readFileSync(this.#path)
    let text: string
    try {
      text = await this.#cipher.decrypt(data)
    } catch (error) {
      // A keyring that works and does not open it means another key, or a damaged file.
      this.#isKeyringClosed =
        this.#cipher.needsKeyring?.(data) === true && (await this.#cipher.problem()) !== null
      throw error
    }
    const { logins, sites = [], permissions } = JSON.parse(text) as Contents
    const read = logins.map((login) => {
      // Grants from before folders counted could be for any project with that name: asks again.
      const kept = { ...login, grants: login.grants.filter((grant) => 'folder' in grant) }
      // 1.1.0 left `byAgent` on accounts the person took over, and gave their creator a grant unasked:
      // neither is believed from its files, so agents ask again.
      if (permissions === undefined && kept.byAgent) {
        // Its words are still those an agent chose, which is all that a label says.
        kept.namedByAgent = agentsWordsOf(kept)
        delete kept.byAgent
        kept.grants = []
      }
      return kept
    })
    this.#keep(read, sites, siteGrantsOf(permissions))
  }

  #keep(logins: Login[], sites: SiteInfo[], permissions: SiteGrant[]): void {
    this.#logins = logins
    this.#sites = sites
    this.#permissions = permissions
    const before = this.#accounts
    this.#accounts = new Map(
      logins.map((login) => {
        const revisions = revisionsOf(before.get(login.id), login)
        const aside = asideRevisionOf(before.get(login.id), login)
        return [login.id, { login, info: infoOf(login, revisions, aside) }]
      }),
    )
    this.#listed = listedPermissions(logins, permissions)
  }

  /** Every write goes through here. */
  #change(
    change: (logins: Login[]) => Omit<Contents, 'version'>,
    { neverSent, cleared }: { neverSent?: string; cleared?: string } = {},
  ): Promise<void> {
    const changed = this.#queue.then(async () => {
      // Never replaces a file it could not read: the accounts may still be good in it.
      if (this.#isKeyringClosed) throw new CannotSaveError(texts().vault.keyringClosed)
      if (!this.#isReadable) throw new Error(texts().vault.unreadable)
      await this.checkCanSave()
      const {
        logins: written,
        sites: all = this.#sites,
        permissions = this.#permissions,
      } = change(this.#logins)
      if (written === this.#logins && all === this.#sites && permissions === this.#permissions) {
        return
      }
      const logins = written.map((login) => {
        const before = this.#accounts.get(login.id)?.login
        if (before === undefined || before === login) return login
        const held = login.id === cleared ? withoutSetAside(before) : before
        return keepingPasswords(held, login, neverSent)
      })
      // A site goes with its last account: nobody could see what it still claims.
      const sites = all.filter((site) => logins.some((login) => login.origin === site.origin))
      const contents: Contents = { version: 1, logins, sites, permissions }
      const data = await this.#cipher.encrypt(JSON.stringify(contents))
      writeFileAtomic(this.#path, data)
      this.#keep(logins, sites, permissions)
    })
    this.#queue = changed.catch(() => undefined)
    return changed
  }
}
