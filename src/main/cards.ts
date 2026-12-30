import { WebContentsView, type BrowserWindow, type Rectangle, type WebContents } from 'electron'
import { TOOLBAR_HEIGHT } from '../shared/types.ts'

type Place = (window: { width: number; height: number }, height: number) => Rectangle

const HUD_WIDTH = 360
/** The cards in the corner that show what agents are doing. */
export const HUD_PLACE: Place = (window, height) => ({
  x: window.width - HUD_WIDTH,
  y: window.height - height,
  width: HUD_WIDTH,
  height,
})

const ASK_WIDTH = 480
/** A question: over the lower part of the toolbar, where no page can draw. An offer stays aside. */
export const askPlace =
  (isOffer: () => boolean, panelWidth: () => number): Place =>
  (window, height) => ({
    x: isOffer()
      ? Math.max(0, window.width - panelWidth() - ASK_WIDTH)
      : Math.round((window.width - ASK_WIDTH) / 2),
    y: 72,
    width: ASK_WIDTH,
    height,
  })

const UPDATE_WIDTH = 396
/** A new version: in the corner that agents leave free. */
export const UPDATE_PLACE: Place = (window, height) => ({
  x: 0,
  y: window.height - height,
  width: UPDATE_WIDTH,
  height,
})

const FIND_WIDTH = 372
/** Finding text: in the corner of the page, beside the agents' panel when it is open. */
export const findPlace =
  (panelWidth: () => number): Place =>
  (window, height) => ({
    x: window.width - panelWidth() - FIND_WIDTH,
    y: TOOLBAR_HEIGHT,
    width: FIND_WIDTH,
    height,
  })

const SECURITY_WIDTH = 340
const SECURITY_GAP = 6
const SECURITY_EDGE = 8
/** Site security popover anchored below the address bar button, clamped to the window area. */
export const securityPlace =
  (anchor: () => Rectangle | null): Place =>
  (window, height) => {
    const width = Math.min(SECURITY_WIDTH, Math.max(1, window.width - 2 * SECURITY_EDGE))
    const box = anchor()
    const rawX = box ? box.x : SECURITY_EDGE
    const rawY = box ? box.y + box.height + SECURITY_GAP : TOOLBAR_HEIGHT + SECURITY_GAP
    const x = Math.round(
      Math.max(SECURITY_EDGE, Math.min(rawX, window.width - width - SECURITY_EDGE)),
    )
    const y = Math.round(
      Math.max(
        SECURITY_EDGE,
        Math.min(rawY, Math.max(SECURITY_EDGE, window.height - SECURITY_EDGE - 1)),
      ),
    )
    const maxHeight = Math.max(1, window.height - y - SECURITY_EDGE)
    return {
      x,
      y,
      width,
      height: Math.min(height, maxHeight),
    }
  }

/** Cards on top of any page. */
export class Cards {
  readonly view: WebContentsView
  readonly #window: BrowserWindow
  readonly #place: Place
  #height = 0
  #allowed = true

  constructor(window: BrowserWindow, preload: string, place: Place) {
    this.#window = window
    this.#place = place
    this.view = new WebContentsView({
      webPreferences: {
        preload,
        sandbox: true,
        contextIsolation: true,
        // It decides when to appear, so it has to run while out of sight.
        backgroundThrottling: false,
        focusOnNavigation: false,
      },
    })
    this.view.setBackgroundColor('#00000000')
    window.contentView.addChildView(this.view)
    window.on('resize', () => {
      this.layout()
    })
    this.layout()
  }

  get contents(): WebContents {
    return this.view.webContents
  }

  setHeight(height: number): void {
    this.#height = Math.max(0, Math.ceil(height))
    this.layout()
  }

  /** The agents' panel says the same and more, so the cards leave while it is open. */
  setAllowed(allowed: boolean): void {
    this.#allowed = allowed
    this.layout()
  }

  layout(): void {
    // Its page may still report a size while the browser closes.
    if (this.#window.isDestroyed()) return
    const [width = 0, height = 0] = this.#window.getContentSize()
    // Only as large as the cards: everything around them still belongs to the page.
    this.view.setBounds(this.#place({ width, height }, Math.max(1, this.#height)))
    this.view.setVisible(this.#allowed && this.#height > 0)
  }
}
