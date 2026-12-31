import { keptAddress } from '../shared/bookmarks.ts'
import { readJson, writeJson } from './json-file.ts'

const SAVE_AFTER = 1000
/** How many pages a tab can go back, and forward, after a restart. */
const KEPT_STEPS = 25

export interface PastPage {
  url: string
  title: string
}

/** The pages before and after the one a tab shows, in the order they were opened. */
export interface Trail {
  back: PastPage[]
  forward: PastPage[]
}

export interface SavedTab extends Trail {
  url: string
  title: string
  icon: string
  /** The account whose separate sign-in it uses. Its name stays in the encrypted file. */
  accountId: string | null
  /** Present and true only for pinned tabs. */
  pinned?: boolean
}

export interface SavedSession {
  tabs: SavedTab[]
  /** The place of the tab that was on screen. */
  active: number
}

/** Only pages of the web, and without a password in their address. */
function pagesIn(list: unknown): PastPage[] {
  return (Array.isArray(list) ? (list as unknown[]) : []).flatMap((entry) => {
    const raw = (entry ?? {}) as Partial<Record<keyof PastPage, unknown>>
    const url = typeof raw.url === 'string' ? keptAddress(raw.url) : null
    return url === null ? [] : [{ url, title: typeof raw.title === 'string' ? raw.title : url }]
  })
}

/** The person's tabs, for the next start. */
export class SavedTabs {
  readonly #path: string
  readonly #current: () => SavedSession | null
  #timer: NodeJS.Timeout | undefined
  #written = ''
  #isOver = false

  constructor(path: string, current: () => SavedSession | null) {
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
            ...(raw.pinned === true ? { pinned: true } : {}),
            back: pagesIn(raw.back).slice(-KEPT_STEPS),
            forward: pagesIn(raw.forward).slice(0, KEPT_STEPS),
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
  finish(snapshot?: SavedSession): void {
    if (this.#isOver) return
    this.#save(snapshot)
    this.#isOver = true
  }

  #save(snapshot?: SavedSession): void {
    clearTimeout(this.#timer)
    this.#timer = undefined
    const current = snapshot ?? this.#current()
    if (current === null) return
    const { tabs, active } = current
    const session = {
      tabs: tabs.map(({ pinned, ...tab }) => ({
        ...tab,
        url: keptAddress(tab.url),
        ...(pinned === true ? { pinned: true } : {}),
        back: pagesIn(tab.back).slice(-KEPT_STEPS),
        forward: pagesIn(tab.forward).slice(0, KEPT_STEPS),
      })),
      active,
    }
    const text = JSON.stringify(session)
    if (text === this.#written) return
    this.#written = text
    writeJson(this.#path, session)
  }
}
