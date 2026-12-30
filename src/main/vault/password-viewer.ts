import { SECRET_SHOWN_FOR, type SeenPassword } from '../../shared/logins.ts'
import type { Vault } from './vault.ts'

interface Clipboard {
  readText: () => Promise<string>
  writeText: (text: string) => Promise<void>
}

/** Gives a saved password to its owner, and to nobody else at this computer. */
export class PasswordViewer {
  readonly #vault: Vault
  readonly #clipboard: Clipboard
  readonly #isOwner: (account: string) => Promise<boolean>
  /** Seeing a password and then copying it is one question. */
  #confirmed = { id: '', until: 0 }
  #copied = ''
  #timer: NodeJS.Timeout | undefined

  constructor(vault: Vault, clipboard: Clipboard, isOwner: (account: string) => Promise<boolean>) {
    this.#vault = vault
    this.#clipboard = clipboard
    this.#isOwner = isOwner
  }

  /** Null when the person gave up, or is not the owner. */
  async see(id: string): Promise<SeenPassword | null> {
    const isKnown = this.#confirmed.id === id && Date.now() < this.#confirmed.until
    if (!isKnown) {
      const login = this.#vault.list().find((one) => one.id === id)
      if (!(await this.#isOwner(login?.name ?? ''))) return null
      this.#confirmed = { id, until: Date.now() + SECRET_SHOWN_FOR }
    }
    const { password, next } = this.#vault.reveal(id)
    return { password, next }
  }

  async copy(id: string): Promise<boolean> {
    const seen = await this.see(id)
    if (!seen) return false
    await this.#clipboard.writeText(seen.password)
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
    if (copied !== '' && (await this.#clipboard.readText()) === copied) {
      await this.#clipboard.writeText('')
    }
  }
}
