import { readsAsAnother, sameName, twinOf, type LoginInfo } from '../../shared/logins.ts'
import { generatePassword } from '../vault/generate-password.ts'
import type { LoginDesk } from '../vault/login-desk.ts'
import type { LoginPromptTarget } from '../vault/prompt-targets.ts'
import type { Vault } from '../vault/vault.ts'
import { AgentError, PersonHasControl } from './agent-error.ts'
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
  /** The most characters the field takes; null when it says no limit. */
  longest: number | null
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
    return this.#unconfirmed(agent).length > 0
  }

  /** The accounts with that name whose password the agent may confirm. */
  find(agent: Agent, name: string): LoginInfo[] {
    return this.#desk.claimedBy(agent).filter((one) => sameName(one.name, name))
  }

  /** The account the password is for, once the person lets the agent go on; null for a new one. */
  async allow(
    agent: Agent,
    { origin, account: name, username = '', length, symbols }: Wanted,
    login: LoginInfo | null,
    target?: LoginPromptTarget,
  ): Promise<LoginInfo | null> {
    if (login) {
      const claim = this.#desk.claimOf(agent, login.id)
      if (claim && !claim.isOwn) {
        throw new AgentError(
          `Another agent gave "${login.name}" a password that it has not confirmed, so this one cannot change it. Ask the person, or call login with it to find out whether it works.`,
        )
      }
      if (!claim && login.isChanging) {
        throw new AgentError(
          `"${login.name}" has a changed password that this agent cannot confirm. Call login with it: that finds out which password the site has. Or ask the person to type the right password into the account.`,
        )
      }
      // A changed password is written over only once it is settled, a new account's once refused.
      if (login.isChanging && (length !== undefined || symbols !== undefined)) {
        throw new AgentError(
          `"${login.name}" already has a new password waiting. If the site refused it, call confirm_password with accepted false, then set_password with the rules.`,
        )
      }
      if (!login.isChanging) this.#checkRoom(login)
      mustBeYes(
        await this.#desk.allowChange(agent, login, HUMAN_WAIT, target),
        `change the password of "${login.name}"`,
        'account',
        `Nobody can see this hidden browser. The person has to allow it with its window open.`,
      )
      return login
    }
    /** The one with that nickname that the agent may write over, read again after any wait. */
    const ownUnconfirmed = (): LoginInfo | null => {
      const known = this.#vault.list(origin).find((one) => sameName(one.name, name))
      const claim = known && this.#desk.claimOf(agent, known.id)
      if (known && !(claim?.isOwn && claim.isNew)) {
        throw new AgentError(
          `"${known.name}" is already saved for ${origin}. Use login, choose another nickname, or give change to replace its password.`,
        )
      }
      // Refused before the person is asked for what could not be saved.
      const twin = known ? undefined : twinOf(this.#vault.list(origin), name)
      if (twin) throw new AgentError(readsAsAnother(name, twin.name))
      const hasRules = length !== undefined || symbols !== undefined
      const isOther = known !== undefined && username !== '' && username !== known.username
      if (known && (hasRules || isOther) && !known.isRefused) {
        throw new AgentError(
          `"${known.name}" already has a password waiting, for the username it was created with. If the site refused it, call confirm_password with accepted false, then set_password with the rules.`,
        )
      }
      if (known && (hasRules || isOther)) this.#checkRoom(known)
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
      'site',
      `Nobody can see this hidden browser. The person has to allow it with its window open, or let agents create accounts in Settings, Agents.`,
    )
    return ownUnconfirmed()
  }

  /** Saves the password first and fills it in after: the site never has one that nobody knows. */
  async fill(
    agent: Agent,
    page: AgentPage,
    wanted: Wanted,
    known: LoginInfo | null,
  ): Promise<string> {
    const { origin, account, change, username = '' } = wanted
    const before = known && this.#vault.reveal(known.id)
    // The one already tried may be in the site after all.
    const tried = (change ? before?.next : before?.password) ?? null
    const fresh = this.#passwordFor(wanted, known, tried)
    const { domains, origin: home } = this.#vault.siteFor(origin)
    const origins = [home, ...domains]
    this.#given.add(fresh, origins)
    const claim =
      change && known
        ? await this.#desk.change(agent, known.id, fresh)
        : await this.#desk.create(agent, {
            ...(known && { id: known.id }),
            origin,
            name: account,
            username,
            kind: 'password',
            password: fresh,
            code: '',
          })
    if (!claim) {
      throw new AgentError(
        'The permission does not cover this account any more, or the person changed it. Call set_password again.',
      )
    }
    const current = change ? (before?.password ?? '') : ''
    if (current !== '') this.#given.add(current, origins)
    const password: NewPassword = { isChange: change, origins, current, fresh }
    // Null is the only proof that the page got nothing: an error is none.
    const isTaken = await page.fillNewPassword(password).catch(async (error: unknown) => {
      if (!(error instanceof PersonHasControl)) return false
      // It refuses before anything is sent to the page, which so has nothing of a new one.
      if (!tried) await this.#desk.withdraw(claim)
      throw error
    })
    if (isTaken === null) {
      if (!tried) await this.#desk.withdraw(claim)
      throw new AgentError(
        'The page changed and nothing was filled in. Read it and call set_password again.',
      )
    }
    if (!isTaken) {
      throw new AgentError(
        'The page did not say it took the whole password, so it stays saved and waits. Read the page: if the fields are filled, send the form and call confirm_password; if not, call set_password again.',
      )
    }
    return claim.login.name
  }

  /**
   * The one already tried, unless the agent gives rules for another, or signs up with another
   * username after the site refused the account.
   */
  #passwordFor(
    { change, longest, length, symbols, username = '' }: Wanted,
    known: LoginInfo | null,
    tried: string | null,
  ): string {
    const isOther = !change && username !== '' && username.trim() !== known?.username
    const isAnew = isOther && known?.isRefused === true
    if (known && tried && !isAnew && length === undefined && symbols === undefined) {
      if (!change && known.isRefused) {
        throw new AgentError(
          `The site refused "${known.name}" with that password. Read what it asks for and call set_password with its length and symbols.`,
        )
      }
      if (longest !== null && tried.length > longest) {
        throw new AgentError(
          `The password waiting for "${known.name}" does not fit this field. If the site refused it, call confirm_password with accepted false, then set_password with the rules.`,
        )
      }
      return tried
    }
    // Only what the agent asked for is a rule; the field's limit just keeps a new one within it.
    const withinField = longest !== null && longest < 20 ? longest : undefined
    return generatePassword({ symbols, length: length ?? withinField })
  }

  /** Before the person is asked for a password that could not be set aside. */
  #checkRoom({ id, name }: LoginInfo): void {
    if (!this.#vault.isFull(id)) return
    throw new AgentError(
      `"${name}" already keeps all the other passwords it can, and its site may have any of them, so no new one is made. Ask the person to remove the account and save it again with the right password.`,
    )
  }

  /** The accounts whose password the agent still has to confirm. */
  #unconfirmed(agent: Agent): LoginInfo[] {
    return this.#desk
      .claimedBy(agent)
      .filter(({ isChanging, isRefused }) => isChanging || !isRefused)
  }

  /** So that no account is left between two passwords. */
  remindOf(agent: Agent): string[] {
    return this.#unconfirmed(agent).map(
      ({ name }) =>
        `The new password of "${name}" is not confirmed yet: once the page shows whether the site took it, call confirm_password`,
    )
  }
}
