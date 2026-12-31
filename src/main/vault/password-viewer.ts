import { SECRET_SHOWN_FOR, type SeenPassword } from '../../shared/logins.ts'
import type { Vault } from './vault.ts'

export interface ClipboardLike {
  readText: () => Promise<string>
  writeText: (text: string) => Promise<void>
}

/** Gives a saved password to its owner, and to nobody else at this computer. */
export class PasswordViewer<Target = unknown> {
  readonly #vault: Vault
  readonly #clipboard: ClipboardLike
  readonly #isOwner: (account: string, target?: Target) => Promise<boolean>
  /** Seeing a password and then copying it is one question, strictly scoped to this profile. */
  #confirmed = { id: '', until: 0 }
  #copied = ''
  #timer: NodeJS.Timeout | undefined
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
    const isKnown = this.#confirmed.id === id && Date.now() < this.#confirmed.until
    if (!isKnown) {
      const login = this.#vault.list().find((one) => one.id === id)
      if (!(await this.#isOwner(login?.name ?? '', target))) return null
      if (this.#isDisposed()) return null
      this.#confirmed = { id, until: Date.now() + SECRET_SHOWN_FOR }
    }
    const { password, next } = this.#vault.reveal(id)
    return { password, next }
  }

  async copy(id: string, target?: Target): Promise<boolean> {
    if (this.#isDisposed()) return false
    const seen = await this.see(id, target)
    if (!seen || this.#isDisposed()) return false
    await this.#clipboard.writeText(seen.password)
    if (this.#isDisposed()) {
      if ((await this.#clipboard.readText()) === seen.password) {
        await this.#clipboard.writeText('')
      }
      return false
    }
    this.#copied = seen.password
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => {
      this.clear().catch((error: unknown) => {
        console.error('The copied password stays on the clipboard:', error)
      })
    }, SECRET_SHOWN_FOR)
    return true
  }

  /** Whether a password of ours may still be on the clipboard. */
  get hasCopied(): boolean {
    return this.#copied !== ''
  }

  /** Takes the password off the clipboard, unless something else was copied since. */
  async clear(): Promise<void> {
    const copied = this.#copied
    this.#copied = ''
    clearTimeout(this.#timer)
    this.#timer = undefined
    if (copied !== '' && (await this.#clipboard.readText()) === copied) {
      await this.#clipboard.writeText('')
    }
  }

  /** Revokes any active unlock grace window, cancels pending timers, and clears copied secrets. */
  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    this.#confirmed = { id: '', until: 0 }
    if (this.#copied !== '') {
      void this.clear().catch((error: unknown) => {
        console.error('Could not clear copied password on dispose:', error)
      })
    } else {
      clearTimeout(this.#timer)
      this.#timer = undefined
    }
  }

  #isDisposed(): boolean {
    return this.#disposed
  }
}
