import { ipcMain, type Input, type Rectangle, type WebContents } from 'electron'
import type { FieldKind, Fill, FillOffer } from '../../shared/logins.ts'
import { DropList, heightOf } from '../drop-list.ts'
import type { Vault } from './vault.ts'

const MIN_WIDTH = 300
const MAX_WIDTH = 420
const MAX_ROWS = 5
const FOOTER = 41
/** Nobody can read the list faster: neither a double click nor keys a page asked for choose. */
const READY_AFTER = 300

const KINDS: readonly unknown[] = ['username', 'password', 'code'] satisfies FieldKind[]
const isKind = (value: unknown): value is FieldKind => KINDS.includes(value)

interface Offered extends FillOffer {
  page: WebContents
  origin: string
  at: number
}

/** Where a page is inside the window, or null when saved accounts have no place in it. */
type PlaceOf = (page: WebContents) => Rectangle | null

/**
 * The accounts of the site, next to its sign-in field, for the person.
 * The page only says where the field is: choosing happens here, out of its reach.
 */
export class LoginFiller {
  readonly #vault: Vault
  readonly #list: DropList
  readonly #placeOf: PlaceOf
  readonly #onChange: () => void
  #offered: Offered | null = null

  constructor(vault: Vault, list: DropList, placeOf: PlaceOf, onChange: () => void) {
    this.#vault = vault
    this.#list = list
    this.#placeOf = placeOf
    this.#onChange = onChange
    ipcMain.on('page-login-field', (event, field: { kind: unknown; box: Rectangle } | null) => {
      if (event.senderFrame !== event.sender.mainFrame) return
      if (field) this.#offer(event.sender, field.kind, field.box)
      else if (event.sender === this.#offered?.page) this.close()
    })
  }

  get offer(): FillOffer | null {
    if (!this.#offered) return null
    const { kind, logins, chosen } = this.#offered
    return { kind, logins, chosen }
  }

  /** Leaves with the page it belongs to. */
  check(): void {
    if (this.#offered && !this.#isStill(this.#offered)) this.close()
  }

  close(): void {
    if (!this.#offered) return
    const { page } = this.#offered
    this.#offered = null
    if (!page.isDestroyed()) page.off('before-input-event', this.#onKey)
    this.#list.hide()
    this.#onChange()
  }

  fill(id: string): void {
    const offered = this.#offered
    if (!offered || Date.now() - offered.at < READY_AFTER) return
    this.close()
    if (!this.#isStill(offered) || !offered.logins.some((login) => login.id === id)) return
    const { page, origin, kind } = offered
    const { username, password, code } = this.#vault.reveal(id)
    const fill: Fill =
      kind === 'code'
        ? { origin, username: '', password: '', code: code?.() ?? '' }
        : { origin, username, password, code: '' }
    page.focus()
    page.mainFrame.send('fill-login', fill)
  }

  #isStill({ page, origin }: Offered): boolean {
    return !page.isDestroyed() && page.mainFrame.origin === origin && this.#placeOf(page) !== null
  }

  #offer(page: WebContents, kind: unknown, box: Rectangle): void {
    this.close()
    const place = this.#placeOf(page)
    const { origin } = page.mainFrame
    if (!place || !isKind(kind) || !/^https?:/.test(origin)) return
    const logins = this.#vault
      .list(origin)
      .filter((login) =>
        kind === 'code' ? login.hasCode : kind === 'username' || login.kind === 'password',
      )
    if (logins.length === 0) return
    const zoom = page.getZoomFactor()
    const [x, y, width, height] = [box.x, box.y, box.width, box.height].map((side) => side * zoom)
    if (![x, y, width, height].every(Number.isFinite)) return
    this.#offered = { page, origin, kind, logins, chosen: -1, at: Date.now() }
    page.on('before-input-event', this.#onKey)
    this.#onChange()
    this.#list.show(
      {
        x: place.x + (x ?? 0),
        y: place.y + (y ?? 0),
        width: Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width ?? 0)),
        height: height ?? 0,
      },
      heightOf(Math.min(MAX_ROWS, logins.length)) + FOOTER,
    )
  }

  /** The keyboard stays in the field, so its keys are read before the page gets them. */
  readonly #onKey = (event: { preventDefault: () => void }, { type, key }: Input): void => {
    const offered = this.#offered
    if (!offered || type !== 'keyDown') return
    const count = offered.logins.length
    if (key === 'ArrowDown') offered.chosen = (offered.chosen + 1) % count
    else if (key === 'ArrowUp') offered.chosen = (Math.max(offered.chosen, 0) + count - 1) % count
    else if (key === 'Escape') this.close()
    else if (key === 'Enter') {
      const login = offered.logins[offered.chosen]
      if (!login) return
      this.fill(login.id)
    } else return
    event.preventDefault()
    this.#onChange()
  }
}
