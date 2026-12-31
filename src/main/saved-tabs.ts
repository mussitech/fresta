import { keptAddress } from '../shared/bookmarks.ts'
import { readJson, writeJson } from './json-file.ts'

const SAVE_AFTER = 1000
/** How many pages a tab can go back, and forward, after a restart. */
const KEPT_STEPS = 25

export const DEFAULT_WINDOW_WIDTH = 1360
export const DEFAULT_WINDOW_HEIGHT = 880
export const MIN_WINDOW_WIDTH = 640
export const MIN_WINDOW_HEIGHT = 480
export const WINDOW_CASCADE_OFFSET = 26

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

export interface WindowBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface SavedSession {
  tabs: SavedTab[]
  /** The place of the tab that was on screen. */
  active: number
  /** Last normal window bounds, clamped inside the display workArea on restore. */
  bounds?: WindowBounds
}

export type SavedSessionInput = SavedSession | readonly SavedSession[]

export interface SavedWindowsSession {
  version: 2
  windows: SavedSession[]
}

interface PersistedTabsFile extends SavedWindowsSession {
  /** Primary window tabs mirror for v1.0.3 downgrade and compatibility checks. */
  tabs: SavedTab[]
  active: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSessionList(value: SavedSessionInput): value is readonly SavedSession[] {
  return Array.isArray(value)
}

function parseBounds(value: unknown): WindowBounds | undefined {
  if (!isRecord(value)) return undefined
  const { x, y, width, height } = value
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return undefined
  }
  const roundedW = Math.round(width)
  const roundedH = Math.round(height)
  if (roundedW <= 0 || roundedH <= 0) return undefined
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: roundedW,
    height: roundedH,
  }
}

export interface WindowBoundsSource {
  isDestroyed(): boolean
  getNormalBounds(): WindowBounds
  getBounds(): WindowBounds
}

/** Reads and rounds a live window's normal bounds to integers, falling back to `getBounds()`. */
export function normalBoundsOf(win: WindowBoundsSource): WindowBounds | undefined {
  if (win.isDestroyed()) return undefined
  return parseBounds(win.getNormalBounds()) ?? parseBounds(win.getBounds())
}

/** Clamps window bounds so restored or cascaded windows stay fully inside the target display workArea. */
export function clampWindowBounds(
  bounds: WindowBounds,
  workArea: WindowBounds,
  minSize: { readonly width: number; readonly height: number } = {
    width: MIN_WINDOW_WIDTH,
    height: MIN_WINDOW_HEIGHT,
  },
): WindowBounds {
  const areaX = Number.isFinite(workArea.x) ? Math.round(workArea.x) : 0
  const areaY = Number.isFinite(workArea.y) ? Math.round(workArea.y) : 0
  const areaW =
    Number.isFinite(workArea.width) && workArea.width > 0
      ? Math.floor(workArea.width)
      : DEFAULT_WINDOW_WIDTH
  const areaH =
    Number.isFinite(workArea.height) && workArea.height > 0
      ? Math.floor(workArea.height)
      : DEFAULT_WINDOW_HEIGHT

  const minW = Math.min(Math.max(1, Math.round(minSize.width)), areaW)
  const minH = Math.min(Math.max(1, Math.round(minSize.height)), areaH)

  const rawW =
    Number.isFinite(bounds.width) && bounds.width > 0
      ? Math.round(bounds.width)
      : DEFAULT_WINDOW_WIDTH
  const rawH =
    Number.isFinite(bounds.height) && bounds.height > 0
      ? Math.round(bounds.height)
      : DEFAULT_WINDOW_HEIGHT
  const width = Math.min(areaW, Math.max(minW, rawW))
  const height = Math.min(areaH, Math.max(minH, rawH))

  const rawX = Number.isFinite(bounds.x) ? Math.round(bounds.x) : areaX
  const rawY = Number.isFinite(bounds.y) ? Math.round(bounds.y) : areaY
  const maxX = areaX + areaW - width
  const maxY = areaY + areaH - height
  const x = Math.min(maxX, Math.max(areaX, rawX))
  const y = Math.min(maxY, Math.max(areaY, rawY))

  return { x, y, width, height }
}

/** Offsets a new window gently from its parent window and clamps it inside the display workArea. */
export function cascadeWindowBounds(
  parent: WindowBounds,
  workArea: WindowBounds,
  offset = WINDOW_CASCADE_OFFSET,
): WindowBounds {
  const step = Number.isFinite(offset) ? Math.round(offset) : WINDOW_CASCADE_OFFSET
  return clampWindowBounds(
    {
      x: parent.x + step,
      y: parent.y + step,
      width: parent.width,
      height: parent.height,
    },
    workArea,
  )
}

/** Only pages of the web, and without a password in their address. */
function pagesIn(list: unknown): PastPage[] {
  if (!Array.isArray(list)) return []
  const pages: PastPage[] = []
  for (const entry of list) {
    if (!isRecord(entry)) continue
    const rawUrl = entry['url']
    const url = typeof rawUrl === 'string' ? keptAddress(rawUrl) : null
    if (url === null) continue
    const rawTitle = entry['title']
    pages.push({ url, title: typeof rawTitle === 'string' ? rawTitle : url })
  }
  return pages
}

function parseSavedTab(entry: unknown): SavedTab | null {
  if (!isRecord(entry)) return null
  const rawUrl = entry['url']
  const url = typeof rawUrl === 'string' ? keptAddress(rawUrl) : null
  if (url === null) return null
  const rawTitle = entry['title']
  const rawIcon = entry['icon']
  const rawAccountId = entry['accountId']
  const pinned = entry['pinned'] === true
  return {
    url,
    title: typeof rawTitle === 'string' ? rawTitle : url,
    icon: typeof rawIcon === 'string' ? rawIcon : '',
    accountId: typeof rawAccountId === 'string' ? rawAccountId : null,
    ...(pinned ? { pinned: true } : {}),
    back: pagesIn(entry['back']).slice(-KEPT_STEPS),
    forward: pagesIn(entry['forward']).slice(0, KEPT_STEPS),
  }
}

function parseSavedSession(entry: unknown): SavedSession {
  if (!isRecord(entry)) return { tabs: [], active: 0 }
  const rawTabs = entry['tabs']
  const rawActive = entry['active']
  const targetActive =
    typeof rawActive === 'number' && Number.isInteger(rawActive) && rawActive >= 0 ? rawActive : -1
  const tabs: SavedTab[] = []
  let active = 0
  if (Array.isArray(rawTabs)) {
    for (let index = 0; index < rawTabs.length; index++) {
      const parsed = parseSavedTab(rawTabs[index])
      if (parsed === null) continue
      if (index === targetActive) active = tabs.length
      tabs.push(parsed)
    }
  }
  if (tabs.length === 0 || active >= tabs.length) active = 0
  const bounds = parseBounds(entry['bounds'])
  return {
    tabs,
    active,
    ...(bounds !== undefined ? { bounds } : {}),
  }
}

function sanitizeSession(session: SavedSession): SavedSession {
  const tabs: SavedTab[] = []
  let active = 0
  for (let index = 0; index < session.tabs.length; index++) {
    const tab = session.tabs[index]
    if (!tab) continue
    const url = keptAddress(tab.url)
    if (url === null) continue
    if (index === session.active) active = tabs.length
    tabs.push({
      url,
      title: tab.title,
      icon: tab.icon,
      accountId: tab.accountId,
      ...(tab.pinned === true ? { pinned: true } : {}),
      back: pagesIn(tab.back).slice(-KEPT_STEPS),
      forward: pagesIn(tab.forward).slice(0, KEPT_STEPS),
    })
  }
  if (tabs.length === 0) active = 0
  else if (active >= tabs.length) active = 0
  const bounds = parseBounds(session.bounds)
  return {
    tabs,
    active,
    ...(bounds !== undefined ? { bounds } : {}),
  }
}

/** The person's windows and tabs, for the next start. */
export class SavedTabs {
  readonly #path: string
  readonly #current: () => SavedSessionInput | null
  #timer: NodeJS.Timeout | undefined
  #written = ''
  #isOver = false
  #preserveExisting = false

  constructor(path: string, current: () => SavedSessionInput | null) {
    this.#path = path
    this.#current = current
  }

  /** Reads all persisted windows, seamlessly accepting both v2 `windows[]` and legacy v1 `{ tabs, active }`. */
  readWindows(): SavedSession[] {
    const raw = readJson(this.#path)
    if (!isRecord(raw)) return []
    const rawWindows = raw['windows']
    if (Array.isArray(rawWindows)) {
      return rawWindows
        .map((entry) => parseSavedSession(entry))
        .filter((session) => session.tabs.length > 0)
    }
    if (Array.isArray(raw['tabs'])) {
      const legacy = parseSavedSession(raw)
      return legacy.tabs.length > 0 ? [legacy] : []
    }
    return []
  }

  /** Reads the primary persisted window session, or an empty session when none was saved. */
  read(): SavedSession {
    return this.readWindows()[0] ?? { tabs: [], active: 0 }
  }

  /** Something changed: written soon, so that not even a crash loses the tabs. */
  touch(): void {
    if (this.#isOver) return
    this.#timer ??= setTimeout(() => {
      this.#save()
    }, SAVE_AFTER)
  }

  /** The last window is closing or the app is quitting: lock after saving so teardown never wipes tabs. */
  finish(snapshot?: SavedSessionInput): void {
    if (this.#isOver) return
    this.#save(snapshot)
    this.#isOver = true
  }

  /** Re-arms persistence when a new window opens after all windows of a profile closed (e.g. macOS Dock keep-alive). */
  rearm(): void {
    clearTimeout(this.#timer)
    this.#timer = undefined
    this.#written = ''
    this.#isOver = false
    this.#preserveExisting = true
  }

  #save(snapshot?: SavedSessionInput): void {
    clearTimeout(this.#timer)
    this.#timer = undefined
    const current = snapshot ?? this.#current()
    if (current === null) return
    const rawWindows = isSessionList(current) ? current : [current]
    const windows = rawWindows
      .map((session) => sanitizeSession(session))
      .filter((session) => session.tabs.length > 0)
    if (this.#preserveExisting && windows.length === 0) return
    this.#preserveExisting = false
    const primary = windows[0]
    const payload: PersistedTabsFile = {
      version: 2,
      windows,
      tabs: primary?.tabs ?? [],
      active: primary?.active ?? 0,
    }
    const text = JSON.stringify(payload)
    if (text === this.#written) return
    this.#written = text
    writeJson(this.#path, payload)
  }
}
