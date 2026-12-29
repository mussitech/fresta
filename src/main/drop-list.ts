import { WebContentsView, type BrowserWindow, type Rectangle, type WebContents } from 'electron'

const ROW = 44
const PADDING = 6
const GAP = 6
const EDGE = 8

export const heightOf = (rows: number): number => rows * ROW + 2 * PADDING

/** A list next to a field. The page would cover it if it were in the toolbar. */
export class DropList {
  readonly #view: WebContentsView
  readonly #window: BrowserWindow

  constructor(window: BrowserWindow, preload: string) {
    this.#window = window
    this.#view = new WebContentsView({
      webPreferences: { preload, sandbox: true, contextIsolation: true, focusOnNavigation: false },
    })
    this.#view.setBackgroundColor('#00000000')
    this.#view.setVisible(false)
    window.contentView.addChildView(this.#view)
    window.on('resize', () => {
      this.hide()
    })
  }

  get contents(): WebContents {
    return this.#view.webContents
  }

  /**
   * Under `field`, as wide as it is, or above it when there is no room below. Always all of it in
   * sight, over the field if need be: the keyboard also chooses from it.
   */
  show(field: Rectangle, height: number): void {
    const [width = 0, bottom = 0] = this.#window.getContentSize()
    const below = field.y + field.height + GAP
    const above = field.y - GAP - height
    this.#view.setBounds({
      x: Math.round(Math.max(EDGE, Math.min(field.x, width - field.width - EDGE))),
      y: Math.round(
        below + height > bottom && above > EDGE
          ? above
          : Math.max(EDGE, Math.min(below, bottom - height - EDGE)),
      ),
      width: Math.round(field.width),
      height,
    })
    if (this.#view.getVisible()) return
    this.#window.contentView.addChildView(this.#view)
    this.#view.setVisible(true)
  }

  hide(): void {
    if (!this.#window.isDestroyed()) this.#view.setVisible(false)
  }
}
