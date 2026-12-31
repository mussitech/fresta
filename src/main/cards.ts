import { WebContentsView, type BrowserWindow, type Rectangle, type WebContents } from 'electron'
import { bookmarkEditorBounds, type BookmarkEditorAnchor } from '../shared/bookmarks.ts'
import { downloadsPopoverBounds, type PopoverAnchor } from '../shared/downloads.ts'
import {
  clampHudPosition,
  HUD_WIDTH,
  hudBoundsForCorner,
  nearestHudCorner,
  updateOverlayBounds,
  type HudArea,
} from '../shared/hud.ts'
import { menuBounds } from '../shared/menu.ts'
import { profilesPopoverBounds, type ProfilesPopoverAnchor } from '../shared/profiles.ts'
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
  (panelWidth: () => number, topHeight: () => number = () => TOOLBAR_HEIGHT) =>
  (window: { width: number; height: number }): HudArea => ({
    left: 0,
    top: topHeight(),
    right: Math.max(0, window.width - panelWidth()),
    bottom: window.height,
  })

const FIND_WIDTH = 372
/** The cards in a corner that show what agents are doing, staying clear of Find in page. */
export const hudPlace =
  (
    corner: () => HudCorner,
    panelWidth: () => number,
    findHeight: () => number = () => 0,
    topHeight: () => number = () => TOOLBAR_HEIGHT,
  ): Place =>
  (window, height, width) => {
    const obstacleHeight = findHeight()
    return hudBoundsForCorner(
      corner(),
      width ?? HUD_WIDTH,
      height,
      hudArea(panelWidth, topHeight)(window),
      obstacleHeight > 0 ? { width: FIND_WIDTH, height: obstacleHeight } : null,
    )
  }

const ASK_WIDTH = 480
/** A question: over the lower part of the toolbar, or below the bookmarks bar when visible. */
export const askPlace =
  (
    isOffer: () => boolean,
    panelWidth: () => number,
    topHeight: () => number = () => TOOLBAR_HEIGHT,
  ): Place =>
  (window, height) => {
    const top = topHeight()
    const y = top > TOOLBAR_HEIGHT ? top : 72
    const maxHeight = Math.max(0, window.height - y)
    return {
      x: isOffer()
        ? Math.max(0, window.width - panelWidth() - ASK_WIDTH)
        : Math.round((window.width - ASK_WIDTH) / 2),
      y,
      width: ASK_WIDTH,
      height: Math.min(height, maxHeight),
    }
  }

const UPDATE_WIDTH = 396
/** A new version or clock warning: bottom-left, stacked above the HUD when they would collide. */
export const updatePlace =
  (
    hudRect: (window: { width: number; height: number }) => Rectangle | null,
    topHeight: () => number = () => TOOLBAR_HEIGHT,
  ): Place =>
  (window, height) =>
    updateOverlayBounds(window, UPDATE_WIDTH, height, topHeight(), hudRect(window))

/** Finding text: in the corner of the page, beside the agents' panel when it is open. */
export const findPlace =
  (panelWidth: () => number, topHeight: () => number = () => TOOLBAR_HEIGHT): Place =>
  (window, height) => ({
    x: window.width - panelWidth() - FIND_WIDTH,
    y: topHeight(),
    width: FIND_WIDTH,
    height,
  })

const SECURITY_WIDTH = 364
const SECURITY_GUTTER = 16
const SECURITY_TOP_GUTTER = 12
const SECURITY_GAP = 4
const SECURITY_EDGE = 8
/** Site security popover anchored directly below the address bar trigger, clamped to the window area. */
export const securityPlace =
  (anchor: () => Rectangle | null): Place =>
  (window, height) => {
    const width = Math.min(SECURITY_WIDTH, Math.max(1, window.width - 2 * SECURITY_EDGE))
    const box = anchor()
    const overhang = SECURITY_GUTTER - SECURITY_EDGE
    const hasFullWidth = window.width >= SECURITY_WIDTH
    const minX = hasFullWidth ? -overhang : SECURITY_EDGE
    const maxX = Math.max(
      minX,
      hasFullWidth ? window.width - width + overhang : window.width - width - SECURITY_EDGE,
    )
    const rawX = box ? box.x - SECURITY_GUTTER : minX
    const rawCardTop = box
      ? Math.max(0, box.y + box.height) + SECURITY_GAP
      : TOOLBAR_HEIGHT + SECURITY_GAP
    const rawY = Math.max(0, rawCardTop - SECURITY_TOP_GUTTER)
    const x = Math.round(Math.max(minX, Math.min(rawX, maxX)))
    const y = Math.round(Math.min(rawY, Math.max(0, window.height - SECURITY_EDGE - 1)))
    const maxHeight = Math.max(1, window.height - y)
    return {
      x,
      y,
      width,
      height: Math.min(height, maxHeight),
    }
  }

const BOOKMARKS_FOLDER_WIDTH = 284
const BOOKMARKS_FOLDER_GUTTER = 16
const BOOKMARKS_FOLDER_TOP_GUTTER = 12
const BOOKMARKS_FOLDER_GAP = 4
const BOOKMARKS_FOLDER_EDGE = 8
/** Bookmark folder dropdown anchored below its pill in the bookmarks bar, clamped to the window. */
export const bookmarksFolderPlace =
  (
    anchor: () => { x: number; width: number } | null,
    topHeight: () => number = () => TOOLBAR_HEIGHT,
  ): Place =>
  (window, height) => {
    const width = Math.min(
      BOOKMARKS_FOLDER_WIDTH,
      Math.max(1, window.width - 2 * BOOKMARKS_FOLDER_EDGE),
    )
    const box = anchor()
    const overhang = BOOKMARKS_FOLDER_GUTTER - BOOKMARKS_FOLDER_EDGE
    const hasFullWidth = window.width >= BOOKMARKS_FOLDER_WIDTH
    const minX = hasFullWidth ? -overhang : BOOKMARKS_FOLDER_EDGE
    const maxX = Math.max(
      minX,
      hasFullWidth ? window.width - width + overhang : window.width - width - BOOKMARKS_FOLDER_EDGE,
    )
    const rawX = box ? box.x - BOOKMARKS_FOLDER_GUTTER : minX
    const x = Math.round(Math.max(minX, Math.min(rawX, maxX)))
    const rawY = Math.max(0, topHeight() + BOOKMARKS_FOLDER_GAP - BOOKMARKS_FOLDER_TOP_GUTTER)
    const y = Math.round(Math.min(rawY, Math.max(0, window.height - BOOKMARKS_FOLDER_EDGE - 1)))
    const maxHeight = Math.max(1, window.height - y)
    return {
      x,
      y,
      width,
      height: Math.min(height, maxHeight),
    }
  }

/** Bookmark editor popover anchored directly below the standalone toolbar bookmark button. */
export const bookmarkEditorPlace =
  (anchor: () => BookmarkEditorAnchor | null): Place =>
  (window, height) =>
    bookmarkEditorBounds(window, height, anchor())

/** Quick-access downloads popover right-aligned directly below the dock button, clamped to the window area. */
export const downloadsPlace =
  (anchor: () => PopoverAnchor | null): Place =>
  (window, height) =>
    downloadsPopoverBounds(window, height, anchor())

/** Browser menu popover anchored directly below the toolbar on the right edge of the window. */
export const menuPlace =
  (anchorRight: () => number | null, anchorBottom: () => number | null = () => null): Place =>
  (window, height) =>
    menuBounds(window, height, anchorRight(), anchorBottom())

/** Profile switcher popover right-aligned directly below the dock profile pill, clamped to the window area. */
export const profilesPlace =
  (anchor: () => ProfilesPopoverAnchor | null): Place =>
  (window, height) =>
    profilesPopoverBounds(window, height, anchor())

/** Cards on top of any page. */
export class Cards {
  readonly view: WebContentsView
  readonly #contents: WebContents
  onLayout?: () => void
  onSettle?: () => void
  readonly #window: BrowserWindow
  readonly #place: Place
  readonly #area: (window: { width: number; height: number }) => HudArea
  #height = 0
  #width: number | undefined = undefined
  #allowed = true
  #visible = false
  #flushingHiddenFrame = false
  #flushHiddenFrameQueued = false
  #lastBounds: Rectangle | null = null
  #dragPos: { x: number; y: number } | null = null
  #rawDragPos: { x: number; y: number } | null = null
  #snapTimer: ReturnType<typeof setInterval> | null = null
  #settling = false
  #disposed = false
  readonly #onResize = (): void => {
    if (this.#disposed) return
    const wasSettling = this.#settling
    this.#stopSnap()
    this.#dragPos = null
    this.#rawDragPos = null
    this.layout()
    if (wasSettling && !this.#isDisposed() && !this.#window.isDestroyed()) this.onSettle?.()
  }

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
    this.#contents = this.view.webContents
    this.view.setBackgroundColor('#00000000')
    window.contentView.addChildView(this.view)
    window.on('resize', this.#onResize)
    this.layout()
  }

  get contents(): WebContents {
    return this.#contents
  }

  /** Visible overlay height on screen, or 0 when hidden/disallowed. */
  get visibleHeight(): number {
    return !this.#disposed && this.#allowed && this.#height > 0 ? this.#height : 0
  }

  /** Live Electron bounds of the overlay while visible on screen, or null when hidden. */
  get visibleBounds(): Rectangle | null {
    if (this.#disposed || this.#window.isDestroyed() || !this.#allowed || this.#height <= 0) {
      return null
    }
    return this.view.getBounds()
  }

  /** Target docked bounds for the given window size while visible, or null when hidden. */
  dockedBounds(window: { width: number; height: number }): Rectangle | null {
    if (this.#disposed || !this.#allowed || this.#height <= 0) return null
    return this.#place(window, this.#height, this.#width)
  }

  setHeight(height: number): void {
    this.setSize(height)
  }

  setSize(height: number, width?: number): void {
    if (this.#disposed) return
    const nextHeight = Math.max(0, Math.ceil(Number.isFinite(height) ? height : 0))
    const nextWidth =
      width !== undefined && Number.isFinite(width) && width > 0 ? Math.ceil(width) : undefined
    if (nextHeight === this.#height && nextWidth === this.#width) return
    const wasSettling = nextWidth !== this.#width && this.#settling
    if (nextWidth !== this.#width) this.#stopSnap()
    this.#height = nextHeight
    this.#width = nextWidth
    this.layout()
    if (wasSettling && !this.#isDisposed() && !this.#window.isDestroyed()) this.onSettle?.()
  }

  /** The agents' panel says the same and more, so the cards leave while it is open. */
  setAllowed(allowed: boolean): void {
    if (this.#disposed) return
    this.#allowed = allowed
    this.layout()
  }

  /** Moves the overlay live during a drag gesture, clamped inside the visible page area. */
  dragBy(dx: number, dy: number): void {
    if (this.#disposed || this.#window.isDestroyed() || !this.#allowed || this.#height <= 0) return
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
    if (this.#disposed || this.#window.isDestroyed() || !this.#dragPos) return
    const from = { x: this.#dragPos.x, y: this.#dragPos.y }
    this.#dragPos = null
    this.#rawDragPos = null
    this.onLayout?.()
    const target = this.#place(this.#windowSize(), Math.max(1, this.#height), this.#width)
    this.#animateTo(from, target, instant)
  }

  /** Snaps a dragged overlay to the nearest corner and reports the chosen corner. */
  dropToCorner(resolveCorner?: (corner: HudCorner) => void, instant = false): HudCorner | null {
    if (this.#disposed || this.#window.isDestroyed() || !this.#dragPos) return null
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
    if (this.#disposed) return
    this.#disposed = true
    this.#stopSnap()
    this.#dragPos = null
    this.#rawDragPos = null
    if (!this.#window.isDestroyed()) {
      this.#window.off('resize', this.#onResize)
      this.#window.contentView.removeChildView(this.view)
    }
    if (!this.#contents.isDestroyed()) this.#contents.close()
  }

  layout(): void {
    // Its page may still report a size while the browser closes.
    if (this.#disposed || this.#window.isDestroyed() || this.#contents.isDestroyed()) return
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
    let boundsChanged = false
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
      boundsChanged = this.#applyBounds({
        x: clamped.x,
        y: clamped.y,
        width: placed.width,
        height: placed.height,
      })
    } else if (this.#snapTimer === null) {
      boundsChanged = this.#applyBounds(placed)
    }
    const wasVisible = this.#visible
    this.#visible = visible
    this.view.setVisible(visible)
    if (visible && (boundsChanged || !wasVisible) && !this.#window.isVisible()) {
      this.#flushHiddenFrame()
    }
    this.onLayout?.()
    if (wasSettling && !this.#isDisposed() && !this.#window.isDestroyed()) this.onSettle?.()
  }

  #isDisposed(): boolean {
    return this.#disposed
  }

  #windowSize(): { width: number; height: number } {
    const [width = 0, height = 0] = this.#window.getContentSize()
    return { width, height }
  }

  #applyBounds(bounds: Rectangle): boolean {
    const prev = this.#lastBounds
    if (
      prev &&
      prev.x === bounds.x &&
      prev.y === bounds.y &&
      prev.width === bounds.width &&
      prev.height === bounds.height
    ) {
      return false
    }
    this.#lastBounds = bounds
    this.view.setBounds(bounds)
    return true
  }

  /**
   * Under `--hidden` (or while a background window has not been shown yet), macOS pauses DisplayLink
   * for child `WebContentsView`s. Chromium's `RenderWidgetHostImpl` then blocks subsequent
   * `setBounds` visual-property syncs waiting for a CompositorFrame ack. A tiny single-flight
   * `capturePage` forces one frame commit so overlay resizes propagate immediately to Blink.
   */
  #flushHiddenFrame(): void {
    if (this.#disposed || this.#window.isDestroyed() || this.#contents.isDestroyed()) return
    if (this.#flushingHiddenFrame) {
      this.#flushHiddenFrameQueued = true
      return
    }
    this.#flushingHiddenFrame = true
    this.#flushHiddenFrameQueued = false
    void this.#contents
      .capturePage({ x: 0, y: 0, width: 1, height: 1 })
      .catch(() => undefined)
      .finally(() => {
        this.#flushingHiddenFrame = false
        if (
          this.#flushHiddenFrameQueued &&
          !this.#disposed &&
          !this.#window.isDestroyed() &&
          !this.#contents.isDestroyed() &&
          !this.#window.isVisible() &&
          this.#visible
        ) {
          this.#flushHiddenFrameQueued = false
          this.#flushHiddenFrame()
        }
      })
  }

  #stopSnap(): void {
    this.#settling = false
    if (this.#snapTimer === null) return
    clearInterval(this.#snapTimer)
    this.#snapTimer = null
  }

  #animateTo(from: { x: number; y: number }, target: Rectangle, instant: boolean): void {
    this.#stopSnap()
    if (this.#disposed || this.#window.isDestroyed()) return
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
      if (this.#disposed || this.#window.isDestroyed()) {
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
