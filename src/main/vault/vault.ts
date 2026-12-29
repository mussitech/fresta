import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import {
  ENVIRONMENTS,
  siteOf,
  type LoginForm,
  type LoginInfo,
  type SiteInfo,
} from '../../shared/logins.ts'
import { codeAt, parseCodeKey } from './one-time-code.ts'

/** Turns text into something only this computer's user can read back. */
export interface Cipher {
  /** Why it cannot be used here, if it cannot. */
  problem: () => Promise<string | null>
  encrypt: (text: string) => Promise<Buffer>
  decrypt: (data: Buffer) => Promise<string>
}

/** Who asks, in the words the person sees. */
export interface Asker {
  readonly client: string
  /** All of it: two projects can end in the same name. */
  readonly folder: string
  readonly name: string
}

interface Grant {
  client: string
  folder: string
  label: string
}

interface Login extends LoginForm {
  id: string
  grants: Grant[]
}

interface Contents {
  version: 1
  logins: Login[]
  /** Missing in files from before sites could be configured. */
  sites?: SiteInfo[]
}

/** The spelling already in use, so that "dev" and "Dev" are one. */
function spelled(input: string, known: string[]): string {
  const text = input.trim().slice(0, 40)
  return known.find((other) => other.toLowerCase() === text.toLowerCase()) ?? text
}

/** The accounts of the person, in one encrypted file. */
export class Vault {
  readonly #path: string
  readonly #cipher: Cipher
  #logins: Login[] = []
  #sites: SiteInfo[] = []
  /** Each change starts from the result of the one before. */
  #queue: Promise<void>
  #isReadable = true
  #isOpen = false

  constructor(path: string, cipher: Cipher) {
    this.#path = path
    this.#cipher = cipher
    this.#queue = this.#load()
      .catch((error: unknown) => {
        this.#isReadable = false
        console.error('The accounts cannot be read:', error)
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

  saveSite(site: SiteInfo): Promise<void> {
    return this.#change((logins) => ({ logins, sites: this.#sitesWith(site, logins) }))
  }

  /** Without any secret. Empty until `ready`, and when the file cannot be read. */
  list(origin?: string): LoginInfo[] {
    const home = origin === undefined ? undefined : this.homeOf(origin)
    return this.#logins
      .filter((login) => home === undefined || login.origin === home)
      .map(({ id, origin: site, name, username, kind, code, grants }) => ({
        id,
        origin: site,
        name,
        username,
        kind,
        hasCode: code !== '',
        allowed: [...new Set(grants.map((grant) => grant.label))],
      }))
  }

  /** Adds an account, or changes the one whose id is in the form. */
  async save(form: LoginForm): Promise<LoginInfo> {
    const typed = siteOf(form.origin)
    const name = form.name.trim().slice(0, 60)
    const username = form.username.trim()
    const code = form.code.trim()
    if (typed === null) throw new Error('That is not the address of a site.')
    if (name === '') throw new Error('Give the account a nickname.')
    // A router, for one, asks only for a password.
    if (username === '' && form.kind === 'email') throw new Error('Fill in the email.')
    if (code !== '' && !parseCodeKey(code)) throw new Error('That is not a 2FA key.')
    const id = form.id ?? randomUUID()
    await this.#change((logins) => {
      const origin = this.homeOf(typed)
      const known = logins.find((login) => login.id === id)
      if (form.id !== undefined && known?.origin !== origin) {
        throw new Error('That account is no longer there.')
      }
      const isTaken = logins.some(
        (login) =>
          login !== known &&
          login.origin === origin &&
          login.name.toLowerCase() === name.toLowerCase(),
      )
      if (isTaken) throw new Error(`There is already an account called "${name}" on this site.`)
      const password = form.kind === 'email' ? '' : form.password || (known?.password ?? '')
      if (form.kind === 'password' && password === '') throw new Error('Fill in the password.')
      // Whoever could use another account must ask again for this one.
      const grants = known?.username === username ? known.grants : []
      const login = {
        id,
        origin,
        name,
        username,
        kind: form.kind,
        password,
        code: code || (known?.code ?? ''),
        grants,
      }
      const changed = known
        ? logins.map((other) => (other === known ? login : other))
        : [...logins, login]
      if (!form.site) return { logins: changed }
      return { logins: changed, sites: this.#sitesWith({ ...form.site, origin }, changed) }
    })
    const saved = this.list().find((login) => login.id === id)
    if (!saved) throw new Error('The account was not saved.')
    return saved
  }

  setPassword(id: string, password: string): Promise<void> {
    return this.#edit(id, (login) => ({ ...login, password, kind: 'password' }))
  }

  remove(id: string): Promise<void> {
    return this.#change((logins) => ({ logins: logins.filter((login) => login.id !== id) }))
  }

  allow(id: string, { client, folder, name }: Asker): Promise<void> {
    const grant = { client, folder, label: `${name.replace(/ \d+$/, '')} in ${folder}` }
    return this.#edit(id, (login) => ({ ...login, grants: [...login.grants, grant] }))
  }

  /** By the name in `allowed`, which is what the person saw. */
  revoke(id: string, agent: string): Promise<void> {
    return this.#edit(id, (login) => ({
      ...login,
      grants: login.grants.filter((grant) => grant.label !== agent),
    }))
  }

  isAllowed(id: string, { client, folder }: Asker): boolean {
    const login = this.#logins.find((candidate) => candidate.id === id)
    return (
      login?.grants.some((grant) => grant.client === client && grant.folder === folder) ?? false
    )
  }

  /** What must never come back from the pages of a site. */
  passwordsOf(origin: string): { passwords: string[]; origins: string[] } {
    const site = this.siteFor(origin)
    const own = this.#logins.filter((login) => login.origin === site.origin)
    return {
      passwords: own.map(({ password }) => password).filter((password) => password !== ''),
      origins: [site.origin, ...site.domains],
    }
  }

  /** The account with its secrets: only for filling a page in. */
  reveal(id: string): { username: string; password: string; code: (() => string) | null } {
    const login = this.#logins.find((candidate) => candidate.id === id)
    if (!login) throw new Error('That account is no longer there.')
    const key = parseCodeKey(login.code)
    return {
      username: login.username,
      password: login.password,
      code: key && (() => codeAt(key, Date.now())),
    }
  }

  #sitesWith({ origin, group, env, domains }: SiteInfo, logins: Login[]): SiteInfo[] {
    if (!logins.some((login) => login.origin === origin)) {
      throw new Error('That site has no accounts.')
    }
    const others = this.#sites.filter((site) => site.origin !== origin)
    const associated = new Set<string>()
    for (const text of domains) {
      const domain = siteOf(text)
      if (domain === null) throw new Error(`"${text}" is not the address of a site.`)
      if (domain === origin) continue
      const { host } = new URL(domain)
      // Its accounts would be out of reach, or it would be unclear which ones to use.
      if (logins.some((login) => login.origin === domain)) {
        throw new Error(`${host} has accounts of its own.`)
      }
      const owner = others.find((site) => site.domains.includes(domain))
      if (owner) throw new Error(`${host} already belongs to ${new URL(owner.origin).host}.`)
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
    return this.#change((logins) => ({
      logins: logins.map((login) => (login.id === id ? edit(login) : login)),
    }))
  }

  async #load(): Promise<void> {
    if (!existsSync(this.#path)) return
    const text = await this.#cipher.decrypt(readFileSync(this.#path))
    const { logins, sites = [] } = JSON.parse(text) as Contents
    // Grants from before folders counted could be for any project with that name: asks again.
    this.#logins = logins.map((login) => ({
      ...login,
      grants: login.grants.filter((grant) => 'folder' in grant),
    }))
    this.#sites = sites
  }

  #change(change: (logins: Login[]) => Omit<Contents, 'version'>): Promise<void> {
    const changed = this.#queue.then(async () => {
      // Never replaces a file it could not read: the accounts may still be good in it.
      if (!this.#isReadable) throw new Error('The saved accounts could not be opened.')
      const problem = await this.#cipher.problem()
      if (problem !== null) throw new Error(problem)
      const { logins, sites: all = this.#sites } = change(this.#logins)
      // A site goes with its last account: nobody could see what it still claims.
      const sites = all.filter((site) => logins.some((login) => login.origin === site.origin))
      const contents: Contents = { version: 1, logins, sites }
      const data = await this.#cipher.encrypt(JSON.stringify(contents))
      writeFileSync(`${this.#path}.tmp`, data, { mode: 0o600 })
      renameSync(`${this.#path}.tmp`, this.#path)
      this.#logins = logins
      this.#sites = sites
    })
    this.#queue = changed.catch(() => undefined)
    return changed
  }
}
