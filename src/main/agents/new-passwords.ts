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
  constructor(vault: Vault, desk: LoginDesk, given: GivenPasswords) {
    this.#vault = vault
    this.#desk = desk
    this.#given = given
  }

  isWaiting(agent: Agent): boolean {
    return this.#desk.unconfirmedBy(agent).length > 0
  }

  /** The account with that name whose password the agent has to confirm. */
  find(agent: Agent, name: string): LoginInfo | undefined {
    return this.#desk
      .unconfirmedBy(agent)
      .find((one) => one.name.toLowerCase() === name.toLowerCase())
  }

  /** The account the password is for, once the person lets the agent go on; null for a new one. */
  async allow(
    agent: Agent,
    { origin, account: name, username = '', length, symbols }: Wanted,
    login: LoginInfo | null,
    target?: LoginPromptTarget,
  ): Promise<LoginInfo | null> {
    if (login) {
      if (login.isChanging && !this.#desk.isClaimedBy(agent, login.id)) {
        throw new AgentError(
          `"${login.name}" has a changed password that this agent cannot confirm. Call login with it: that finds out which password the site has. Or ask the person to save the account.`,
        )
      }
      if (login.isChanging && (length !== undefined || symbols !== undefined)) {
        throw new AgentError(
          `"${login.name}" already has a new password waiting. If the site refused it, call confirm_password with accepted false, then set_password with the rules.`,
        )
      }
      mustBeYes(
        await this.#desk.allowChange(agent, login, HUMAN_WAIT, target),
        `change the password of "${login.name}"`,
        `Nobody can see this hidden browser. The person has to allow it with its window open.`,
      )
      return login
    }
    /** The one with that nickname that the agent may write over, read again after any wait. */
    const ownUnconfirmed = (): LoginInfo | null => {
      const known = this.#vault
        .list(origin)
        .find((one) => one.name.toLowerCase() === name.toLowerCase())
      if (known && !this.#desk.isUnproven(agent, known.id)) {
        throw new AgentError(
          `"${known.name}" is already saved for ${origin}. Use login, choose another nickname, or give change to replace its password.`,
        )
      }
      return known ?? null
    }
    ownUnconfirmed()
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
    return ownUnconfirmed()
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
    let login: LoginInfo | null = null
    if (change && known) {
      if (await this.#desk.change(agent, known.id, fresh)) login = known
    } else {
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
        'The permission does not cover this account any more, or the person changed it. Call set_password again.',
      )
    }
    const current = change ? (before?.password ?? '') : ''
    if (current !== '') this.#given.add(current, origins)
    const password: NewPassword = { isChange: change, origins, current, fresh }
    const isFilled = await page.fillNewPassword(password).catch(() => false)
    if (!isFilled) {
      if (!tried) await this.#desk.settlePassword(agent, login.id, false)
      throw new AgentError(
        'The page changed or did not take the password. Read it and call set_password again.',
      )
    }
    return login.name
  }

  /** So that no account is left between two passwords. */
  remindOf(agent: Agent): string[] {
    return this.#desk
      .unconfirmedBy(agent)
      .map(
        ({ name }) =>
          `The new password of "${name}" is not confirmed yet: once the page shows whether the site took it, call confirm_password`,
      )
  }
}
