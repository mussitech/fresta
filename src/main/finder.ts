import type { BrowserWindow, Result, WebContents } from 'electron'
import type { FindState } from '../shared/types.ts'
import type { Cards } from './cards.ts'

/** Finding text in the page on screen. */
export class Finder {
  readonly #window: BrowserWindow
  readonly #bar: Cards
  readonly #onChange: () => void
  #page: WebContents | null = null
  #text = ''
  #result: Pick<Result, 'matches' | 'activeMatchOrdinal'> | null = null

  constructor(window: BrowserWindow, bar: Cards, onChange: () => void) {
    this.#window = window
    this.#bar = bar
    this.#onChange = onChange
  }

  get state(): FindState | null {
    if (!this.#page) return null
    const { matches, activeMatchOrdinal: current } = this.#result ?? {}
    return matches === undefined ? {} : { matches, current: current ?? 0 }
  }

  open(page: WebContents | undefined): void {
    if (!page) return
    if (page !== this.#page) {
      this.close()
      this.#page = page
      page.on('found-in-page', this.#onFound)
      page.on('did-navigate', this.#onLeave)
      this.#onChange()
    }
    // Focusing also brings the window to the front: never over what the person is doing.
    if (this.#window.isFocused()) this.#bar.contents.focus()
    this.#bar.contents.send('focus-address')
  }

  search(text: string): void {
    this.#text = text
    if (text !== '') {
      this.#page?.findInPage(text, { findNext: true })
      return
    }
    this.#page?.stopFindInPage('clearSelection')
    this.#result = null
    this.#onChange()
  }

  step(forward: boolean): void {
    if (this.#text !== '') this.#page?.findInPage(this.#text, { forward, findNext: false })
  }

  /** Belongs to one page: goes away with it. */
  check(onScreen: WebContents | undefined): void {
    if (this.#page && this.#page !== onScreen) this.close()
  }

  /** Closes the find bar and detaches listeners if currently attached to `page`. */
  closeFor(page: WebContents): void {
    if (this.#page === page) this.close()
  }

  close(): void {
    const page = this.#page
    if (!page) return
    this.#page = null
    this.#text = ''
    this.#result = null
    if (!page.isDestroyed()) {
      page.off('found-in-page', this.#onFound)
      page.off('did-navigate', this.#onLeave)
      page.stopFindInPage('keepSelection')
    }
    this.#onChange()
  }

  readonly #onFound = (_event: unknown, result: Result): void => {
    // An answer that was on its way when the text was erased.
    if (this.#text === '') return
    this.#result = result
    this.#onChange()
  }
  readonly #onLeave = (): void => {
    this.close()
  }
}
