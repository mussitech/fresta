import { SECRET_SHOWN_FOR, type LoginInfo, type SeenPassword } from '../../shared/logins.ts'
import { hostOf } from '../../shared/address.ts'
import { siteLabel } from '../../shared/permissions.ts'
import { quotedName } from '../../shared/unseen.ts'
import { texts } from '../language.ts'
import type { Vault } from './vault.ts'

export interface ClipboardLike {
  readText: () => Promise<string>
  writeText: (text: string) => Promise<void>
}

/** Both ends of a long name or username: the system's prompt has room for little. */
const shortened = (text: string): string => {
  const all = Array.from(text)
  return all.length <= 32 ? text : `${all.slice(0, 20).join('')}…${all.slice(-11).join('')}`
}

/** Letters written right to left, which would move what stands around them. */
const RIGHT_TO_LEFT =
  /[\p{sc=Hebrew}\p{sc=Arabic}\p{sc=Syriac}\p{sc=Thaana}\p{sc=Nko}\p{sc=Adlam}]/u

/** One value of a sentence, its direction kept to itself. */
const apart = (text: string): string => (RIGHT_TO_LEFT.test(text) ? `\u2068${text}\u2069` : text)

/** Which account the system asks the person about. One without encryption shows it. */
const namedFor = ({ origin, name, username }: LoginInfo): string =>
  texts().personCheck.account(
    apart(shortened(quotedName(name, hostOf(origin)))),
    apart(shortened(quotedName(username, ''))),
    `${origin.startsWith('http://') ? 'http://' : ''}${siteLabel(origin)}`,
  )

/** Gives a saved password to its owner, and to nobody else at this computer. */
export class PasswordViewer<Target = unknown> {
  readonly #vault: Vault
  readonly #clipboard: ClipboardLike
  readonly #isOwner: (account: string, target?: Target) => Promise<boolean>
  /** Seeing a password and then copying it is one question, strictly scoped to this profile. */
  #confirmed = { id: '', until: 0 }
  readonly #unwipedSecrets = new Map<string, number>()
  #timer: NodeJS.Timeout | undefined
  #inFlightCopies = 0
  readonly #inFlightOps = new Set<Promise<undefined>>()
  #copyQueue: Promise<undefined> = Promise.resolve(undefined)
  #copySeq = 0
  #lastClearSeq = 0
  #clearEpoch = 0
  #pendingClear: Promise<void> | null = null
  #disposed = false

  constructor(
    vault: Vault,
    clipboard: ClipboardLike,
    isOwner: (account: string, target?: Target) => Promise<boolean>,
  ) {
    this.#vault = vault
    this.#clipboard = clipboard
    this.#isOwner = isOwner
  }

  /** Null when the person gave up, or is not the owner. */
  async see(id: string, target?: Target): Promise<SeenPassword | null> {
    if (this.#isDisposed()) return null
    const login = this.#vault.find(id)
    if (!login) throw new Error(texts().vault.gone)
    const isKnown = this.#confirmed.id === id && Date.now() < this.#confirmed.until
    if (!isKnown) {
      if (!(await this.#isOwner(namedFor(login), target))) return null
      if (this.#isDisposed()) return null
    }
    const { password, next, discarded } = this.#vault.reveal(id)
    if (!isKnown) this.#confirmed = { id, until: Date.now() + SECRET_SHOWN_FOR }
    return { password, next, discarded }
  }

  async copy(id: string, target?: Target): Promise<boolean> {
    if (this.#isDisposed()) return false
    const seen = await this.see(id, target)
    if (!seen || this.#isDisposed()) return false
    this.#inFlightCopies++
    const myEpoch = this.#clearEpoch
    const mySeq = ++this.#copySeq
    const prevClear = this.#pendingClear
    const { promise: done, resolve: finish } = Promise.withResolvers<undefined>()
    this.#inFlightOps.add(done)
    const prevTurn = this.#copyQueue
    const { promise: turnDone, resolve: releaseTurn } = Promise.withResolvers<undefined>()
    this.#copyQueue = turnDone
    try {
      await prevTurn
      if (prevClear !== null) await prevClear.catch(() => undefined)
      if (this.#isDisposed() || this.#clearEpoch !== myEpoch) return false
      await this.#clipboard.writeText(seen.password)
      for (const [secret, seq] of this.#unwipedSecrets) {
        if (seq < mySeq) this.#unwipedSecrets.delete(secret)
      }
      if (seen.password !== '') {
        this.#unwipedSecrets.set(seen.password, mySeq)
      }
      if (this.#isDisposed() || this.#clearEpoch !== myEpoch) {
        if (seen.password !== '') {
          try {
            if ((await this.#clipboard.readText()) === seen.password) {
              await this.#clipboard.writeText('')
            }
            if (this.#unwipedSecrets.get(seen.password) === mySeq) {
              this.#unwipedSecrets.delete(seen.password)
            }
          } catch {
            // Keep seen.password in #unwipedSecrets so clear() / will-quit retries until wiped.
          }
        }
        return false
      }
      clearTimeout(this.#timer)
      this.#timer = undefined
      if (seen.password !== '') {
        this.#timer = setTimeout(() => {
          this.clear().catch((error: unknown) => {
            console.error('The copied password stays on the clipboard:', error)
          })
        }, SECRET_SHOWN_FOR)
      }
      return true
    } finally {
      releaseTurn(undefined)
      this.#inFlightCopies--
      this.#inFlightOps.delete(done)
      finish(undefined)
    }
  }

  /** Whether a password of ours may still be on the clipboard or in the middle of being wiped. */
  get hasCopied(): boolean {
    return this.#unwipedSecrets.size > 0 || this.#inFlightCopies > 0 || this.#pendingClear !== null
  }

  /** Active clipboard-clear operation, if one is currently in flight. */
  get pendingClear(): Promise<void> | null {
    return this.#pendingClear
  }

  /** Takes the password off the clipboard, unless something else was copied since. */
  clear(): Promise<void> {
    if (
      this.#pendingClear !== null &&
      this.#inFlightCopies === 0 &&
      this.#copySeq === this.#lastClearSeq
    ) {
      return this.#pendingClear
    }
    const myClearEpoch = ++this.#clearEpoch
    clearTimeout(this.#timer)
    this.#timer = undefined
    const prev = this.#pendingClear
    const inFlight = [...this.#inFlightOps]
    const seqAtStart = this.#copySeq
    this.#lastClearSeq = seqAtStart
    if (prev === null && inFlight.length === 0 && this.#unwipedSecrets.size === 0) {
      return Promise.resolve()
    }
    const clearOp = (async () => {
      if (prev !== null) await prev.catch(() => undefined)
      if (inFlight.length > 0) await Promise.allSettled(inFlight)
      const targets = new Map<string, number>()
      for (const [secret, seq] of this.#unwipedSecrets) {
        if (seq <= seqAtStart) targets.set(secret, seq)
      }
      let wiped = false
      try {
        if (targets.size > 0) {
          const current = await this.#clipboard.readText()
          if (targets.has(current)) {
            await this.#clipboard.writeText('')
          }
        }
        wiped = true
      } finally {
        if (wiped) {
          for (const [secret, seq] of targets) {
            if (this.#unwipedSecrets.get(secret) === seq) {
              this.#unwipedSecrets.delete(secret)
            }
          }
        }
        if (this.#clearEpoch === myClearEpoch) {
          this.#pendingClear = null
        }
      }
    })()
    this.#pendingClear = clearOp
    return clearOp
  }

  /** Revokes any active unlock grace window, cancels pending timers, and clears copied secrets. */
  dispose(): Promise<void> {
    if (this.#disposed) return this.#pendingClear ?? Promise.resolve()
    this.#disposed = true
    this.#confirmed = { id: '', until: 0 }
    if (!this.hasCopied) {
      clearTimeout(this.#timer)
      this.#timer = undefined
      return Promise.resolve()
    }
    const clearing = this.clear()
    void clearing.catch((error: unknown) => {
      console.error('Could not clear copied password on dispose:', error)
    })
    return clearing
  }

  #isDisposed(): boolean {
    return this.#disposed
  }
}
