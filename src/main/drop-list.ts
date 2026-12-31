import { WebContentsView, type Rectangle, type WebContents } from 'electron'

const ROW = 44
const PADDING = 6
const GAP = 6
const EDGE = 8

export const heightOf = (rows: number): number => rows * ROW + 2 * PADDING

/** A list next to a field. The page would cover it if it were in the toolbar. */
export class DropList {
  readonly #view: WebContentsView
  readonly #contents: WebContents
  readonly #window: Electron.BrowserWindow
  #disposed = false
  readonly #onResize = (): void => {
    this.hide()
  }

  constructor(window: Electron.BrowserWindow, preload: string) {
    this.#window = window
    this.#view = new WebContentsView({
      webPreferences: {
        preload,
        sandbox: true,
        contextIsolation: true,
        // Stays ready while hidden so the list appears populated as soon as a field is clicked.
        backgroundThrottling: false,
        focusOnNavigation: false,
      },
    })
    this.#contents = this.#view.webContents
    this.#view.setBackgroundColor('#00000000')
    this.#view.setVisible(false)
    window.contentView.addChildView(this.#view)
    window.on('resize', this.#onResize)
  }

  get contents(): WebContents {
    return this.#contents
  }

  /**
   * Under `field`, as wide as it is, or above it when there is no room below. Always clamped
   * strictly inside `place` (or the window content area when omitted) so it never overlaps the
   * toolbar or side panel.
   */
  show(field: Rectangle, height: number, place?: Rectangle): boolean {
    if (this.#disposed || this.#window.isDestroyed() || this.#contents.isDestroyed()) {
      return false
    }
    const [winWidth = 0, winHeight = 0] = this.#window.getContentSize()
    const area: Rectangle = place ?? { x: 0, y: 0, width: winWidth, height: winHeight }
    if (
      ![area.x, area.y, area.width, area.height].every(Number.isFinite) ||
      !(area.width > 2 * EDGE && area.height > 2 * EDGE)
    ) {
      this.hide()
      return false
    }
    const listWidth = Math.min(Math.round(field.width), Math.floor(area.width - 2 * EDGE))
    const listHeight = Math.min(Math.round(height), Math.floor(area.height - 2 * EDGE))
    if (
      ![field.x, field.y, field.width, field.height, height].every(Number.isFinite) ||
      !(listWidth > 0 && listHeight > 0)
    ) {
      this.hide()
      return false
    }
    const minX = area.x + EDGE
    const maxX = Math.max(minX, area.x + area.width - listWidth - EDGE)
    const minY = area.y + EDGE
    const maxY = Math.max(minY, area.y + area.height - listHeight - EDGE)
    const below = field.y + field.height + GAP
    const above = field.y - GAP - listHeight
    const fitsBelow = below + listHeight <= area.y + area.height - EDGE
    const fitsAbove = above >= minY
    const rawY = !fitsBelow && fitsAbove ? above : below
    this.#view.setBounds({
      x: Math.round(Math.max(minX, Math.min(field.x, maxX))),
      y: Math.round(Math.max(minY, Math.min(rawY, maxY))),
      width: listWidth,
      height: listHeight,
    })
    if (this.#view.getVisible()) return true
    this.#window.contentView.addChildView(this.#view)
    this.#view.setVisible(true)
    return true
  }

  hide(): void {
    if (!this.#disposed && !this.#window.isDestroyed() && !this.#contents.isDestroyed()) {
      this.#view.setVisible(false)
    }
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    if (!this.#window.isDestroyed()) {
      this.#window.off('resize', this.#onResize)
      this.#window.contentView.removeChildView(this.#view)
    }
    if (!this.#contents.isDestroyed()) this.#contents.close()
  }
}
