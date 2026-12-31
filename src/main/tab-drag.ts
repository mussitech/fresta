import type { BrowserWindowConstructorOptions, Rectangle } from 'electron'
import type { Language } from '../shared/i18n/languages.ts'
import { insertTabIdAt, tabZoneOf, type TabOrderItem } from '../shared/tab-order.ts'
import type { TabDropPreview, TabGhostState } from '../shared/types.ts'
import { DEFAULT_WINDOW_HEIGHT, DEFAULT_WINDOW_WIDTH, type WindowBounds } from './saved-tabs.ts'
import type { TabTransferDestination } from './window-manager.ts'

/** Forgiving margin (px) above a target window's top edge that still hits its tab strip. */
export const TAB_STRIP_HIT_TOP_MARGIN = 8
/** Bottom edge (px) from a target window's top edge that hits its tab strip. */
export const TAB_STRIP_HIT_BOTTOM = 52
/** Vertical offset (px) from pointer drop Y to a newly materialized window's top edge. */
export const NEW_WINDOW_DROP_Y_OFFSET = 22

/** Transparent floating ghost window dimensions (includes shadow gutter so nothing clips). */
export const GHOST_WINDOW_WIDTH = 264
export const GHOST_WINDOW_HEIGHT = 82
export const GHOST_PAD_X = 16
export const GHOST_PAD_Y = 12

const DEFAULT_GRAB_OFFSET_X = 96
const DEFAULT_GRAB_OFFSET_Y = 18
const MIN_GRAB_OFFSET_X = 12
const MAX_GRAB_OFFSET_X = 212
const MIN_GRAB_OFFSET_Y = 6
const MAX_GRAB_OFFSET_Y = 32

const MAC_LEFT_INSET = 84
const DEFAULT_LEFT_INSET = 12
const RIGHT_INSET = 48
const PINNED_TAB_WIDTH = 36
const NORMAL_TAB_MAX_WIDTH = 220
const NORMAL_TAB_MIN_WIDTH = 64
const AGENT_GROUP_HEADER_WIDTH = 72
const TAB_GAP = 4
const PREVIEW_SENTINEL_ID = -1

/** Minimal metadata of a tab being dragged across windows or torn off into a new window. */
export interface TabDragTabMeta {
  readonly id: number
  readonly title: string
  readonly icon: string
  readonly account: string | null
  readonly isPrivate: boolean
  readonly pinned: boolean
  readonly agentId: string | null
  readonly agentColor: string | null
}

/** Structural contract for a managed browser window participating in tab tear-off hit-testing. */
export interface TabDragWindowLike {
  readonly id: number
  readonly profileId: string
  readonly tabCount: number
  readonly tabs: readonly TabOrderItem[]
  readonly isFullScreen: boolean
  isDestroyed(): boolean
  isClosing(): boolean
  isMinimized(): boolean
  isVisible(): boolean
  isOnCurrentWorkspace?(): boolean
  getBounds(): WindowBounds | undefined
  tabMetaOf(tabId: number): TabDragTabMeta | null
  publish(): void
}

/** Manager-level callbacks provided to `TabDragCoordinator`, keeping it Electron-free for unit tests. */
export interface TabDragHost {
  readonly windowsInZOrder: () => readonly TabDragWindowLike[]
  readonly transferTab: (
    sourceWindowId: number,
    tabId: number,
    destination: TabTransferDestination,
  ) => boolean
  readonly language: () => Language
  readonly isMac?: boolean
  readonly hidden?: boolean
}

export interface TabDragStartInput {
  readonly tabId: number
  readonly screenX: number
  readonly screenY: number
  readonly grabOffsetX?: number | undefined
  readonly grabOffsetY?: number | undefined
}

export type TabDragHit =
  | {
      readonly kind: 'dock'
      readonly target: TabDragWindowLike
      readonly bounds: WindowBounds
      readonly index: number
    }
  | { readonly kind: 'cross-profile-blocked' }
  | { readonly kind: 'desktop' }

export interface TabDragGhost {
  show(state: TabGhostState, bounds: WindowBounds): void
  hide(): void
  destroyWindow(): void
  dispose(): void
}

export interface TabDragGhostWebContents {
  isDestroyed(): boolean
  on(event: 'will-navigate', listener: (event: { preventDefault(): void }) => void): unknown
  once(event: 'did-finish-load', listener: () => void): unknown
  setWindowOpenHandler(handler: () => { action: 'deny' }): void
  loadURL(url: string): Promise<void>
  loadFile(filePath: string, options?: { hash?: string }): Promise<void>
  send(channel: string, ...args: unknown[]): void
}

export interface TabDragGhostBrowserWindow {
  readonly webContents: TabDragGhostWebContents
  isDestroyed(): boolean
  isVisible(): boolean
  setIgnoreMouseEvents(ignore: boolean): void
  setAlwaysOnTop(flag: boolean, level?: 'floating'): void
  setBounds(bounds: Rectangle): void
  showInactive(): void
  hide(): void
  destroy(): void
  once(event: 'closed', listener: () => void): unknown
}

export interface TabDragGhostOptions {
  readonly hidden: boolean
  readonly preloadPath: string
  readonly rendererPagePath: string
  readonly devUrl?: string | undefined
  readonly createBrowserWindow: (
    options: BrowserWindowConstructorOptions,
  ) => TabDragGhostBrowserWindow
}

interface ActiveTabDrag {
  readonly sourceWindowId: number
  readonly profileId: string
  readonly tabId: number
  title: string
  icon: string
  account: string | null
  isPrivate: boolean
  pinned: boolean
  agentId: string | null
  agentColor: string | null
  readonly grabOffsetX: number
  readonly grabOffsetY: number
  readonly sourceBounds: WindowBounds
  screenX: number
  screenY: number
  targetWindowId: number | null
  targetDropIndex: number | null
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min
  if (value > max) return max
  return value
}

function sanitizeGrabOffset(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return clamp(Math.round(value), min, max)
}

function safeIconDataUrl(icon: string): string {
  return icon.startsWith('data:image/') ? icon : ''
}

function ghostBoundsFor(
  screenX: number,
  screenY: number,
  grabOffsetX: number,
  grabOffsetY: number,
): WindowBounds {
  return {
    x: Math.round(screenX - grabOffsetX - GHOST_PAD_X),
    y: Math.round(screenY - grabOffsetY - GHOST_PAD_Y),
    width: GHOST_WINDOW_WIDTH,
    height: GHOST_WINDOW_HEIGHT,
  }
}

function isWindowInteractive(win: TabDragWindowLike, hidden: boolean): boolean {
  if (win.isDestroyed() || win.isClosing() || win.isMinimized()) return false
  if (!hidden && !win.isVisible()) return false
  if (win.isOnCurrentWorkspace?.() === false) return false
  return true
}

/**
 * Estimates the insertion index in `targetTabs` from pointer `screenX` and clamps it strictly
 * through `insertTabIdAt` so pinned, agent-group, and normal zone invariants always hold.
 */
export function computeTabDropIndex(
  targetTabs: readonly TabOrderItem[],
  dragged: Pick<TabOrderItem, 'agentId' | 'pinned'>,
  screenX: number,
  targetBounds: WindowBounds,
  options: { readonly isMac?: boolean; readonly isFullScreen?: boolean } = {},
): number {
  const localX = screenX - targetBounds.x
  const startX =
    options.isMac === true && options.isFullScreen !== true ? MAC_LEFT_INSET : DEFAULT_LEFT_INSET
  const available = Math.max(NORMAL_TAB_MIN_WIDTH, targetBounds.width - startX - RIGHT_INSET)

  let pinnedCount = 0
  let flexCount = 0
  const agentGroups = new Set<string>()
  for (const tab of targetTabs) {
    const zone = tabZoneOf(tab)
    if (zone === 'pinned') {
      pinnedCount++
    } else {
      flexCount++
      if (zone === 'agent' && tab.agentId !== null) agentGroups.add(tab.agentId)
    }
  }

  const fixedWidth =
    pinnedCount * PINNED_TAB_WIDTH +
    agentGroups.size * (AGENT_GROUP_HEADER_WIDTH + TAB_GAP) +
    Math.max(0, targetTabs.length - 1) * TAB_GAP
  const flexWidth =
    flexCount > 0
      ? clamp((available - fixedWidth) / flexCount, NORMAL_TAB_MIN_WIDTH, NORMAL_TAB_MAX_WIDTH)
      : NORMAL_TAB_MAX_WIDTH

  let cursor = startX
  let rawIndex = targetTabs.length
  let prevAgentId: string | null = null
  for (let i = 0; i < targetTabs.length; i++) {
    const tab = targetTabs[i]
    if (!tab) continue
    const zone = tabZoneOf(tab)
    if (zone === 'agent' && tab.agentId !== null && tab.agentId !== prevAgentId) {
      cursor += AGENT_GROUP_HEADER_WIDTH + TAB_GAP
    }
    prevAgentId = zone === 'agent' ? tab.agentId : null
    const width = zone === 'pinned' ? PINNED_TAB_WIDTH : flexWidth
    const center = cursor + width / 2
    if (localX < center) {
      rawIndex = i
      break
    }
    cursor += width + TAB_GAP
  }

  const order = targetTabs.map((tab) => tab.id)
  const byId = new Map<number, TabOrderItem>(targetTabs.map((tab) => [tab.id, tab]))
  byId.set(PREVIEW_SENTINEL_ID, {
    id: PREVIEW_SENTINEL_ID,
    agentId: dragged.agentId,
    pinned: dragged.pinned,
  })
  const inserted = insertTabIdAt(order, byId, PREVIEW_SENTINEL_ID, rawIndex)
  const clamped = inserted.indexOf(PREVIEW_SENTINEL_ID)
  return clamped === -1 ? targetTabs.length : clamped
}

/**
 * Z-order front-to-back hit-testing for cross-window tab docking:
 * - Skips destroyed, closing, minimized, hidden (unless `hidden` test mode), and off-workspace windows.
 * - Stops when occluded by the source window's own rect, a foreground window's body, or a cross-profile window.
 * - Strictly refuses cross-profile docking.
 */
export function hitTestTabDropTarget(
  windowsInZOrder: readonly TabDragWindowLike[],
  source: Pick<TabDragWindowLike, 'id' | 'profileId' | 'isFullScreen'>,
  dragged: Pick<TabOrderItem, 'agentId' | 'pinned'>,
  screenX: number,
  screenY: number,
  options: { readonly isMac?: boolean; readonly hidden?: boolean } = {},
): TabDragHit {
  const hidden = options.hidden === true
  if (options.isMac === true && !hidden && source.isFullScreen) return { kind: 'desktop' }
  for (const candidate of windowsInZOrder) {
    if (!isWindowInteractive(candidate, hidden)) continue
    const bounds = candidate.getBounds()
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) continue

    const withinX = screenX >= bounds.x && screenX <= bounds.x + bounds.width
    const insideBody = withinX && screenY >= bounds.y && screenY <= bounds.y + bounds.height

    if (candidate.id === source.id) {
      if (insideBody) return { kind: 'desktop' }
      continue
    }

    const insideStrip =
      withinX &&
      screenY >= bounds.y - TAB_STRIP_HIT_TOP_MARGIN &&
      screenY <= bounds.y + TAB_STRIP_HIT_BOTTOM

    if (insideStrip) {
      if (candidate.profileId !== source.profileId) return { kind: 'cross-profile-blocked' }
      const index = computeTabDropIndex(candidate.tabs, dragged, screenX, bounds, {
        ...(options.isMac !== undefined ? { isMac: options.isMac } : {}),
        isFullScreen: candidate.isFullScreen,
      })
      return { kind: 'dock', target: candidate, bounds, index }
    }

    if (insideBody) return { kind: 'desktop' }
  }
  return { kind: 'desktop' }
}

/**
 * Coordinates live vertical tab tear-off, floating translucent ghost updates, front-to-back
 * same-profile target hit-testing, drop preview broadcasts, and pointerup materialization.
 */
export class TabDragCoordinator {
  readonly #host: TabDragHost
  readonly #ghost: TabDragGhost
  #active: ActiveTabDrag | null = null
  #disposed = false

  constructor(host: TabDragHost, ghost: TabDragGhost) {
    this.#host = host
    this.#ghost = ghost
  }

  get active(): {
    readonly sourceWindowId: number
    readonly tabId: number
    readonly targetWindowId: number | null
    readonly targetDropIndex: number | null
  } | null {
    const current = this.#active
    if (!current) return null
    return {
      sourceWindowId: current.sourceWindowId,
      tabId: current.tabId,
      targetWindowId: current.targetWindowId,
      targetDropIndex: current.targetDropIndex,
    }
  }

  hasDockCandidate(windowId: number): boolean {
    if (this.#disposed) return false
    const windows = this.#host.windowsInZOrder()
    const source = windows.find((win) => win.id === windowId)
    if (!source || source.isDestroyed() || source.isClosing()) return false
    return this.#hasSameProfileDockCandidate(windows, source)
  }

  tornOffTabIdFor(windowId: number): number | null {
    return this.#active !== null && this.#active.sourceWindowId === windowId
      ? this.#active.tabId
      : null
  }

  dropPreviewFor(windowId: number): TabDropPreview | null {
    const current = this.#active
    if (
      current === null ||
      current.targetWindowId !== windowId ||
      current.targetDropIndex === null
    ) {
      return null
    }
    return { index: current.targetDropIndex, title: current.title }
  }

  start(sourceWindowId: number, input: TabDragStartInput): boolean {
    if (this.#disposed) return false
    if (
      !Number.isInteger(input.tabId) ||
      input.tabId <= 0 ||
      !Number.isFinite(input.screenX) ||
      !Number.isFinite(input.screenY)
    ) {
      return false
    }

    if (this.#active !== null) this.cancel()

    const windows = this.#host.windowsInZOrder()
    const source = windows.find((win) => win.id === sourceWindowId)
    if (!source || source.isDestroyed() || source.isClosing()) return false

    const meta = source.tabMetaOf(input.tabId)
    if (!meta) return false

    const canCreateNewWindow = source.tabCount > 1
    if (!canCreateNewWindow && !this.#hasSameProfileDockCandidate(windows, source)) {
      return false
    }

    const sourceBounds = source.getBounds() ?? {
      x: 0,
      y: 0,
      width: DEFAULT_WINDOW_WIDTH,
      height: DEFAULT_WINDOW_HEIGHT,
    }
    const grabOffsetX = sanitizeGrabOffset(
      input.grabOffsetX,
      DEFAULT_GRAB_OFFSET_X,
      MIN_GRAB_OFFSET_X,
      MAX_GRAB_OFFSET_X,
    )
    const grabOffsetY = sanitizeGrabOffset(
      input.grabOffsetY,
      DEFAULT_GRAB_OFFSET_Y,
      MIN_GRAB_OFFSET_Y,
      MAX_GRAB_OFFSET_Y,
    )

    const hit = hitTestTabDropTarget(windows, source, meta, input.screenX, input.screenY, {
      ...(this.#host.isMac !== undefined ? { isMac: this.#host.isMac } : {}),
      ...(this.#host.hidden !== undefined ? { hidden: this.#host.hidden } : {}),
    })
    const dockTarget = hit.kind === 'dock' ? hit.target : null
    const dockIndex = hit.kind === 'dock' ? hit.index : null

    this.#active = {
      sourceWindowId: source.id,
      profileId: source.profileId,
      tabId: meta.id,
      title: meta.title,
      icon: safeIconDataUrl(meta.icon),
      account: meta.account,
      isPrivate: meta.isPrivate,
      pinned: meta.pinned,
      agentId: meta.agentId,
      agentColor: meta.agentColor,
      grabOffsetX,
      grabOffsetY,
      sourceBounds,
      screenX: input.screenX,
      screenY: input.screenY,
      targetWindowId: dockTarget?.id ?? null,
      targetDropIndex: dockIndex,
    }

    this.#showGhost(this.#active, canCreateNewWindow && hit.kind === 'desktop')
    source.publish()
    if (dockTarget !== null && dockTarget.id !== source.id) {
      dockTarget.publish()
    }
    return true
  }

  move(sourceWindowId: number, screenX: number, screenY: number): boolean {
    const current = this.#active
    if (this.#disposed || current === null || current.sourceWindowId !== sourceWindowId) {
      return false
    }
    if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) return false

    const windows = this.#host.windowsInZOrder()
    const source = windows.find((win) => win.id === sourceWindowId)
    if (!source || source.isDestroyed() || source.isClosing()) {
      this.cancel()
      return false
    }
    const meta = source.tabMetaOf(current.tabId)
    if (!meta) {
      this.cancel()
      return false
    }

    const canCreateNewWindow = source.tabCount > 1
    if (!canCreateNewWindow && !this.#hasSameProfileDockCandidate(windows, source)) {
      this.cancel()
      return false
    }

    current.title = meta.title
    current.icon = safeIconDataUrl(meta.icon)
    current.account = meta.account
    current.isPrivate = meta.isPrivate
    current.pinned = meta.pinned
    current.agentId = meta.agentId
    current.agentColor = meta.agentColor
    current.screenX = screenX
    current.screenY = screenY

    const prevTargetId = current.targetWindowId
    const prevDropIndex = current.targetDropIndex
    const hit = hitTestTabDropTarget(windows, source, meta, screenX, screenY, {
      ...(this.#host.isMac !== undefined ? { isMac: this.#host.isMac } : {}),
      ...(this.#host.hidden !== undefined ? { hidden: this.#host.hidden } : {}),
    })
    const nextTargetId = hit.kind === 'dock' ? hit.target.id : null
    const nextDropIndex = hit.kind === 'dock' ? hit.index : null

    current.targetWindowId = nextTargetId
    current.targetDropIndex = nextDropIndex

    this.#showGhost(current, canCreateNewWindow && hit.kind === 'desktop')

    if (prevTargetId !== nextTargetId || prevDropIndex !== nextDropIndex) {
      if (prevTargetId !== null && prevTargetId !== nextTargetId) {
        const prevTarget = windows.find((win) => win.id === prevTargetId)
        if (prevTarget && !prevTarget.isDestroyed()) prevTarget.publish()
      }
      if (hit.kind === 'dock' && !hit.target.isDestroyed()) {
        hit.target.publish()
      }
    }
    return true
  }

  end(sourceWindowId: number, screenX: number, screenY: number): boolean {
    const current = this.#active
    if (this.#disposed || current === null || current.sourceWindowId !== sourceWindowId) {
      return false
    }

    const finalX = Number.isFinite(screenX) ? screenX : current.screenX
    const finalY = Number.isFinite(screenY) ? screenY : current.screenY
    const prevTargetId = current.targetWindowId
    const windows = this.#host.windowsInZOrder()
    const source = windows.find((win) => win.id === sourceWindowId)
    const liveMeta =
      source && !source.isDestroyed() && !source.isClosing()
        ? source.tabMetaOf(current.tabId)
        : null
    const hit: TabDragHit =
      source && liveMeta
        ? hitTestTabDropTarget(windows, source, liveMeta, finalX, finalY, {
            ...(this.#host.isMac !== undefined ? { isMac: this.#host.isMac } : {}),
            ...(this.#host.hidden !== undefined ? { hidden: this.#host.hidden } : {}),
          })
        : { kind: 'desktop' }

    // Clear active drag & hide ghost BEFORE materializing so no stale preview or ghost persists.
    this.#active = null
    this.#ghost.hide()

    let transferred = false
    if (source && liveMeta) {
      if (hit.kind === 'dock' && hit.target.profileId === source.profileId) {
        transferred = this.#host.transferTab(source.id, current.tabId, {
          kind: 'window',
          windowId: hit.target.id,
          index: hit.index,
        })
      } else if (hit.kind === 'desktop' && source.tabCount > 1) {
        const bounds: WindowBounds = {
          x: Math.round(finalX - current.grabOffsetX),
          y: Math.round(finalY - NEW_WINDOW_DROP_Y_OFFSET),
          width: current.sourceBounds.width,
          height: current.sourceBounds.height,
        }
        transferred = this.#host.transferTab(source.id, current.tabId, { kind: 'new', bounds })
      }
    }

    if (!transferred) {
      const toPublish = new Set<number>([sourceWindowId])
      if (prevTargetId !== null) toPublish.add(prevTargetId)
      if (hit.kind === 'dock') toPublish.add(hit.target.id)
      for (const win of this.#host.windowsInZOrder()) {
        if (toPublish.has(win.id) && !win.isDestroyed()) win.publish()
      }
    }
    return transferred
  }

  cancel(sourceWindowId?: number): boolean {
    const current = this.#active
    if (current === null) return false
    if (sourceWindowId !== undefined && current.sourceWindowId !== sourceWindowId) return false

    const sourceId = current.sourceWindowId
    const targetId = current.targetWindowId
    this.#active = null
    this.#ghost.hide()

    const toPublish = new Set<number>([sourceId])
    if (targetId !== null) toPublish.add(targetId)
    for (const win of this.#host.windowsInZOrder()) {
      if (toPublish.has(win.id) && !win.isDestroyed()) win.publish()
    }
    return true
  }

  onWindowClosed(windowId: number): void {
    if (this.#disposed) return
    const current = this.#active
    if (current !== null) {
      if (current.sourceWindowId === windowId) {
        this.cancel()
      } else {
        if (current.targetWindowId === windowId) {
          current.targetWindowId = null
          current.targetDropIndex = null
        }
        this.move(current.sourceWindowId, current.screenX, current.screenY)
      }
    }
    const remaining = this.#host.windowsInZOrder()
    if (remaining.length === 0 || remaining.every((win) => win.isDestroyed())) {
      this.#ghost.destroyWindow()
    }
  }

  onTabRemoved(windowId: number, tabId: number): void {
    const current = this.#active
    if (current === null || current.sourceWindowId !== windowId) return
    if (current.tabId === tabId) {
      this.cancel()
      return
    }
    this.move(current.sourceWindowId, current.screenX, current.screenY)
  }

  dispose(): void {
    if (this.#disposed) return
    if (this.#active !== null) {
      this.cancel()
    }
    this.#disposed = true
    this.#ghost.dispose()
  }

  #hasSameProfileDockCandidate(
    windows: readonly TabDragWindowLike[],
    source: TabDragWindowLike,
  ): boolean {
    const hidden = this.#host.hidden === true
    if (this.#host.isMac === true && !hidden && source.isFullScreen) return false
    return windows.some(
      (candidate) =>
        candidate.id !== source.id &&
        candidate.profileId === source.profileId &&
        isWindowInteractive(candidate, hidden),
    )
  }

  #showGhost(drag: ActiveTabDrag, canCreateNewWindow: boolean): void {
    const state: TabGhostState = {
      title: drag.title,
      icon: drag.icon,
      account: drag.account,
      isPrivate: drag.isPrivate,
      agentColor: drag.agentColor,
      docking: drag.targetWindowId !== null,
      canCreateWindow: canCreateNewWindow && drag.targetWindowId === null,
      language: this.#host.language(),
    }
    const bounds = ghostBoundsFor(drag.screenX, drag.screenY, drag.grabOffsetX, drag.grabOffsetY)
    this.#ghost.show(state, bounds)
  }
}

/**
 * Creates the hardened, non-focusable, pointer-transparent, own-page-locked floating ghost window
 * used while tearing off a tab. Returns a strict no-op host when `hidden` is true so `--hidden`
 * sessions never create or reveal any window.
 */
export function createTabDragGhost(options: TabDragGhostOptions): TabDragGhost {
  if (options.hidden) {
    return {
      show: () => undefined,
      hide: () => undefined,
      destroyWindow: () => undefined,
      dispose: () => undefined,
    }
  }

  let win: TabDragGhostBrowserWindow | null = null
  let ready = false
  let visible = false
  let disposed = false
  let pendingState: TabGhostState | null = null
  let pendingBounds: WindowBounds | null = null
  let lastBounds: WindowBounds | null = null
  let lastPayloadKey = ''

  const applyBounds = (target: TabDragGhostBrowserWindow, bounds: WindowBounds): void => {
    const next: WindowBounds = {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    }
    if (
      lastBounds !== null &&
      lastBounds.x === next.x &&
      lastBounds.y === next.y &&
      lastBounds.width === next.width &&
      lastBounds.height === next.height
    ) {
      return
    }
    lastBounds = next
    target.setBounds(next)
  }

  const pushState = (contents: TabDragGhostWebContents, state: TabGhostState): void => {
    const key = JSON.stringify(state)
    if (key === lastPayloadKey) return
    lastPayloadKey = key
    if (!contents.isDestroyed()) contents.send('tab-ghost', state)
  }

  const ensureWindow = (initialBounds: WindowBounds): TabDragGhostBrowserWindow => {
    if (win !== null && !win.isDestroyed()) return win
    ready = false
    lastBounds = null
    lastPayloadKey = ''

    const created = options.createBrowserWindow({
      show: false,
      focusable: false,
      transparent: true,
      frame: false,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      backgroundColor: '#00000000',
      x: Math.round(initialBounds.x),
      y: Math.round(initialBounds.y),
      width: Math.round(initialBounds.width),
      height: Math.round(initialBounds.height),
      webPreferences: {
        preload: options.preloadPath,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    })
    created.setIgnoreMouseEvents(true)
    created.setAlwaysOnTop(true, 'floating')

    const contents = created.webContents
    contents.on('will-navigate', (event) => {
      event.preventDefault()
    })
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.once('did-finish-load', () => {
      if (disposed || win !== created || created.isDestroyed() || contents.isDestroyed()) return
      ready = true
      if (!visible || pendingState === null || pendingBounds === null) {
        if (created.isVisible()) created.hide()
        return
      }
      applyBounds(created, pendingBounds)
      pushState(contents, pendingState)
      created.showInactive()
    })
    created.once('closed', () => {
      if (win === created) {
        win = null
        ready = false
        lastBounds = null
        lastPayloadKey = ''
      }
    })

    const load = options.devUrl
      ? contents.loadURL(`${options.devUrl}#tab-ghost`)
      : contents.loadFile(options.rendererPagePath, { hash: 'tab-ghost' })
    void load.catch(() => undefined)

    win = created
    return created
  }

  const destroyWindow = (): void => {
    visible = false
    pendingState = null
    pendingBounds = null
    lastBounds = null
    lastPayloadKey = ''
    const current = win
    win = null
    ready = false
    if (current !== null && !current.isDestroyed()) current.destroy()
  }

  return {
    show(state, bounds) {
      if (disposed) return
      visible = true
      pendingState = state
      pendingBounds = bounds
      const target = ensureWindow(bounds)
      if (!ready || target.isDestroyed()) return
      applyBounds(target, bounds)
      pushState(target.webContents, state)
      if (!target.isVisible()) target.showInactive()
    },
    hide() {
      visible = false
      pendingState = null
      pendingBounds = null
      lastPayloadKey = ''
      if (win === null || win.isDestroyed()) return
      if (ready && !win.webContents.isDestroyed()) {
        win.webContents.send('tab-ghost', null)
      }
      if (win.isVisible()) win.hide()
    },
    destroyWindow,
    dispose() {
      if (disposed) return
      disposed = true
      destroyWindow()
    },
  }
}
