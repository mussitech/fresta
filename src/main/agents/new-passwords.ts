import type { LoginInfo } from '../../shared/logins.ts'
import { generatePassword } from '../vault/generate-password.ts'
import type { LoginDesk, LoginPromptTarget } from '../vault/login-desk.ts'
import type { Vault } from '../vault/vault.ts'
import { AgentError } from './agent-error.ts'
import type { AgentPage } from './agent-page.ts'
import type { Agent } from './agents.ts'
import { HUMAN_WAIT, mustBeYes } from './consent.ts'
import type { GivenPasswords } from './given.ts'
import type { NewPassword } from './new-password.ts'

/** What an agent asked for, on the form it is at. */
interface Wanted {
  origin: string
  account: string
  change: boolean
  username?: string | undefined
  length?: number | undefined
  symbols?: boolean | undefined
}

/** The passwords the browser makes up for agents, until each site is known to have its own. */
export class NewPasswords {
  readonly #vault: Vault
  readonly #desk: LoginDesk
  readonly #given: GivenPasswords
  /** The accounts whose new password each agent still has to confirm. */
  readonly #unconfirmed = new Map<string, Set<string>>()

  constructor(vault: Vault, desk: LoginDesk, given: GivenPasswords) {
    this.#vault = vault
    this.#desk = desk
    this.#given = given
  }

  isWaiting(agent: Agent): boolean {
    return (this.#unconfirmed.get(agent.id)?.size ?? 0) > 0
  }

  /** The account with that name whose password the agent has to confirm. */
  find(agent: Agent, name: string): LoginInfo | undefined {
    const waiting = this.#unconfirmed.get(agent.id)
    return this.#vault
      .list()
      .find((one) => waiting?.has(one.id) && one.name.toLowerCase() === name.toLowerCase())
  }

  /** The account the password is for, once the person lets the agent go on; null for a new one. */
  async allow(
    agent: Agent,
    { origin, account: name, username = '' }: Wanted,
    login: LoginInfo | null,
    target?: LoginPromptTarget,
  ): Promise<LoginInfo | null> {
    if (login) {
      mustBeYes(
        await this.#desk.allowChange(agent, login, HUMAN_WAIT, target),
        `change the password of "${login.name}"`,
        `Nobody can see this hidden browser. The person has to allow it with its window open.`,
      )
      return login
    }
    const logins = this.#vault.list(origin)
    const known = logins.find((one) => one.name.toLowerCase() === name.toLowerCase()) ?? null
    if (known && !this.#desk.isUnproven(agent, known.id)) {
      throw new AgentError(
        `"${known.name}" is already saved for ${origin}. Use login, choose another nickname, or give change to replace its password.`,
      )
    }
    if (username === '') {
      throw new AgentError(
        'Give the username: the email or name that the new account signs in with.',
      )
    }
    mustBeYes(
      await this.#desk.allowNew(agent, { origin, name, username }, HUMAN_WAIT, target),
      `create an account on ${origin}`,
      `Nobody can see this hidden browser. The person has to allow it with its window open, or let agents create accounts in Settings, Agents.`,
    )
    return known
  }

  /** Saves the password first and fills it in after: the site never has one that nobody knows. */
  async fill(
    agent: Agent,
    page: AgentPage,
    { origin, account, change, username = '', ...rules }: Wanted,
    known: LoginInfo | null,
  ): Promise<string> {
    const before = known && this.#vault.reveal(known.id)
    // The one already tried may be in the site after all: another only when its rules ask for it.
    const tried = change ? before?.next : before?.password
    const hasRules = rules.length !== undefined || rules.symbols !== undefined
    const fresh = tried && !hasRules ? tried : generatePassword(rules)
    const { domains, origin: home } = this.#vault.siteFor(origin)
    const origins = [home, ...domains]
    this.#given.add(fresh, origins)
    let login = known
    if (change && known) await this.#vault.setNext(known.id, fresh)
    else {
      login = await this.#desk.create(agent, {
        ...(known && { id: known.id }),
        origin,
        name: account,
        username,
        kind: 'password',
        password: fresh,
        code: '',
      })
    }
    if (!login) {
      throw new AgentError(
        'The person allowed one account, and it is not this one. Call set_password again to ask.',
      )
    }
    const current = change ? (before?.password ?? '') : ''
    if (current !== '') this.#given.add(current, origins)
    const password: NewPassword = { isChange: change, origins, current, fresh }
    const isFilled = await page.fillNewPassword(password).catch(() => false)
    if (!isFilled) {
      const [saved] = this.#vault.list(origin).filter(({ id }) => id === login.id)
      if (saved && !tried) await this.#desk.settlePassword(agent, saved, false)
      throw new AgentError(
        'The page changed or did not take the password. Read it and call set_password again.',
      )
    }
    const waiting = this.#unconfirmed.get(agent.id) ?? new Set()
    this.#unconfirmed.set(agent.id, waiting.add(login.id))
    return login.name
  }

  /** So that no account is left between two passwords. */
  remindOf(agent: Agent): string[] {
    const waiting = this.#unconfirmed.get(agent.id)
    if (!waiting) return []
    return this.#vault
      .list()
      .filter(({ id }) => waiting.has(id))
      .map(
        ({ name }) =>
          `The new password of "${name}" is not confirmed yet: once the page shows whether the site took it, call confirm_password`,
      )
  }

  /** The site took the password, or did not. */
  async settle(agent: Agent, login: LoginInfo, accepted: boolean): Promise<void> {
    if (!login.isChanging && !this.#desk.isUnproven(agent, login.id)) return
    await this.#desk.settlePassword(agent, login, accepted)
    this.#unconfirmed.get(agent.id)?.delete(login.id)
  }

  clear(): void {
    this.#unconfirmed.clear()
  }
}
