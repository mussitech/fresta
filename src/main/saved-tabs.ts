import { keptAddress } from '../shared/bookmarks.ts'
import { readJson, writeJson } from './json-file.ts'

const SAVE_AFTER = 1000

export interface SavedTab {
  url: string
  title: string
  icon: string
  /** The account whose separate sign-in it uses. Its name stays in the encrypted file. */
  accountId: string | null
}

export interface SavedSession {
  tabs: SavedTab[]
  /** The place of the tab that was on screen. */
  active: number
}

/** The person's tabs, for the next start. */
export class SavedTabs {
  readonly #path: string
  readonly #current: () => SavedSession
  #timer: NodeJS.Timeout | undefined
  #written = ''
  #isOver = false

  constructor(path: string, current: () => SavedSession) {
    this.#path = path
    this.#current = current
  }

  read(): SavedSession {
    const { tabs, active } = (readJson(this.#path) ?? {}) as { tabs?: unknown; active?: unknown }
    const list = Array.isArray(tabs) ? (tabs as unknown[]) : []
    return {
      tabs: list.flatMap((entry) => {
        const raw = (entry ?? {}) as Partial<Record<keyof SavedTab, unknown>>
        const url = typeof raw.url === 'string' ? keptAddress(raw.url) : null
        if (url === null) return []
        return [
          {
            url,
            title: typeof raw.title === 'string' ? raw.title : url,
            icon: typeof raw.icon === 'string' ? raw.icon : '',
            accountId: typeof raw.accountId === 'string' ? raw.accountId : null,
          },
        ]
      }),
      active: typeof active === 'number' ? active : 0,
    }
  }

  /** Something changed: written soon, so that not even a crash loses the tabs. */
  touch(): void {
    if (this.#isOver) return
    this.#timer ??= setTimeout(() => {
      this.#save()
    }, SAVE_AFTER)
  }

  /** The window is closing: from here on tabs go away without the person closing them. */
  finish(): void {
    if (this.#isOver) return
    this.#save()
    this.#isOver = true
  }

  #save(): void {
    clearTimeout(this.#timer)
    this.#timer = undefined
    const { tabs, active } = this.#current()
    const session = { tabs: tabs.map((tab) => ({ ...tab, url: keptAddress(tab.url) })), active }
    const text = JSON.stringify(session)
    if (text === this.#written) return
    this.#written = text
    writeJson(this.#path, session)
  }
}
