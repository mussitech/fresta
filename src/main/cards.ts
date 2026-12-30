import { WebContentsView, type BrowserWindow, type Rectangle, type WebContents } from 'electron'
import {
  clampHudPosition,
  HUD_WIDTH,
  hudBoundsForCorner,
  nearestHudCorner,
  updateOverlayBounds,
  type HudArea,
} from '../shared/hud.ts'
import type { HudCorner } from '../shared/settings.ts'
import { TOOLBAR_HEIGHT } from '../shared/types.ts'

type Place = (
  window: { width: number; height: number },
  height: number,
  width?: number,
) => Rectangle

const SNAP_DURATION_MS = 180
const SNAP_INTERVAL_MS = 16

const defaultArea = (window: { width: number; height: number }): HudArea => ({
  left: 0,
  top: TOOLBAR_HEIGHT,
  right: window.width,
  bottom: window.height,
})

/** The visible page region where the HUD may float or dock. */
export const hudArea =
  (panelWidth: () => number) =>
  (window: { width: number; height: number }): HudArea => ({
    left: 0,
    top: TOOLBAR_HEIGHT,
    right: Math.max(0, window.width - panelWidth()),
    bottom: window.height,
  })

const FIND_WIDTH = 372
/** The cards in a corner that show what agents are doing, staying clear of Find in page. */
export const hudPlace =
  (corner: () => HudCorner, panelWidth: () => number, findHeight: () => number = () => 0): Place =>
  (window, height, width) => {
    const obstacleHeight = findHeight()
    return hudBoundsForCorner(
      corner(),
      width ?? HUD_WIDTH,
      height,
      hudArea(panelWidth)(window),
      obstacleHeight > 0 ? { width: FIND_WIDTH, height: obstacleHeight } : null,
    )
  }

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
/** A new version or clock warning: bottom-left, stacked above the HUD when they would collide. */
export const updatePlace =
  (hudRect: (window: { width: number; height: number }) => Rectangle | null): Place =>
  (window, height) =>
    updateOverlayBounds(window, UPDATE_WIDTH, height, TOOLBAR_HEIGHT, hudRect(window))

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
  onLayout?: () => void
  onSettle?: () => void
  readonly #window: BrowserWindow
  readonly #place: Place
  readonly #area: (window: { width: number; height: number }) => HudArea
  #height = 0
  #width: number | undefined = undefined
  #allowed = true
  #lastBounds: Rectangle | null = null
  #dragPos: { x: number; y: number } | null = null
  #rawDragPos: { x: number; y: number } | null = null
  #snapTimer: ReturnType<typeof setInterval> | null = null
  #settling = false

  constructor(
    window: BrowserWindow,
    preload: string,
    place: Place,
    area: (window: { width: number; height: number }) => HudArea = defaultArea,
  ) {
    this.#window = window
    this.#place = place
    this.#area = area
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
      const wasSettling = this.#settling
      this.#stopSnap()
      this.#dragPos = null
      this.#rawDragPos = null
      this.layout()
      if (wasSettling && !this.#window.isDestroyed()) this.onSettle?.()
    })
    this.layout()
  }

  get contents(): WebContents {
    return this.view.webContents
  }

  /** Visible overlay height on screen, or 0 when hidden/disallowed. */
  get visibleHeight(): number {
    return this.#allowed && this.#height > 0 ? this.#height : 0
  }

  /** Live Electron bounds of the overlay while visible on screen, or null when hidden. */
  get visibleBounds(): Rectangle | null {
    if (this.#window.isDestroyed() || !this.#allowed || this.#height <= 0) return null
    return this.view.getBounds()
  }

  /** Target docked bounds for the given window size while visible, or null when hidden. */
  dockedBounds(window: { width: number; height: number }): Rectangle | null {
    if (!this.#allowed || this.#height <= 0) return null
    return this.#place(window, this.#height, this.#width)
  }

  setHeight(height: number): void {
    this.setSize(height)
  }

  setSize(height: number, width?: number): void {
    const nextHeight = Math.max(0, Math.ceil(Number.isFinite(height) ? height : 0))
    const nextWidth =
      width !== undefined && Number.isFinite(width) && width > 0 ? Math.ceil(width) : undefined
    if (nextHeight === this.#height && nextWidth === this.#width) return
    const wasSettling = nextWidth !== this.#width && this.#settling
    if (nextWidth !== this.#width) this.#stopSnap()
    this.#height = nextHeight
    this.#width = nextWidth
    this.layout()
    if (wasSettling && !this.#window.isDestroyed()) this.onSettle?.()
  }

  /** The agents' panel says the same and more, so the cards leave while it is open. */
  setAllowed(allowed: boolean): void {
    this.#allowed = allowed
    this.layout()
  }

  /** Moves the overlay live during a drag gesture, clamped inside the visible page area. */
  dragBy(dx: number, dy: number): void {
    if (this.#window.isDestroyed() || !this.#allowed || this.#height <= 0) return
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return
    this.#stopSnap()
    const size = this.#windowSize()
    const area = this.#area(size)
    const placed = this.#place(size, Math.max(1, this.#height), this.#width)
    const origin =
      this.#rawDragPos ??
      this.#dragPos ??
      (this.#lastBounds
        ? { x: this.#lastBounds.x, y: this.#lastBounds.y }
        : { x: placed.x, y: placed.y })
    const maxOffset = Math.max(size.width, size.height, 1) * 4
    const safeDx = Math.min(Math.max(dx, -maxOffset), maxOffset)
    const safeDy = Math.min(Math.max(dy, -maxOffset), maxOffset)
    const raw = {
      x: Math.min(Math.max(origin.x + safeDx, area.left - maxOffset), area.right + maxOffset),
      y: Math.min(Math.max(origin.y + safeDy, area.top - maxOffset), area.bottom + maxOffset),
    }
    const next = clampHudPosition(raw.x, raw.y, placed.width, placed.height, area)
    this.#rawDragPos = raw
    this.#dragPos = next
    this.#applyBounds({
      x: next.x,
      y: next.y,
      width: placed.width,
      height: placed.height,
    })
  }

  /** Cancels an in-progress drag and glides smoothly back to the pre-drag corner. */
  cancelDrag(instant = false): void {
    if (this.#window.isDestroyed() || !this.#dragPos) return
    const from = { x: this.#dragPos.x, y: this.#dragPos.y }
    this.#dragPos = null
    this.#rawDragPos = null
    this.onLayout?.()
    const target = this.#place(this.#windowSize(), Math.max(1, this.#height), this.#width)
    this.#animateTo(from, target, instant)
  }

  /** Snaps a dragged overlay to the nearest corner and reports the chosen corner. */
  dropToCorner(resolveCorner?: (corner: HudCorner) => void, instant = false): HudCorner | null {
    if (this.#window.isDestroyed() || !this.#dragPos) return null
    const size = this.#windowSize()
    const area = this.#area(size)
    const placed = this.#place(size, Math.max(1, this.#height), this.#width)
    const from = { x: this.#dragPos.x, y: this.#dragPos.y }
    const corner = nearestHudCorner(
      { x: from.x, y: from.y, width: placed.width, height: placed.height },
      area,
    )
    this.#dragPos = null
    this.#rawDragPos = null
    try {
      resolveCorner?.(corner)
    } finally {
      this.onLayout?.()
      const target = this.#place(size, Math.max(1, this.#height), this.#width)
      this.#animateTo(from, target, instant)
    }
    return corner
  }

  dispose(): void {
    this.#stopSnap()
    this.#dragPos = null
    this.#rawDragPos = null
  }

  layout(): void {
    // Its page may still report a size while the browser closes.
    if (this.#window.isDestroyed()) return
    const visible = this.#allowed && this.#height > 0
    const wasSettling = !visible && this.#settling
    if (!visible) {
      this.#stopSnap()
      this.#dragPos = null
      this.#rawDragPos = null
    }
    const size = this.#windowSize()
    // Only as large as the cards: everything around them still belongs to the page.
    const placed = this.#place(size, Math.max(1, this.#height), this.#width)
    if (this.#dragPos && visible) {
      const source = this.#rawDragPos ?? this.#dragPos
      const clamped = clampHudPosition(
        source.x,
        source.y,
        placed.width,
        placed.height,
        this.#area(size),
      )
      this.#dragPos = clamped
      this.#applyBounds({
        x: clamped.x,
        y: clamped.y,
        width: placed.width,
        height: placed.height,
      })
    } else if (this.#snapTimer === null) {
      this.#applyBounds(placed)
    }
    this.view.setVisible(visible)
    this.onLayout?.()
    if (wasSettling && !this.#window.isDestroyed()) this.onSettle?.()
  }

  #windowSize(): { width: number; height: number } {
    const [width = 0, height = 0] = this.#window.getContentSize()
    return { width, height }
  }

  #applyBounds(bounds: Rectangle): void {
    const prev = this.#lastBounds
    if (
      prev &&
      prev.x === bounds.x &&
      prev.y === bounds.y &&
      prev.width === bounds.width &&
      prev.height === bounds.height
    ) {
      return
    }
    this.#lastBounds = bounds
    this.view.setBounds(bounds)
  }

  #stopSnap(): void {
    this.#settling = false
    if (this.#snapTimer === null) return
    clearInterval(this.#snapTimer)
    this.#snapTimer = null
  }

  #animateTo(from: { x: number; y: number }, target: Rectangle, instant: boolean): void {
    this.#stopSnap()
    if (this.#window.isDestroyed()) return
    if (!this.#allowed || this.#height <= 0) {
      this.onSettle?.()
      return
    }
    if (instant || (from.x === target.x && from.y === target.y)) {
      this.#applyBounds(target)
      this.onSettle?.()
      return
    }
    this.#settling = true
    const startAt = performance.now()
    this.#snapTimer = setInterval(() => {
      if (this.#window.isDestroyed()) {
        this.#stopSnap()
        return
      }
      if (!this.#allowed || this.#height <= 0) {
        this.#stopSnap()
        this.onSettle?.()
        return
      }
      const t = Math.min(1, (performance.now() - startAt) / SNAP_DURATION_MS)
      const eased = 1 - (1 - t) ** 3
      const goal = this.#place(this.#windowSize(), Math.max(1, this.#height), this.#width)
      this.#applyBounds({
        x: Math.round(from.x + (goal.x - from.x) * eased),
        y: Math.round(from.y + (goal.y - from.y) * eased),
        width: goal.width,
        height: goal.height,
      })
      if (t >= 1) {
        this.#stopSnap()
        this.onSettle?.()
      }
    }, SNAP_INTERVAL_MS)
    this.#snapTimer.unref()
  }
}
