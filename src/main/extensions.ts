import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  session,
  type MenuItemConstructorOptions,
  type Rectangle,
  type Session,
  type WebContents,
} from 'electron'
import { ElectronChromeExtensions } from 'electron-chrome-extensions'
import {
  isExtensionId,
  isExtensionPartition,
  isSafeBadgeColor,
  isSafePngDataUrl,
  MAX_STATE_ENTRIES,
  parseExtensionId,
  parseExtensionsState,
  type ExtensionActionItem,
  type ExtensionInfo,
  type ExtensionSource,
  type ExtensionsState,
  type InstallExtensionResult,
} from '../shared/extensions.ts'
import {
  DEFAULT_PROFILE_ID,
  isPartitionOwnedByProfile,
  partitionOfProfile,
} from '../shared/profiles.ts'
import { installStoreExtension, removeStoredExtension, verifyManifestKey } from './crx-installer.ts'
import {
  areRequestedOriginsDeclared,
  authorizeRouterCall,
  cookieMatchesHostPatterns,
  extractCallerExtensionId,
  extractManifestAccess,
  filterTabsQueryResults,
  isAllowedEventForExtension,
  isHttpOrHttpsUrl,
  isSafeExtensionTabUrl,
  isSameExtensionOrigin,
  MAX_EXTENSION_ICON_BYTES,
  MAX_EXTENSION_JSON_BYTES,
  readBoundedJson,
  redactExtensionEventArgs,
  redactTabDetails,
  redactWindowDetails,
  resolveExtensionPopupUrl,
  resolveInside,
  sanitizePermissionDisplayText,
  type GrantedExtensionAccess,
} from './extension-security.ts'
import { HIDDEN, QUIET } from './hidden.ts'
import { readJson, writeJson } from './json-file.ts'
import { texts } from './language.ts'

export { isSafeExtensionTabUrl, resolveInside }

const CRX_MV2_PRELOAD_ID = 'crx-mv2-preload'
const CRX_MV3_PRELOAD_ID = 'crx-mv3-preload'
const ALIAS_FRAME_PRELOAD_ID = 'fresta-ext-browser-alias-frame'
const ALIAS_SW_PRELOAD_ID = 'fresta-ext-browser-alias-sw'

const POPUP_MIN_WIDTH = 25
const POPUP_MIN_HEIGHT = 25
const POPUP_MAX_WIDTH = 800
const POPUP_MAX_HEIGHT = 600
const POPUP_FALLBACK_MS = 150
const POPUP_BLUR_CLOSE_MS = 80
const MAX_ICON_CACHE_ENTRIES = 256
const MAX_PERMISSION_DIALOG_NAME_LEN = 80
const MAX_PERMISSION_DIALOG_ITEM_LEN = 120
const MAX_PERMISSION_DIALOG_ITEMS = 20
const MSG_PLACEHOLDER_PATTERN = /^__MSG_([A-Za-z0-9_@]+)__$/
const SAFE_LOCALE_PATTERN = /^[A-Za-z0-9_-]{1,32}$/

const hardenedDelegates = new WeakSet<object>()
const hardenedRouters = new WeakSet<object>()

interface ParsedManifest {
  name: string
  version: string
  description: string
  manifestVersion: number
  key: string | null
  defaultLocale: string | null
  hasServiceWorker: boolean
  optionsPage: string | null
  iconPath: string | null
  permissions: string[]
  hasAction: boolean
}

interface CatalogEntry {
  id: string
  name: string
  version: string
  description: string
  source: ExtensionSource
  path: string
  optionsUrl: string | null
  iconDataUrl: string
  permissions: string[]
  manifestVersion: number
  hasServiceWorker: boolean
}

interface ActionTabDetails {
  title?: string
  text?: string
  color?: string
  popup?: string
  iconModified?: number
}

interface ActionStateEntry extends ActionTabDetails {
  id: string
  tabs: Record<string, ActionTabDetails>
}

interface BrowserActionBridge {
  getState: () => unknown
  activate: (
    event: { type: 'frame'; sender: { id: number } },
    details: {
      eventType: 'click' | 'contextmenu'
      extensionId: string
      tabId: number
      anchorRect: Rectangle
      alignment?: string
    },
  ) => void
  handleCRXRequest: (request: Request) => Response
  observers: Set<{ isDestroyed: () => boolean; send: (channel: string) => void }>
}

interface RoutingDelegateLike {
  onRouterMessage: (
    event: unknown,
    extensionId: unknown,
    handlerName: unknown,
    ...args: unknown[]
  ) => Promise<unknown>
  onRemoteMessage: (
    event: unknown,
    sessionPartition: unknown,
    handlerName: unknown,
    ...args: unknown[]
  ) => Promise<unknown>
  onAddListener: (event: unknown, extensionId: unknown, eventName: unknown) => unknown
  onRemoveListener: (event: unknown, extensionId: unknown, eventName: unknown) => unknown
}

interface RouterListenerEntry {
  type?: unknown
  extensionId?: unknown
  host?: unknown
}

interface RouterLike {
  delegate?: unknown
  listeners: Map<string, RouterListenerEntry[]>
  onExtensionMessage: (
    event: unknown,
    extensionId: unknown,
    handlerName: unknown,
    ...args: unknown[]
  ) => Promise<unknown>
  addListener: (listener: unknown, extensionId: unknown, eventName: unknown) => unknown
  sendEvent: (targetExtensionId: unknown, eventName: unknown, ...args: unknown[]) => void
}

interface StoreLike {
  getTabById: (tabId: number) => WebContents | undefined
  getActiveTabOfCurrentWindow: () => WebContents | undefined
}

interface PermissionsApiLike {
  permissionMap: Map<string, { permissions?: unknown; origins?: unknown }>
}

interface CrxInternals {
  router: RouterLike
  store: StoreLike
  permissionsApi: PermissionsApiLike | null
}

interface PopupLike {
  extensionId: string
  browserWindow?: BrowserWindow
  destroy: () => void
  isDestroyed: () => boolean
  whenReady: () => Promise<void>
  setSize: (rect: Partial<Rectangle>) => void
  updatePosition?: () => void
  on: (event: string, listener: (...args: unknown[]) => void) => void
}

interface ManagedSession {
  partition: string
  crx: ElectronChromeExtensions
  browserAction: BrowserActionBridge | null
  observer: { isDestroyed: () => boolean; send: (channel: string) => void } | null
  onLoaded: () => void
  onUnloaded: () => void
  activeTab: WebContents | null
  ready: Promise<void>
  isReady: boolean
}

interface ActivePopup {
  popup: PopupLike
  session: Session
  fallbackTimer: ReturnType<typeof setTimeout> | null
}

export interface ExtensionCallbacks {
  createTab: (url: string, partition: string, activate: boolean) => WebContents
  selectTab: (tab: WebContents) => void
  removeTab: (tab: WebContents) => void
  canRemoveTab: (tab: WebContents) => boolean
  blockAgentCertificate: (tabId: number, url: string) => boolean
  openOptions: (url: string) => void
  openExtensionsSettings: () => void
  isPinnedTab?: (tabId: number) => boolean
}

function hashToExtensionId(bytes: Buffer): string {
  const hex = createHash('sha256').update(bytes).digest().subarray(0, 16).toString('hex')
  let result = ''
  for (const ch of hex) {
    const nibble = parseInt(ch, 16)
    result += String.fromCharCode(97 + (Number.isNaN(nibble) ? 0 : nibble))
  }
  return result
}

function computeExtensionId(manifestKey: string | null, realDir: string): string {
  if (manifestKey !== null && manifestKey !== '') {
    return hashToExtensionId(Buffer.from(manifestKey, 'base64'))
  }
  const encoded =
    process.platform === 'win32' ? Buffer.from(realDir, 'utf16le') : Buffer.from(realDir, 'utf8')
  return hashToExtensionId(encoded)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function pickBestIconPath(iconField: unknown): string | null {
  if (typeof iconField === 'string') {
    const trimmed = iconField.trim()
    return trimmed === '' ? null : trimmed
  }
  if (!isRecord(iconField)) return null
  const candidates: { size: number; path: string }[] = []
  for (const [key, value] of Object.entries(iconField)) {
    if (typeof value !== 'string' || value.trim() === '') continue
    const size = Number.parseInt(key, 10)
    if (!Number.isFinite(size) || size <= 0) continue
    candidates.push({ size, path: value.trim() })
  }
  if (candidates.length === 0) return null
  candidates.sort((a, b) => a.size - b.size)
  const preferred = candidates.find((item) => item.size >= 32) ?? candidates.at(-1)
  return preferred?.path ?? null
}

function resolveLocaleMessage(extDir: string, raw: string, defaultLocale: string | null): string {
  const match = MSG_PLACEHOLDER_PATTERN.exec(raw.trim())
  const key = match?.[1]
  if (key === undefined) return raw
  const locales = [
    ...new Set(
      [defaultLocale, 'en', 'en_US'].filter(
        (item): item is string => typeof item === 'string' && SAFE_LOCALE_PATTERN.test(item),
      ),
    ),
  ]
  const lowerKey = key.toLowerCase()
  for (const locale of locales) {
    const filePath = resolveInside(extDir, `_locales/${locale}/messages.json`)
    if (filePath === null || !existsSync(filePath)) continue
    const parsed = readBoundedJson(filePath, MAX_EXTENSION_JSON_BYTES)
    if (!isRecord(parsed)) continue
    for (const [entryKey, entryValue] of Object.entries(parsed)) {
      if (entryKey.toLowerCase() !== lowerKey) continue
      if (typeof entryValue === 'object' && entryValue !== null) {
        const holder: { message?: unknown } = entryValue
        if (typeof holder.message === 'string' && holder.message.trim() !== '') {
          return holder.message.trim()
        }
      }
    }
  }
  return raw
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const items: string[] = []
  for (const entry of value) {
    if (typeof entry === 'string' && entry.trim() !== '') items.push(entry.trim())
  }
  return items
}

function parseManifest(raw: unknown, extDir?: string): ParsedManifest | null {
  if (typeof raw !== 'object' || raw === null) return null
  const m: {
    name?: unknown
    version?: unknown
    description?: unknown
    manifest_version?: unknown
    key?: unknown
    default_locale?: unknown
    background?: unknown
    options_page?: unknown
    options_ui?: unknown
    action?: unknown
    browser_action?: unknown
    icons?: unknown
    permissions?: unknown
    host_permissions?: unknown
  } = raw
  if (typeof m.name !== 'string' || m.name.trim() === '') return null
  if (typeof m.version !== 'string' || m.version.trim() === '') return null
  const manifestVersion = typeof m.manifest_version === 'number' ? m.manifest_version : 3
  const defaultLocale =
    typeof m.default_locale === 'string' && m.default_locale.trim() !== ''
      ? m.default_locale.trim()
      : null
  const rawName = m.name.trim()
  const rawDesc = typeof m.description === 'string' ? m.description.trim() : ''
  const name = extDir !== undefined ? resolveLocaleMessage(extDir, rawName, defaultLocale) : rawName
  const description =
    extDir !== undefined ? resolveLocaleMessage(extDir, rawDesc, defaultLocale) : rawDesc
  const key = typeof m.key === 'string' && m.key.trim() !== '' ? m.key.trim() : null

  let hasServiceWorker = false
  if (typeof m.background === 'object' && m.background !== null) {
    const bg: { service_worker?: unknown } = m.background
    hasServiceWorker = typeof bg.service_worker === 'string' && bg.service_worker.trim() !== ''
  }

  let optionsPage: string | null = null
  if (typeof m.options_ui === 'object' && m.options_ui !== null) {
    const ui: { page?: unknown } = m.options_ui
    if (typeof ui.page === 'string' && ui.page.trim() !== '') optionsPage = ui.page.trim()
  }
  if (optionsPage === null && typeof m.options_page === 'string' && m.options_page.trim() !== '') {
    optionsPage = m.options_page.trim()
  }

  const actionField = manifestVersion === 3 ? m.action : m.browser_action
  const hasAction = typeof actionField === 'object' && actionField !== null
  let actionIconPath: string | null = null
  if (hasAction) {
    const actionObj: { default_icon?: unknown } = actionField
    actionIconPath = pickBestIconPath(actionObj.default_icon)
  }
  const iconPath = actionIconPath ?? pickBestIconPath(m.icons)

  const permissions = [
    ...new Set([...readStringArray(m.permissions), ...readStringArray(m.host_permissions)]),
  ]

  return {
    name,
    version: m.version.trim(),
    description,
    manifestVersion,
    key,
    defaultLocale,
    hasServiceWorker,
    optionsPage,
    iconPath,
    permissions,
    hasAction,
  }
}

function readManifestFromDir(extDir: string): ParsedManifest | null {
  const manifestPath = resolveInside(extDir, 'manifest.json')
  if (manifestPath === null) return null
  const parsed = readBoundedJson(manifestPath, MAX_EXTENSION_JSON_BYTES)
  if (parsed === null) return null
  return parseManifest(parsed, extDir)
}

function compareVersions(a: string, b: string): number {
  const partsA = a.split(/[._-]/).map((part) => Number.parseInt(part, 10) || 0)
  const partsB = b.split(/[._-]/).map((part) => Number.parseInt(part, 10) || 0)
  const len = Math.max(partsA.length, partsB.length)
  for (let index = 0; index < len; index += 1) {
    const left = partsA[index] ?? 0
    const right = partsB[index] ?? 0
    if (left !== right) return left - right
  }
  return 0
}

function optionsUrlFor(id: string, optionsPage: string | null): string | null {
  if (optionsPage === null) return null
  try {
    const url = new URL(optionsPage, `chrome-extension://${id}/`)
    return isSameExtensionOrigin(url.href, id) ? url.href : null
  } catch {
    return null
  }
}

function normalizeBadgeColor(raw: unknown): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    return isSafeBadgeColor(trimmed) ? trimmed : ''
  }
  if (Array.isArray(raw) && (raw.length === 3 || raw.length === 4)) {
    const nums = raw.map((part) => (typeof part === 'number' && Number.isFinite(part) ? part : NaN))
    if (nums.some((n) => Number.isNaN(n))) return ''
    const r = Math.min(255, Math.max(0, Math.round(nums[0] ?? 0)))
    const g = Math.min(255, Math.max(0, Math.round(nums[1] ?? 0)))
    const b = Math.min(255, Math.max(0, Math.round(nums[2] ?? 0)))
    if (nums.length === 3) return `rgb(${r}, ${g}, ${b})`
    const rawAlpha = nums[3] ?? 255
    const alpha = Math.min(1, Math.max(0, rawAlpha / 255))
    return `rgba(${r}, ${g}, ${b}, ${alpha})`
  }
  return ''
}

function parseActionTabDetails(raw: unknown): ActionTabDetails {
  if (typeof raw !== 'object' || raw === null) return {}
  const item: {
    title?: unknown
    text?: unknown
    color?: unknown
    popup?: unknown
    iconModified?: unknown
  } = raw
  const details: ActionTabDetails = {}
  if (typeof item.title === 'string') details.title = item.title
  if (typeof item.text === 'string') details.text = item.text
  const color = normalizeBadgeColor(item.color)
  if (color !== '') details.color = color
  if (typeof item.popup === 'string') details.popup = item.popup
  if (typeof item.iconModified === 'number' && Number.isFinite(item.iconModified)) {
    details.iconModified = item.iconModified
  }
  return details
}

function parseBrowserActionState(raw: unknown): ActionStateEntry[] {
  if (typeof raw !== 'object' || raw === null) return []
  const container: { actions?: unknown } = raw
  if (!Array.isArray(container.actions)) return []
  const entries: ActionStateEntry[] = []
  for (const item of container.actions) {
    if (!isRecord(item)) continue
    const holder: { id?: unknown; tabs?: unknown } = item
    if (typeof holder.id !== 'string' || !isExtensionId(holder.id)) continue
    const base = parseActionTabDetails(item)
    const tabs: Record<string, ActionTabDetails> = {}
    if (isRecord(holder.tabs)) {
      for (const [tabId, tabValue] of Object.entries(holder.tabs)) {
        tabs[tabId] = parseActionTabDetails(tabValue)
      }
    }
    entries.push({ id: holder.id, ...base, tabs })
  }
  return entries
}

function isBrowserActionBridge(value: unknown): value is BrowserActionBridge {
  if (typeof value !== 'object' || value === null) return false
  const candidate: {
    getState?: unknown
    activate?: unknown
    handleCRXRequest?: unknown
    observers?: unknown
  } = value
  return (
    typeof candidate.getState === 'function' &&
    typeof candidate.activate === 'function' &&
    typeof candidate.handleCRXRequest === 'function' &&
    candidate.observers instanceof Set
  )
}

function extractBrowserActionBridge(crx: unknown): BrowserActionBridge | null {
  if (typeof crx !== 'object' || crx === null) return null
  const holder: { api?: unknown } = crx
  if (typeof holder.api !== 'object' || holder.api === null) return null
  const apiHolder: { browserAction?: unknown } = holder.api
  return isBrowserActionBridge(apiHolder.browserAction) ? apiHolder.browserAction : null
}

function isRoutingDelegateLike(value: unknown): value is RoutingDelegateLike {
  if (typeof value !== 'object' || value === null) return false
  const candidate: {
    onRouterMessage?: unknown
    onRemoteMessage?: unknown
    onAddListener?: unknown
    onRemoveListener?: unknown
  } = value
  return (
    typeof candidate.onRouterMessage === 'function' &&
    typeof candidate.onRemoteMessage === 'function' &&
    typeof candidate.onAddListener === 'function' &&
    typeof candidate.onRemoveListener === 'function'
  )
}

function isRouterLike(value: unknown): value is RouterLike {
  if (typeof value !== 'object' || value === null) return false
  const candidate: {
    listeners?: unknown
    onExtensionMessage?: unknown
    addListener?: unknown
    sendEvent?: unknown
  } = value
  return (
    candidate.listeners instanceof Map &&
    typeof candidate.onExtensionMessage === 'function' &&
    typeof candidate.addListener === 'function' &&
    typeof candidate.sendEvent === 'function'
  )
}

function isStoreLike(value: unknown): value is StoreLike {
  if (typeof value !== 'object' || value === null) return false
  const candidate: {
    getTabById?: unknown
    getActiveTabOfCurrentWindow?: unknown
  } = value
  return (
    typeof candidate.getTabById === 'function' &&
    typeof candidate.getActiveTabOfCurrentWindow === 'function'
  )
}

function isPermissionsApiLike(value: unknown): value is PermissionsApiLike {
  if (typeof value !== 'object' || value === null) return false
  const candidate: { permissionMap?: unknown } = value
  return candidate.permissionMap instanceof Map
}

function extractCrxInternals(crx: unknown): CrxInternals | null {
  if (typeof crx !== 'object' || crx === null) return null
  const holder: { ctx?: unknown; api?: unknown } = crx
  if (typeof holder.ctx !== 'object' || holder.ctx === null) return null
  const ctxHolder: { router?: unknown; store?: unknown } = holder.ctx
  if (!isRouterLike(ctxHolder.router) || !isStoreLike(ctxHolder.store)) return null
  let permissionsApi: PermissionsApiLike | null = null
  if (typeof holder.api === 'object' && holder.api !== null) {
    const apiHolder: { permissions?: unknown } = holder.api
    if (isPermissionsApiLike(apiHolder.permissions)) permissionsApi = apiHolder.permissions
  }
  return {
    router: ctxHolder.router,
    store: ctxHolder.store,
    permissionsApi,
  }
}

function isPopupLike(value: unknown): value is PopupLike {
  if (typeof value !== 'object' || value === null) return false
  const candidate: {
    extensionId?: unknown
    browserWindow?: unknown
    destroy?: unknown
    isDestroyed?: unknown
    whenReady?: unknown
    setSize?: unknown
    updatePosition?: unknown
    on?: unknown
  } = value
  if (
    candidate.browserWindow !== undefined &&
    !(candidate.browserWindow instanceof BrowserWindow)
  ) {
    return false
  }
  if (candidate.updatePosition !== undefined && typeof candidate.updatePosition !== 'function') {
    return false
  }
  return (
    typeof candidate.extensionId === 'string' &&
    typeof candidate.destroy === 'function' &&
    typeof candidate.isDestroyed === 'function' &&
    typeof candidate.whenReady === 'function' &&
    typeof candidate.setSize === 'function' &&
    typeof candidate.on === 'function'
  )
}

function parseMeasuredSize(raw: unknown): { width: number; height: number } | null {
  if (typeof raw !== 'object' || raw === null) return null
  const candidate: { width?: unknown; height?: unknown } = raw
  if (typeof candidate.width !== 'number' || typeof candidate.height !== 'number') return null
  if (!Number.isFinite(candidate.width) || !Number.isFinite(candidate.height)) return null
  if (candidate.width <= 0 || candidate.height <= 0) return null
  return {
    width: Math.min(POPUP_MAX_WIDTH, Math.max(POPUP_MIN_WIDTH, Math.ceil(candidate.width))),
    height: Math.min(POPUP_MAX_HEIGHT, Math.max(POPUP_MIN_HEIGHT, Math.ceil(candidate.height))),
  }
}

function clampPopupBounds(
  popupWin: Electron.BrowserWindow,
  parentWin: Electron.BrowserWindow,
): void {
  if (popupWin.isDestroyed() || parentWin.isDestroyed()) return
  const workArea = screen.getDisplayMatching(parentWin.getBounds()).workArea
  const bounds = popupWin.getBounds()
  const width = Math.max(POPUP_MIN_WIDTH, Math.min(POPUP_MAX_WIDTH, bounds.width, workArea.width))
  const height = Math.max(
    POPUP_MIN_HEIGHT,
    Math.min(POPUP_MAX_HEIGHT, bounds.height, workArea.height),
  )
  const maxX = workArea.x + Math.max(0, workArea.width - width)
  const maxY = workArea.y + Math.max(0, workArea.height - height)
  const x = Math.min(Math.max(workArea.x, bounds.x), maxX)
  const y = Math.min(Math.max(workArea.y, bounds.y), maxY)
  if (x !== bounds.x || y !== bounds.y || width !== bounds.width || height !== bounds.height) {
    popupWin.setBounds({ x, y, width, height })
  }
}

/** Whether an Electron `before-input-event` or `input-event` represents an Escape keydown. */
export function isEscapeInputEvent(inputEvent: unknown): boolean {
  if (!isRecord(inputEvent)) return false
  const type = inputEvent['type']
  if (type !== 'keyDown' && type !== 'rawKeyDown') return false
  return (
    inputEvent['key'] === 'Escape' ||
    inputEvent['keyCode'] === 'Escape' ||
    inputEvent['code'] === 'Escape' ||
    inputEvent['windowsKeyCode'] === 27 ||
    inputEvent['nativeKeyCode'] === 27
  )
}

function safeUnregisterPreload(own: Session, id: string): void {
  try {
    own.unregisterPreloadScript(id)
  } catch {
    // Already unregistered or never registered on this session.
  }
}

function hardenRoutingDelegate(delegate: RoutingDelegateLike): void {
  if (hardenedDelegates.has(delegate)) return
  hardenedDelegates.add(delegate)

  const origOnRouterMessage = delegate.onRouterMessage.bind(delegate)
  const origOnAddListener = delegate.onAddListener.bind(delegate)
  const origOnRemoveListener = delegate.onRemoveListener.bind(delegate)

  const rejectRemoteMessage = (): Promise<never> =>
    Promise.reject(new Error('Remote extension messaging is disabled'))

  const hardenedOnRouterMessage = async (
    event: unknown,
    claimedExtensionId: unknown,
    handlerName: unknown,
    ...args: unknown[]
  ): Promise<unknown> => {
    const callerId = isRecord(event) ? extractCallerExtensionId(event) : null
    if (
      callerId === null ||
      typeof claimedExtensionId !== 'string' ||
      claimedExtensionId !== callerId ||
      typeof handlerName !== 'string'
    ) {
      throw new Error('Unauthorized extension IPC caller')
    }
    return origOnRouterMessage(event, callerId, handlerName, ...args)
  }

  const hardenedOnAddListener = (
    event: unknown,
    claimedExtensionId: unknown,
    eventName: unknown,
  ): unknown => {
    const callerId = isRecord(event) ? extractCallerExtensionId(event) : null
    if (
      callerId === null ||
      typeof claimedExtensionId !== 'string' ||
      claimedExtensionId !== callerId ||
      typeof eventName !== 'string'
    ) {
      return undefined
    }
    return origOnAddListener(event, callerId, eventName)
  }

  const hardenedOnRemoveListener = (
    event: unknown,
    claimedExtensionId: unknown,
    eventName: unknown,
  ): unknown => {
    const callerId = isRecord(event) ? extractCallerExtensionId(event) : null
    if (
      callerId === null ||
      typeof claimedExtensionId !== 'string' ||
      claimedExtensionId !== callerId ||
      typeof eventName !== 'string'
    ) {
      return undefined
    }
    return origOnRemoveListener(event, callerId, eventName)
  }

  delegate.onRouterMessage = hardenedOnRouterMessage
  delegate.onRemoteMessage = rejectRemoteMessage
  delegate.onAddListener = hardenedOnAddListener
  delegate.onRemoveListener = hardenedOnRemoveListener

  ipcMain.removeHandler('crx-msg')
  ipcMain.handle('crx-msg', hardenedOnRouterMessage)
  ipcMain.removeHandler('crx-msg-remote')
  ipcMain.handle('crx-msg-remote', rejectRemoteMessage)
  ipcMain.removeAllListeners('crx-add-listener')
  ipcMain.on('crx-add-listener', hardenedOnAddListener)
  ipcMain.removeAllListeners('crx-remove-listener')
  ipcMain.on('crx-remove-listener', hardenedOnRemoveListener)
}

/**
 * Manages Chrome extensions across persistent browsing sessions owned by a single profile,
 * isolating other profiles, private, temporary, and internal Fresta sessions.
 */
export class ExtensionManager {
  readonly #window: Electron.BrowserWindow
  readonly #profileId: string
  readonly #primaryPartition: string
  readonly #storeDir: string
  readonly #statePath: string
  readonly #onChange: () => void
  readonly #callbacks: ExtensionCallbacks
  readonly #sessions = new Map<Session, ManagedSession>()
  readonly #tabSessions = new WeakMap<WebContents, Session>()
  readonly #catalog = new Map<string, CatalogEntry>()
  readonly #unpackedActualIds = new Map<string, string>()
  readonly #iconCache = new Map<string, string>()
  readonly #dynamicIconCache = new Map<string, string>()
  readonly #dynamicIconPending = new Set<string>()
  #state: ExtensionsState
  #activePopup: ActivePopup | null = null
  #activeSession: Session | null = null
  #activatingExtensionId: string | null = null
  #blurCloseTimer: ReturnType<typeof setTimeout> | null = null
  #addingTab = false
  #syncDepth = 0
  #disposed = false
  #version = 0
  #queue: Promise<void> = Promise.resolve()

  constructor(
    window: Electron.BrowserWindow,
    userData: string,
    onChange: () => void,
    callbacks: ExtensionCallbacks,
    profileId: string = DEFAULT_PROFILE_ID,
  ) {
    this.#window = window
    this.#profileId = profileId
    this.#primaryPartition = partitionOfProfile(profileId)
    this.#storeDir = join(userData, 'Extensions')
    this.#statePath = join(userData, 'extensions-state.json')
    this.#onChange = onChange
    this.#callbacks = callbacks
    this.#state = parseExtensionsState(readJson(this.#statePath))
    this.#rebuildCatalog()
  }

  get version(): number {
    return this.#version
  }

  /** Attaches extension support to a persistent session owned by this profile; ignores all others. */
  attachSession(own: Session, partition: string): void {
    if (this.#disposed) return
    if (!isExtensionPartition(partition, own.isPersistent())) return
    if (!isPartitionOwnedByProfile(partition, this.#profileId)) return
    if (this.#sessions.has(own)) return

    const existing = ElectronChromeExtensions.fromSession(own)
    const crx =
      existing ??
      new ElectronChromeExtensions({
        session: own,
        createTab: (details) => {
          const rawUrl = typeof details.url === 'string' ? details.url : 'about:blank'
          const url = this.#sanitizeCreateTabUrl(own, rawUrl)
          const page = this.#callbacks.createTab(url, partition, details.active !== false)
          return Promise.resolve([page, this.#window])
        },
        selectTab: (tab) => {
          if (this.#addingTab) return
          this.#callbacks.selectTab(tab)
        },
        removeTab: (tab) => {
          if (!this.#callbacks.canRemoveTab(tab)) return
          this.#callbacks.removeTab(tab)
        },
        removeWindow: () => undefined,
        assignTabDetails: (details, tab) => {
          if (!tab.isDestroyed() && this.#callbacks.isPinnedTab) {
            details.pinned = this.#callbacks.isPinnedTab(tab.id)
          }
        },
        requestPermissions: (extension, perms) => this.#requestPermissions(extension, perms),
      })

    this.#hardenSessionRouter(own, crx)
    this.#registerHardenedPreloads(own)

    const browserAction = extractBrowserActionBridge(crx)
    const observer =
      browserAction !== null
        ? {
            isDestroyed: () => this.#disposed || this.#window.isDestroyed(),
            send: (channel: string) => {
              if (
                channel === 'browserAction.update' &&
                !this.#disposed &&
                (this.#activeSession === null || this.#activeSession === own)
              ) {
                this.#notify()
              }
            },
          }
        : null
    if (browserAction !== null && observer !== null) {
      browserAction.observers.add(observer)
    }

    if (existing === undefined) {
      crx.on('browser-action-popup-created', (popup: unknown) => {
        this.#handlePopupCreated(own, popup)
      })
    }

    const onLoaded = (): void => {
      if (this.#syncDepth === 0 && !this.#disposed) this.#notify()
    }
    const onUnloaded = (): void => {
      if (this.#syncDepth === 0 && !this.#disposed) this.#notify()
    }
    own.extensions.on('extension-loaded', onLoaded)
    own.extensions.on('extension-unloaded', onUnloaded)

    const managed: ManagedSession = {
      partition,
      crx,
      browserAction,
      observer,
      onLoaded,
      onUnloaded,
      activeTab: null,
      ready: Promise.resolve(),
      isReady: false,
    }
    this.#sessions.set(own, managed)
    managed.ready = this.#enqueue(async () => {
      if (this.#disposed || !this.#sessions.has(own)) return
      await this.#loadEnabledIntoSession(own)
    }).finally(() => {
      managed.isReady = true
    })
  }

  /** Returns the pending initial extension load promise for `own`, or undefined when ready. */
  pendingSessionLoad(own: Session): Promise<void> | undefined {
    const managed = this.#sessions.get(own)
    if (!managed || managed.isReady) return undefined
    if (this.#enabledCatalogEntries().length === 0) return undefined
    return managed.ready
  }

  /** Registers a tab with its managed session without letting `addTab` hijack focus. */
  addTab(page: WebContents, window: Electron.BrowserWindow, isActive: boolean): void {
    if (this.#disposed || page.isDestroyed()) return
    const own = page.session
    const managed = this.#sessions.get(own)
    if (!managed) return
    this.#tabSessions.set(page, own)
    if (isActive) this.#activeSession = own
    const prevActive =
      managed.activeTab !== null && !managed.activeTab.isDestroyed() ? managed.activeTab : null
    this.#addingTab = true
    try {
      managed.crx.addTab(page, window)
      if (isActive) {
        managed.activeTab = page
        managed.crx.selectTab(page)
      } else if (prevActive !== null && prevActive !== page) {
        managed.crx.selectTab(prevActive)
      }
    } finally {
      this.#addingTab = false
    }
  }

  /** Updates the active tab for extension APIs and closes any open popup. */
  selectTab(page: WebContents): void {
    if (this.#disposed || page.isDestroyed()) return
    this.closePopup()
    const managed = this.#sessions.get(page.session)
    this.#activeSession = managed ? page.session : null
    if (!managed) return
    managed.activeTab = page
    this.#addingTab = true
    try {
      managed.crx.selectTab(page)
    } finally {
      this.#addingTab = false
    }
  }

  /** Unregisters a closed tab from its managed session without touching destroyed WebContents. */
  removeTab(page: WebContents): void {
    const own = this.#tabSessions.get(page)
    this.#tabSessions.delete(page)
    if (this.#disposed || own === undefined) return
    const managed = this.#sessions.get(own)
    if (!managed) return
    if (managed.activeTab === page) {
      managed.activeTab = null
      if (this.#activePopup?.session === own) this.closePopup()
    }
    if (!page.isDestroyed()) {
      try {
        managed.crx.removeTab(page)
      } catch {
        // Tab may already be destroyed and removed by ElectronChromeExtensions.
      }
    }
  }

  /** Detaches an account session (e.g. on `remove-login`) without uninstalling extensions globally. */
  forgetSession(own: Session): void {
    const managed = this.#sessions.get(own)
    if (!managed) return
    if (this.#activePopup?.session === own) this.closePopup()
    if (this.#activeSession === own) this.#activeSession = null
    this.#syncDepth += 1
    try {
      own.extensions.off('extension-loaded', managed.onLoaded)
      own.extensions.off('extension-unloaded', managed.onUnloaded)
      for (const ext of own.extensions.getAllExtensions()) {
        try {
          own.extensions.removeExtension(ext.id)
        } catch {
          // Ignore already-unloaded extensions.
        }
      }
      if (managed.browserAction !== null && managed.observer !== null) {
        managed.browserAction.observers.delete(managed.observer)
      }
      safeUnregisterPreload(own, CRX_MV2_PRELOAD_ID)
      safeUnregisterPreload(own, CRX_MV3_PRELOAD_ID)
      safeUnregisterPreload(own, ALIAS_FRAME_PRELOAD_ID)
      safeUnregisterPreload(own, ALIAS_SW_PRELOAD_ID)
      this.#sessions.delete(own)
    } finally {
      this.#syncDepth -= 1
    }
  }

  /** Restarts MV3 service workers across managed sessions after browsing data is cleared. */
  restartWorkers(): Promise<void> {
    return this.#enqueue(async () => {
      if (this.#disposed) return
      for (const own of [...this.#sessions.keys()]) {
        if (!this.#isSessionLive(own)) continue
        for (const ext of own.extensions.getAllExtensions()) {
          if (!this.#isSessionLive(own)) break
          await this.#startServiceWorker(own, ext)
        }
      }
    })
  }

  /** Lists all installed extensions (enabled and disabled), sorted by name. */
  list(): ExtensionInfo[] {
    const disabled = new Set(this.#state.disabledIds)
    const items: ExtensionInfo[] = []
    for (const entry of this.#catalog.values()) {
      items.push(this.#toInfo(entry, !disabled.has(entry.id)))
    }
    items.sort((a, b) => a.name.localeCompare(b.name))
    return items
  }

  /** Options page URL for an enabled extension, or null when none exists. */
  optionsUrlOf(id: string): string | null {
    if (!isExtensionId(id)) return null
    if (this.#state.disabledIds.includes(id)) return null
    return this.#catalog.get(id)?.optionsUrl ?? null
  }

  /** Computes toolbar action buttons for the active tab, or empty for private/temp/settings views. */
  actionsFor(page: WebContents | undefined, coveredBySettings: boolean): ExtensionActionItem[] {
    if (this.#disposed || coveredBySettings || page === undefined || page.isDestroyed()) return []
    const managed = this.#sessions.get(page.session)
    if (!managed || managed.browserAction === null) return []

    const loadedById = new Map<string, Electron.Extension>()
    for (const ext of page.session.extensions.getAllExtensions()) {
      loadedById.set(ext.id, ext)
    }
    if (loadedById.size === 0) return []

    const stateEntries = parseBrowserActionState(managed.browserAction.getState())
    const tabKey = String(page.id)
    const actions: ExtensionActionItem[] = []

    for (const entry of stateEntries) {
      const loaded = loadedById.get(entry.id)
      if (!loaded) continue
      const tabOverride = entry.tabs[tabKey]
      const title = tabOverride?.title ?? entry.title ?? loaded.name
      const badgeText = tabOverride?.text ?? entry.text ?? ''
      const badgeColor = tabOverride?.color ?? entry.color ?? ''
      const popup = tabOverride?.popup ?? entry.popup ?? ''
      const validPopup = popup !== '' && resolveExtensionPopupUrl(popup, entry.id) !== null
      const iconModified = tabOverride?.iconModified ?? entry.iconModified
      const iconDataUrl = this.#iconForAction(managed, loaded, page.id, iconModified)
      actions.push({
        id: entry.id,
        title,
        iconDataUrl,
        badgeText,
        badgeColor,
        hasPopup: validPopup,
      })
    }
    return actions
  }

  /** Handles left-click (popup or `onClicked`) or right-click (context menu) on a toolbar icon. */
  activateAction(id: string, page: WebContents, anchor: Rectangle, button: 'left' | 'right'): void {
    if (this.#disposed || page.isDestroyed() || this.#window.isDestroyed()) return
    if (!isExtensionId(id)) return
    const managed = this.#sessions.get(page.session)
    if (!managed) return
    const loaded = page.session.extensions.getExtension(id)
    if (!loaded) return

    if (button === 'right') {
      this.closePopup()
      this.#openActionContextMenu(id, loaded.name, anchor)
      return
    }

    if (
      this.#activePopup !== null &&
      !this.#activePopup.popup.isDestroyed() &&
      (this.#activePopup.session !== page.session || this.#activePopup.popup.extensionId !== id)
    ) {
      this.closePopup()
    }

    if (managed.activeTab !== page) {
      managed.activeTab = page
      this.#addingTab = true
      try {
        managed.crx.selectTab(page)
      } finally {
        this.#addingTab = false
      }
    }

    if (managed.browserAction === null) return

    const actionEntries = parseBrowserActionState(managed.browserAction.getState())
    const actionEntry = actionEntries.find((item) => item.id === id)
    const configuredPopup = actionEntry?.tabs[String(page.id)]?.popup ?? actionEntry?.popup ?? ''
    if (configuredPopup !== '' && resolveExtensionPopupUrl(configuredPopup, id) === null) {
      console.error(`Blocked invalid popup URL for extension ${id}`)
      return
    }

    this.#activatingExtensionId = id
    try {
      managed.browserAction.activate(
        { type: 'frame', sender: { id: 0 } },
        {
          eventType: 'click',
          extensionId: id,
          tabId: page.id,
          anchorRect: anchor,
        },
      )
    } catch (error: unknown) {
      console.error(`Failed to activate extension ${id}:`, error)
    } finally {
      this.#activatingExtensionId = null
    }
  }

  /** Installs an extension from the Chrome Web Store by exact URL or 32-char ID. */
  installFromStore(input: unknown): Promise<InstallExtensionResult> {
    return this.#enqueue(async () => {
      if (this.#disposed) return { ok: false, error: texts().extensions.installFailed }
      const id = parseExtensionId(input)
      if (id === null) {
        return { ok: false, error: texts().extensions.invalidInput }
      }

      const primary = this.#ensurePrimarySession()
      const existingCatalog = this.#catalog.get(id)
      if (existingCatalog !== undefined) {
        if (existingCatalog.source === 'unpacked') {
          return { ok: false, error: texts().extensions.alreadyInstalled }
        }
        if (this.#state.disabledIds.includes(id)) {
          await this.#setEnabledInner(id, true)
        }
        const refreshed = this.#catalog.get(id) ?? existingCatalog
        return { ok: true, extension: this.#toInfo(refreshed, true) }
      }

      this.#cleanStaleStoreDir(id)

      let installedPath: string | null = null
      try {
        const installed = await installStoreExtension({
          storeDir: this.#storeDir,
          extensionId: id,
          chromeVersion: process.versions.chrome,
        })
        installedPath = installed.path
        if (!this.#isSessionLive(primary)) {
          removeStoredExtension(this.#storeDir, id)
          return { ok: false, error: texts().extensions.installFailed }
        }
        const loaded = await primary.extensions.loadExtension(installed.path)
        if (!this.#isSessionLive(primary) || loaded.id !== id) {
          try {
            if (primary.extensions.getExtension(loaded.id)) {
              primary.extensions.removeExtension(loaded.id)
            }
          } catch {
            // Ignore cleanup failure on disposed session.
          }
          removeStoredExtension(this.#storeDir, id)
          return { ok: false, error: texts().extensions.installFailed }
        }
        await this.#startServiceWorker(primary, loaded)
        const saved = this.#commitState({
          ...this.#state,
          disabledIds: this.#state.disabledIds.filter((item) => item !== id),
        })
        if (!saved) {
          if (primary.extensions.getExtension(loaded.id)) {
            primary.extensions.removeExtension(loaded.id)
          }
          removeStoredExtension(this.#storeDir, id)
          return { ok: false, error: texts().extensions.installFailed }
        }
        await this.#syncLoadAcrossOtherSessions(primary, loaded.path, id, 'store')
        this.#rebuildCatalog()
        this.#bumpAndNotify()
        const entry = this.#catalog.get(id)
        if (entry === undefined) {
          return { ok: false, error: texts().extensions.installFailed }
        }
        return { ok: true, extension: this.#toInfo(entry, true) }
      } catch (error: unknown) {
        if (installedPath !== null) removeStoredExtension(this.#storeDir, id)
        console.error(`Failed to install Chrome Web Store extension ${id}:`, error)
        return { ok: false, error: texts().extensions.installFailed }
      }
    })
  }

  /** Loads an unpacked extension from a local directory and syncs it to all managed sessions. */
  loadUnpacked(rawDir: string): Promise<InstallExtensionResult> {
    return this.#enqueue(async () => {
      if (this.#disposed) return { ok: false, error: texts().extensions.invalidFolder }
      let realDir: string
      try {
        realDir = realpathSync(rawDir)
        if (!statSync(realDir).isDirectory()) {
          return { ok: false, error: texts().extensions.invalidFolder }
        }
      } catch {
        return { ok: false, error: texts().extensions.invalidFolder }
      }

      const manifest = readManifestFromDir(realDir)
      if (manifest === null) {
        return { ok: false, error: texts().extensions.invalidFolder }
      }

      const alreadyTracked = this.#state.unpackedPaths.includes(realDir)
      if (!alreadyTracked && this.#state.unpackedPaths.length >= MAX_STATE_ENTRIES) {
        return { ok: false, error: texts().extensions.tooManyExtensions }
      }

      const computedId =
        this.#unpackedActualIds.get(realDir) ?? computeExtensionId(manifest.key, realDir)
      const preExisting = this.#catalog.get(computedId)
      if (preExisting !== undefined && preExisting.path !== realDir) {
        return { ok: false, error: texts().extensions.alreadyInstalled }
      }

      const primary = this.#ensurePrimarySession()
      try {
        const loaded = await primary.extensions.loadExtension(realDir)
        if (!this.#isSessionLive(primary)) {
          try {
            if (primary.extensions.getExtension(loaded.id)) {
              primary.extensions.removeExtension(loaded.id)
            }
          } catch {
            // Ignore cleanup failure on disposed session.
          }
          return { ok: false, error: texts().extensions.invalidFolder }
        }
        const collision = this.#catalog.get(loaded.id)
        if (collision !== undefined && collision.path !== realDir) {
          if (primary.extensions.getExtension(loaded.id)) {
            primary.extensions.removeExtension(loaded.id)
          }
          await this.#restoreCollidingExtension(
            primary,
            collision,
            new Set(this.#state.disabledIds),
          )
          return { ok: false, error: texts().extensions.alreadyInstalled }
        }

        const prevActualId = this.#unpackedActualIds.get(realDir)
        this.#unpackedActualIds.set(realDir, loaded.id)
        await this.#startServiceWorker(primary, loaded)

        const nextUnpacked = alreadyTracked
          ? this.#state.unpackedPaths
          : [...this.#state.unpackedPaths, realDir]
        const saved = this.#commitState({
          disabledIds: this.#state.disabledIds.filter((item) => item !== loaded.id),
          unpackedPaths: nextUnpacked,
        })
        if (!saved) {
          if (prevActualId === undefined) this.#unpackedActualIds.delete(realDir)
          else this.#unpackedActualIds.set(realDir, prevActualId)
          if (!alreadyTracked && primary.extensions.getExtension(loaded.id)) {
            primary.extensions.removeExtension(loaded.id)
          }
          return { ok: false, error: texts().extensions.actionFailed }
        }

        await this.#syncLoadAcrossOtherSessions(primary, realDir, loaded.id, 'unpacked')
        this.#rebuildCatalog()
        this.#bumpAndNotify()
        const entry = this.#catalog.get(loaded.id)
        if (entry === undefined) {
          return { ok: false, error: texts().extensions.invalidFolder }
        }
        return { ok: true, extension: this.#toInfo(entry, true) }
      } catch (error: unknown) {
        console.error('Failed to load unpacked extension:', error)
        return { ok: false, error: texts().extensions.invalidFolder }
      }
    })
  }

  /** Enables or disables an extension across all active managed sessions. */
  setEnabled(id: string, enabled: boolean): Promise<void> {
    return this.#enqueue(async () => {
      if (this.#disposed || !isExtensionId(id)) return
      await this.#setEnabledInner(id, enabled)
    })
  }

  /** Uninstalls an extension cleanly without deleting a user's unpacked folder on disk. */
  remove(id: string): Promise<void> {
    return this.#enqueue(() => {
      if (this.#disposed || !isExtensionId(id)) return Promise.resolve()
      const entry = this.#catalog.get(id)
      if (entry === undefined) return Promise.resolve()
      if (this.#activePopup?.popup.extensionId === id) this.closePopup()

      const matchingPaths = new Set<string>()
      if (entry.source === 'unpacked') matchingPaths.add(entry.path)
      for (const [trackedPath, actualId] of this.#unpackedActualIds) {
        if (actualId === id) matchingPaths.add(trackedPath)
      }
      const nextUnpacked = this.#state.unpackedPaths.filter((rawPath) => {
        if (matchingPaths.has(rawPath)) return false
        try {
          const resolved = realpathSync(rawPath)
          if (matchingPaths.has(resolved)) return false
        } catch {
          // Keep unrelated unreadable paths untouched; rebuildCatalog skips missing dirs.
        }
        return true
      })

      const saved = this.#commitState({
        disabledIds: this.#state.disabledIds.filter((item) => item !== id),
        unpackedPaths: nextUnpacked,
      })
      if (!saved) {
        return Promise.reject(new Error('Failed to persist extension removal'))
      }

      this.#syncDepth += 1
      try {
        for (const own of [...this.#sessions.keys()]) {
          if (!this.#sessions.has(own)) continue
          if (own.extensions.getExtension(id)) {
            own.extensions.removeExtension(id)
          }
        }
        for (const matched of matchingPaths) {
          this.#unpackedActualIds.delete(matched)
        }
        removeStoredExtension(this.#storeDir, id)
      } finally {
        this.#syncDepth -= 1
      }

      this.#rebuildCatalog()
      this.#bumpAndNotify()
      return Promise.resolve()
    })
  }

  /** Whether an extension action popup is currently open. */
  hasOpenPopup(): boolean {
    const active = this.#activePopup
    if (active === null || active.popup.isDestroyed()) return false
    const win = active.popup.browserWindow
    return win !== undefined && !win.isDestroyed()
  }

  /** Whether an extension action popup currently holds OS window focus. */
  isPopupFocused(): boolean {
    const active = this.#activePopup
    if (active === null || active.popup.isDestroyed()) return false
    const win = active.popup.browserWindow
    return win !== undefined && !win.isDestroyed() && win.isFocused()
  }

  /** Schedules closing the popup after OS focus handoff settles (fixes click-open race & Cmd+Tab). */
  scheduleBlurClose(): void {
    if (HIDDEN || this.#disposed || !this.hasOpenPopup()) return
    if (this.#blurCloseTimer !== null) clearTimeout(this.#blurCloseTimer)
    this.#blurCloseTimer = setTimeout(() => {
      this.#blurCloseTimer = null
      if (this.#disposed || !this.hasOpenPopup()) return
      const popupWin = this.#activePopup?.popup.browserWindow
      if (popupWin && !popupWin.isDestroyed() && popupWin.webContents.isDevToolsOpened()) {
        return
      }
      if (!this.isPopupFocused()) {
        this.closePopup()
      }
    }, POPUP_BLUR_CLOSE_MS)
  }

  /** Closes the currently open extension popup, if any. */
  closePopup(): void {
    if (this.#blurCloseTimer !== null) {
      clearTimeout(this.#blurCloseTimer)
      this.#blurCloseTimer = null
    }
    const active = this.#activePopup
    if (active === null) return
    this.#activePopup = null
    if (active.fallbackTimer !== null) clearTimeout(active.fallbackTimer)
    if (!active.popup.isDestroyed()) {
      try {
        active.popup.destroy()
      } catch {
        // Ignore already-destroyed popup windows.
      }
    }
  }

  /** Cleans up popups, timers, listeners, and observers when the browser window closes. */
  dispose(): void {
    this.#disposed = true
    this.closePopup()
    for (const [own, managed] of this.#sessions) {
      own.extensions.off('extension-loaded', managed.onLoaded)
      own.extensions.off('extension-unloaded', managed.onUnloaded)
      if (managed.browserAction !== null && managed.observer !== null) {
        managed.browserAction.observers.delete(managed.observer)
      }
    }
    this.#sessions.clear()
    this.#activeSession = null
  }

  #registerHardenedPreloads(own: Session): void {
    const crxPreloadPath = join(__dirname, 'chrome-extension-api.preload.js')
    if (!existsSync(crxPreloadPath)) {
      throw new Error(`Hardened extension preload missing at ${crxPreloadPath}`)
    }
    safeUnregisterPreload(own, CRX_MV2_PRELOAD_ID)
    safeUnregisterPreload(own, CRX_MV3_PRELOAD_ID)
    own.registerPreloadScript({
      id: CRX_MV2_PRELOAD_ID,
      type: 'frame',
      filePath: crxPreloadPath,
      includeGlobs: ['chrome-extension://*'],
    })
    own.registerPreloadScript({
      id: CRX_MV3_PRELOAD_ID,
      type: 'service-worker',
      filePath: crxPreloadPath,
      includeGlobs: ['chrome-extension://*'],
    })

    const aliasPath = join(__dirname, '../preload/extBrowserAlias.js')
    safeUnregisterPreload(own, ALIAS_FRAME_PRELOAD_ID)
    safeUnregisterPreload(own, ALIAS_SW_PRELOAD_ID)
    own.registerPreloadScript({
      id: ALIAS_FRAME_PRELOAD_ID,
      type: 'frame',
      filePath: aliasPath,
      includeGlobs: ['chrome-extension://*'],
    })
    own.registerPreloadScript({
      id: ALIAS_SW_PRELOAD_ID,
      type: 'service-worker',
      filePath: aliasPath,
      includeGlobs: ['chrome-extension://*'],
    })
  }

  #hardenSessionRouter(own: Session, crx: ElectronChromeExtensions): void {
    const internals = extractCrxInternals(crx)
    if (internals === null) {
      throw new Error('Failed to inspect electron-chrome-extensions router for security hardening')
    }
    const { router, store, permissionsApi } = internals
    if (isRoutingDelegateLike(router.delegate)) {
      hardenRoutingDelegate(router.delegate)
    } else {
      throw new Error('Failed to inspect electron-chrome-extensions routing delegate')
    }
    if (hardenedRouters.has(router)) return
    hardenedRouters.add(router)

    const accessFor = (ext: Electron.Extension): GrantedExtensionAccess => {
      const dynamic = permissionsApi?.permissionMap.get(ext.id)
      return extractManifestAccess(ext.manifest, dynamic)
    }

    const origAddListener = router.addListener.bind(router)
    router.addListener = (listener, extensionId, eventName) => {
      if (!isExtensionId(extensionId) || typeof eventName !== 'string') return undefined
      const ext = own.extensions.getExtension(extensionId)
      if (!ext) return undefined
      const access = accessFor(ext)
      if (!isAllowedEventForExtension(eventName, access)) return undefined
      return origAddListener(listener, extensionId, eventName)
    }

    const origOnExtensionMessage = router.onExtensionMessage.bind(router)
    router.onExtensionMessage = async (event, extensionId, handlerName, ...args) => {
      const callerId = isRecord(event) ? extractCallerExtensionId(event) : null
      if (callerId === null || typeof extensionId !== 'string' || extensionId !== callerId) {
        throw new Error('Unauthorized extension IPC caller')
      }
      const ext = own.extensions.getExtension(callerId)
      if (!ext) {
        throw new Error('Unknown extension context')
      }
      const access = accessFor(ext)
      const auth = authorizeRouterCall({
        callerExtensionId: callerId,
        claimedExtensionId: extensionId,
        handlerName,
        args,
        access,
        activatingExtensionId: this.#activatingExtensionId,
        extensionPath: ext.path,
        resolveTabUrl: (tabId) => {
          const tab =
            tabId !== undefined && tabId !== 0
              ? store.getTabById(tabId)
              : store.getActiveTabOfCurrentWindow()
          return tab && !tab.isDestroyed() ? tab.getURL() : null
        },
        canRemoveTabId: (tabId) => {
          const tab = store.getTabById(tabId)
          return tab !== undefined && !tab.isDestroyed() && this.#callbacks.canRemoveTab(tab)
        },
        isAgentCertBlocked: (tabId, url) => {
          const tab =
            tabId !== undefined && tabId !== 0
              ? store.getTabById(tabId)
              : store.getActiveTabOfCurrentWindow()
          return (
            tab !== undefined &&
            !tab.isDestroyed() &&
            this.#callbacks.blockAgentCertificate(tab.id, url)
          )
        },
      })
      if (!auth.ok) {
        throw new Error(auth.reason)
      }

      const upstreamArgs = this.#sanitizeUpstreamRouterArgs(handlerName, args)
      const result = await origOnExtensionMessage(event, callerId, handlerName, ...upstreamArgs)
      return this.#filterRouterResult(handlerName, args, result, access, callerId)
    }

    const origSendEvent = router.sendEvent.bind(router)
    router.sendEvent = (targetExtensionId, eventName, ...args) => {
      if (typeof eventName !== 'string') return
      const listeners = router.listeners.get(eventName)
      if (!listeners || listeners.length === 0) return

      const targets = new Set<string>()
      if (typeof targetExtensionId === 'string') {
        if (isExtensionId(targetExtensionId)) targets.add(targetExtensionId)
      } else {
        for (const listener of listeners) {
          if (typeof listener.extensionId === 'string' && isExtensionId(listener.extensionId)) {
            targets.add(listener.extensionId)
          }
        }
      }

      for (const extId of targets) {
        const ext = own.extensions.getExtension(extId)
        if (!ext) continue
        const access = accessFor(ext)
        const filteredArgs = redactExtensionEventArgs(eventName, args, access, extId)
        if (filteredArgs === null) continue
        origSendEvent(extId, eventName, ...filteredArgs)
      }
    }
  }

  #sanitizeUpstreamRouterArgs(handlerName: unknown, args: unknown[]): unknown[] {
    if (handlerName === 'tabs.query' && isRecord(args[0])) {
      const info = args[0]
      if (info['url'] !== undefined || info['title'] !== undefined) {
        const sanitized: Record<string, unknown> = { ...info }
        delete sanitized['url']
        delete sanitized['title']
        return [sanitized, ...args.slice(1)]
      }
    }
    return args
  }

  #filterRouterResult(
    handlerName: unknown,
    args: unknown[],
    result: unknown,
    access: GrantedExtensionAccess,
    callerId: string,
  ): unknown {
    if (handlerName === 'cookies.getAll' && Array.isArray(result)) {
      return result.filter(
        (item) => isRecord(item) && cookieMatchesHostPatterns(item, access.hostPatterns),
      )
    }
    if (handlerName === 'cookies.get' || handlerName === 'cookies.set') {
      if (result === null || result === undefined) return null
      if (!isRecord(result) || !cookieMatchesHostPatterns(result, access.hostPatterns)) {
        return null
      }
      return result
    }
    if (handlerName === 'tabs.query' && Array.isArray(result)) {
      return filterTabsQueryResults(result, args[0], access, callerId)
    }
    if (
      handlerName === 'tabs.get' ||
      handlerName === 'tabs.getCurrent' ||
      handlerName === 'tabs.update' ||
      handlerName === 'tabs.create'
    ) {
      return redactTabDetails(result, access, callerId)
    }
    if (handlerName === 'tabs.getAllInWindow' && Array.isArray(result)) {
      return result.map((tab) => redactTabDetails(tab, access, callerId))
    }
    if (
      handlerName === 'windows.get' ||
      handlerName === 'windows.getCurrent' ||
      handlerName === 'windows.getLastFocused' ||
      handlerName === 'windows.update'
    ) {
      return redactWindowDetails(result, access, callerId)
    }
    if (handlerName === 'windows.getAll' && Array.isArray(result)) {
      return result.map((win) => redactWindowDetails(win, access, callerId))
    }
    return result
  }

  #isSessionLive(own: Session): boolean {
    return !this.#disposed && this.#sessions.has(own)
  }

  #sanitizeCreateTabUrl(own: Session, rawUrl: string): string {
    if (rawUrl === 'about:blank' || isHttpOrHttpsUrl(rawUrl)) return rawUrl
    if (URL.canParse(rawUrl)) {
      const parsed = new URL(rawUrl)
      if (
        parsed.protocol === 'chrome-extension:' &&
        isExtensionId(parsed.hostname) &&
        isSameExtensionOrigin(parsed.href, parsed.hostname) &&
        own.extensions.getExtension(parsed.hostname) !== null
      ) {
        return parsed.href
      }
    }
    return 'about:blank'
  }

  #enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(task, task)
    this.#queue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  #ensurePrimarySession(): Session {
    const primary = session.fromPartition(this.#primaryPartition)
    this.attachSession(primary, this.#primaryPartition)
    return primary
  }

  #commitState(next: ExtensionsState): boolean {
    const prev = this.#state
    this.#state = next
    try {
      writeJson(this.#statePath, this.#state)
      return true
    } catch (error: unknown) {
      this.#state = prev
      console.error('Failed to persist extensions state:', error)
      return false
    }
  }

  #notify(): void {
    if (!this.#disposed) this.#onChange()
  }

  #bumpAndNotify(): void {
    this.#version += 1
    this.#notify()
  }

  #enabledCatalogEntries(): CatalogEntry[] {
    const disabled = new Set(this.#state.disabledIds)
    return [...this.#catalog.values()].filter((entry) => !disabled.has(entry.id))
  }

  async #restoreCollidingExtension(
    own: Session,
    collision: CatalogEntry,
    disabledIds: ReadonlySet<string>,
  ): Promise<void> {
    if (disabledIds.has(collision.id) || !this.#isSessionLive(own)) return
    if (
      collision.source === 'store' &&
      !this.#isValidStoredExtensionDir(collision.path, collision.id)
    ) {
      removeStoredExtension(this.#storeDir, collision.id)
      return
    }
    const restored = await own.extensions.loadExtension(collision.path).catch(() => null)
    if (restored === null) return
    if (!this.#isSessionLive(own) || restored.id !== collision.id) {
      try {
        own.extensions.removeExtension(restored.id)
      } catch {
        // Ignore cleanup failure on disposed session.
      }
      if (collision.source === 'store' && restored.id !== collision.id) {
        removeStoredExtension(this.#storeDir, collision.id)
      }
      return
    }
    await this.#startServiceWorker(own, restored)
  }

  #isValidStoredExtensionDir(extPath: string, expectedId: string): boolean {
    const manifest = readManifestFromDir(extPath)
    if (manifest === null) return false
    if (manifest.key !== null) {
      try {
        verifyManifestKey(manifest.key, expectedId)
      } catch {
        return false
      }
    }
    return true
  }

  async #setEnabledInner(id: string, enabled: boolean): Promise<void> {
    const entry = this.#catalog.get(id)
    if (entry === undefined) return
    const nextDisabled = enabled
      ? this.#state.disabledIds.filter((item) => item !== id)
      : this.#state.disabledIds.includes(id)
        ? this.#state.disabledIds
        : [...this.#state.disabledIds, id]
    if (!this.#commitState({ ...this.#state, disabledIds: nextDisabled })) {
      throw new Error('Failed to save extension enabled state')
    }

    if (!enabled && this.#activePopup?.popup.extensionId === id) {
      this.closePopup()
    }

    const disabledSet = new Set(this.#state.disabledIds)
    let catalogChanged = false
    this.#syncDepth += 1
    try {
      for (const own of [...this.#sessions.keys()]) {
        if (!this.#isSessionLive(own)) continue
        if (!enabled) {
          if (own.extensions.getExtension(id)) own.extensions.removeExtension(id)
        } else if (!own.extensions.getExtension(id)) {
          if (entry.source === 'store' && !this.#isValidStoredExtensionDir(entry.path, id)) {
            removeStoredExtension(this.#storeDir, id)
            catalogChanged = true
            break
          }
          try {
            const loaded = await own.extensions.loadExtension(entry.path)
            if (!this.#isSessionLive(own)) {
              try {
                own.extensions.removeExtension(loaded.id)
              } catch {
                // Ignore if session already unloaded extension.
              }
              continue
            }
            if (entry.source === 'store' && loaded.id !== id) {
              try {
                own.extensions.removeExtension(loaded.id)
              } catch {
                // Ignore if session already unloaded extension.
              }
              removeStoredExtension(this.#storeDir, id)
              catalogChanged = true
              break
            }
            if (entry.source === 'unpacked' && loaded.id !== id) {
              const collision = this.#catalog.get(loaded.id)
              const hasOtherMappedPath = [...this.#unpackedActualIds.entries()].some(
                ([trackedPath, actualId]) => actualId === loaded.id && trackedPath !== entry.path,
              )
              if (
                (collision !== undefined && collision.path !== entry.path) ||
                hasOtherMappedPath
              ) {
                try {
                  if (own.extensions.getExtension(loaded.id)) {
                    own.extensions.removeExtension(loaded.id)
                  }
                } catch {
                  // Ignore if session already unloaded extension.
                }
                if (collision !== undefined && collision.path !== entry.path) {
                  await this.#restoreCollidingExtension(own, collision, disabledSet)
                }
                continue
              }
              this.#unpackedActualIds.set(entry.path, loaded.id)
              catalogChanged = true
              if (disabledSet.has(loaded.id)) {
                own.extensions.removeExtension(loaded.id)
                continue
              }
            }
            await this.#startServiceWorker(own, loaded)
          } catch (error: unknown) {
            console.error(`Failed to enable extension ${id}:`, error)
          }
        }
      }
    } finally {
      this.#syncDepth -= 1
    }

    if (catalogChanged) this.#rebuildCatalog()
    this.#bumpAndNotify()
  }

  async #loadEnabledIntoSession(own: Session): Promise<void> {
    if (!this.#isSessionLive(own)) return
    this.#rebuildCatalog()
    const disabled = new Set(this.#state.disabledIds)
    let loadedAny = false
    let catalogChanged = false
    this.#syncDepth += 1
    try {
      for (const entry of [...this.#catalog.values()]) {
        if (!this.#isSessionLive(own)) break
        if (disabled.has(entry.id)) continue
        if (entry.source === 'store' && !this.#isValidStoredExtensionDir(entry.path, entry.id)) {
          removeStoredExtension(this.#storeDir, entry.id)
          catalogChanged = true
          continue
        }
        try {
          const existing = own.extensions.getExtension(entry.id)
          const loaded = existing ?? (await own.extensions.loadExtension(entry.path))
          if (!this.#isSessionLive(own)) {
            if (existing === null) {
              try {
                own.extensions.removeExtension(loaded.id)
              } catch {
                // Ignore if session already unloaded extension.
              }
            }
            break
          }
          if (entry.source === 'store' && loaded.id !== entry.id) {
            try {
              own.extensions.removeExtension(loaded.id)
            } catch {
              // Ignore if session already unloaded extension.
            }
            removeStoredExtension(this.#storeDir, entry.id)
            catalogChanged = true
            continue
          }
          if (entry.source === 'unpacked' && loaded.id !== entry.id) {
            const collision = this.#catalog.get(loaded.id)
            const hasOtherMappedPath = [...this.#unpackedActualIds.entries()].some(
              ([trackedPath, actualId]) => actualId === loaded.id && trackedPath !== entry.path,
            )
            if ((collision !== undefined && collision.path !== entry.path) || hasOtherMappedPath) {
              try {
                if (own.extensions.getExtension(loaded.id)) {
                  own.extensions.removeExtension(loaded.id)
                }
              } catch {
                // Ignore if session already unloaded extension.
              }
              if (collision !== undefined && collision.path !== entry.path) {
                await this.#restoreCollidingExtension(own, collision, disabled)
              }
              continue
            }
            this.#unpackedActualIds.set(entry.path, loaded.id)
            catalogChanged = true
            if (disabled.has(loaded.id)) {
              own.extensions.removeExtension(loaded.id)
              continue
            }
          }
          if (!this.#isSessionLive(own)) break
          await this.#startServiceWorker(own, loaded)
          loadedAny = true
        } catch (error: unknown) {
          console.error(`Failed to load extension "${entry.name}" (${entry.id}):`, error)
        }
      }
    } finally {
      this.#syncDepth -= 1
    }
    if (loadedAny || catalogChanged) {
      this.#rebuildCatalog()
      this.#bumpAndNotify()
    }
  }

  async #syncLoadAcrossOtherSessions(
    skipSession: Session,
    extPath: string,
    id: string,
    source: ExtensionSource,
  ): Promise<void> {
    this.#syncDepth += 1
    try {
      for (const own of [...this.#sessions.keys()]) {
        if (own === skipSession || !this.#isSessionLive(own)) continue
        if (source === 'store' && !this.#isValidStoredExtensionDir(extPath, id)) {
          removeStoredExtension(this.#storeDir, id)
          break
        }
        try {
          const existing = own.extensions.getExtension(id)
          const loaded = existing ?? (await own.extensions.loadExtension(extPath))
          if (!this.#isSessionLive(own)) {
            if (existing === null) {
              try {
                own.extensions.removeExtension(loaded.id)
              } catch {
                // Ignore if session already unloaded extension.
              }
            }
            continue
          }
          if (loaded.id !== id) {
            try {
              own.extensions.removeExtension(loaded.id)
            } catch {
              // Ignore if session already unloaded extension.
            }
            if (source === 'store') {
              removeStoredExtension(this.#storeDir, id)
              break
            }
            continue
          }
          await this.#startServiceWorker(own, loaded)
        } catch (error: unknown) {
          console.error(`Failed to sync extension ${id} to session:`, error)
        }
      }
    } finally {
      this.#syncDepth -= 1
    }
  }

  async #startServiceWorker(own: Session, ext: Electron.Extension): Promise<void> {
    if (!this.#isSessionLive(own)) return
    const parsed = parseManifest(ext.manifest)
    if (parsed === null || parsed.manifestVersion !== 3 || !parsed.hasServiceWorker) return
    await own.serviceWorkers.startWorkerForScope(ext.url).catch(() => undefined)
  }

  #cleanStaleStoreDir(id: string): void {
    const dir = resolveInside(this.#storeDir, id)
    if (dir === null || !existsSync(dir)) return
    const valid = this.#findLatestStoreVersionDir(dir, id)
    if (valid === null) {
      removeStoredExtension(this.#storeDir, id)
    }
  }

  #findLatestStoreVersionDir(
    extRoot: string,
    expectedId: string,
  ): { path: string; manifest: ParsedManifest } | null {
    let entries: string[]
    try {
      entries = readdirSync(extRoot)
    } catch {
      return null
    }
    let best: { path: string; manifest: ParsedManifest } | null = null
    for (const name of entries) {
      const direct = join(extRoot, name)
      try {
        const stat = lstatSync(direct)
        if (stat.isSymbolicLink() || !stat.isDirectory()) continue
      } catch {
        continue
      }
      const candidate = resolveInside(extRoot, name)
      if (candidate === null) continue
      const manifest = readManifestFromDir(candidate)
      if (manifest === null) continue
      if (manifest.key !== null) {
        try {
          verifyManifestKey(manifest.key, expectedId)
        } catch {
          continue
        }
      }
      if (best === null || compareVersions(best.manifest.version, manifest.version) < 0) {
        best = { path: candidate, manifest }
      }
    }
    return best
  }

  #rebuildCatalog(): void {
    const next = new Map<string, CatalogEntry>()

    // 1. Discover Chrome Web Store extensions under `<userData>/Extensions/<id>/<version>_0`
    if (existsSync(this.#storeDir)) {
      let idDirs: string[]
      try {
        idDirs = readdirSync(this.#storeDir)
      } catch {
        idDirs = []
      }
      for (const id of idDirs) {
        if (!isExtensionId(id)) continue
        try {
          const stat = lstatSync(join(this.#storeDir, id))
          if (stat.isSymbolicLink() || !stat.isDirectory()) continue
        } catch {
          continue
        }
        const extRoot = resolveInside(this.#storeDir, id)
        if (extRoot === null) continue
        const found = this.#findLatestStoreVersionDir(extRoot, id)
        if (found === null) continue
        next.set(id, this.#buildEntry(id, found.path, found.manifest, 'store'))
      }
    }

    // 2. Discover unpacked extensions listed in `extensions-state.json`
    for (const rawPath of this.#state.unpackedPaths) {
      let realDir: string
      try {
        realDir = realpathSync(rawPath)
        if (!statSync(realDir).isDirectory()) continue
      } catch {
        continue
      }
      const manifest = readManifestFromDir(realDir)
      if (manifest === null) continue
      const id = this.#unpackedActualIds.get(realDir) ?? computeExtensionId(manifest.key, realDir)
      if (next.has(id)) continue
      next.set(id, this.#buildEntry(id, realDir, manifest, 'unpacked'))
    }

    this.#catalog.clear()
    for (const [id, entry] of next) this.#catalog.set(id, entry)
  }

  #buildEntry(
    id: string,
    extPath: string,
    manifest: ParsedManifest,
    source: ExtensionSource,
  ): CatalogEntry {
    return {
      id,
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      source,
      path: extPath,
      optionsUrl: optionsUrlFor(id, manifest.optionsPage),
      iconDataUrl: this.#staticIconOf(extPath, manifest.iconPath),
      permissions: manifest.permissions,
      manifestVersion: manifest.manifestVersion,
      hasServiceWorker: manifest.hasServiceWorker,
    }
  }

  #staticIconOf(extPath: string, iconPath: string | null): string {
    if (iconPath === null) return ''
    const absPath = resolveInside(extPath, iconPath)
    if (absPath === null || !existsSync(absPath)) return ''
    let mtimeMs: number
    try {
      const stat = lstatSync(absPath)
      if (!stat.isFile() || stat.size > MAX_EXTENSION_ICON_BYTES) return ''
      mtimeMs = stat.mtimeMs
    } catch {
      return ''
    }
    const cacheKey = `${extPath}:${absPath}:${mtimeMs}`
    const cached = this.#iconCache.get(cacheKey)
    if (cached !== undefined) return cached

    let dataUrl = ''
    const img = nativeImage.createFromPath(absPath)
    if (!img.isEmpty()) {
      const size = img.getSize()
      const sized =
        size.width > 64 || size.height > 64 ? img.resize({ width: 32, height: 32 }) : img
      const encoded = sized.toDataURL()
      if (isSafePngDataUrl(encoded)) dataUrl = encoded
    }
    if (this.#iconCache.size >= MAX_ICON_CACHE_ENTRIES) this.#iconCache.clear()
    this.#iconCache.set(cacheKey, dataUrl)
    return dataUrl
  }

  #iconForAction(
    managed: ManagedSession,
    loaded: Electron.Extension,
    tabId: number,
    iconModified: number | undefined,
  ): string {
    const catalogIcon = this.#catalog.get(loaded.id)?.iconDataUrl
    const fallback =
      catalogIcon !== undefined
        ? catalogIcon
        : this.#staticIconOf(loaded.path, parseManifest(loaded.manifest)?.iconPath ?? null)
    if (iconModified === undefined || managed.browserAction === null) return fallback

    const cacheKey = `${managed.partition}:${loaded.id}:${tabId}:${iconModified}`
    const cached = this.#dynamicIconCache.get(cacheKey)
    if (cached !== undefined) return cached

    if (!this.#dynamicIconPending.has(cacheKey)) {
      this.#dynamicIconPending.add(cacheKey)
      const bridge = managed.browserAction
      const url = `crx://extension-icon/${loaded.id}/32/2?tabId=${tabId}&t=${iconModified}`
      void Promise.resolve()
        .then(() => bridge.handleCRXRequest(new Request(url)))
        .then(async (response) => {
          if (!response.ok) return
          const bytes = Buffer.from(await response.arrayBuffer())
          if (bytes.byteLength === 0 || bytes.byteLength > MAX_EXTENSION_ICON_BYTES) return
          const dataUrl = `data:image/png;base64,${bytes.toString('base64')}`
          if (this.#dynamicIconCache.size > 128) this.#dynamicIconCache.clear()
          this.#dynamicIconCache.set(cacheKey, dataUrl)
          this.#notify()
        })
        .catch(() => undefined)
        .finally(() => {
          this.#dynamicIconPending.delete(cacheKey)
        })
    }
    return fallback
  }

  #toInfo(entry: CatalogEntry, enabled: boolean): ExtensionInfo {
    return {
      id: entry.id,
      name: entry.name,
      version: entry.version,
      description: entry.description,
      enabled,
      source: entry.source,
      ...(entry.source === 'unpacked' ? { unpackedPath: entry.path } : {}),
      optionsUrl: entry.optionsUrl,
      iconDataUrl: entry.iconDataUrl,
      permissions: entry.permissions,
    }
  }

  #openActionContextMenu(id: string, name: string, anchor: Rectangle): void {
    if (this.#window.isDestroyed()) return
    const words = texts().extensions
    const optionsUrl = this.optionsUrlOf(id)
    const [width = 0, height = 0] = this.#window.getContentSize()
    const x = Math.min(Math.max(0, Math.round(anchor.x)), Math.max(0, width - 1))
    const y = Math.min(Math.max(0, Math.round(anchor.y + anchor.height)), Math.max(0, height - 1))
    const safeName = sanitizePermissionDisplayText(name, MAX_PERMISSION_DIALOG_NAME_LEN)
    const template: MenuItemConstructorOptions[] = [
      { label: safeName, enabled: false },
      { type: 'separator' },
      ...(optionsUrl !== null
        ? [
            {
              label: words.options,
              click: () => {
                this.#callbacks.openOptions(optionsUrl)
              },
            },
          ]
        : []),
      {
        label: words.manage,
        click: () => {
          this.#callbacks.openExtensionsSettings()
        },
      },
      { type: 'separator' },
      {
        label: words.disable(safeName),
        click: () => {
          void this.setEnabled(id, false).catch(() => undefined)
        },
      },
      {
        label: words.remove,
        click: () => {
          void this.remove(id).catch(() => undefined)
        },
      },
    ]
    Menu.buildFromTemplate(template).popup({ window: this.#window, x, y })
  }

  async #requestPermissions(extension: Electron.Extension, rawPerms: unknown): Promise<boolean> {
    if (HIDDEN || QUIET || this.#window.isDestroyed()) return false
    if (!isRecord(rawPerms)) return false
    const access = extractManifestAccess(extension.manifest)
    if (!areRequestedOriginsDeclared(rawPerms['origins'], access.declaredOrigins)) {
      return false
    }

    const rawPermissions = rawPerms['permissions']
    const rawOrigins = rawPerms['origins']
    if (rawPermissions !== undefined && !Array.isArray(rawPermissions)) return false
    if (rawOrigins !== undefined && !Array.isArray(rawOrigins)) return false
    const rawItems: unknown[] = []
    if (Array.isArray(rawPermissions)) {
      for (const item of rawPermissions) rawItems.push(item)
    }
    if (Array.isArray(rawOrigins)) {
      for (const item of rawOrigins) rawItems.push(item)
    }
    const requested: string[] = []
    for (const item of rawItems) {
      if (typeof item !== 'string') return false
      const sanitized = sanitizePermissionDisplayText(item, MAX_PERMISSION_DIALOG_ITEM_LEN)
      if (sanitized !== '') requested.push(sanitized)
    }
    const displayed = requested.slice(0, MAX_PERMISSION_DIALOG_ITEMS)
    const overflow = requested.length - displayed.length
    const listText = overflow > 0 ? `${displayed.join(', ')} (+${overflow})` : displayed.join(', ')

    const safeExtName = sanitizePermissionDisplayText(
      extension.name,
      MAX_PERMISSION_DIALOG_NAME_LEN,
    )
    const words = texts().extensions
    const detail = listText !== '' ? words.permissionDetail(listText) : words.permissionGeneric
    const { response } = await dialog.showMessageBox(this.#window, {
      type: 'question',
      buttons: [words.permissionDeny, words.permissionAllow],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: words.permissionTitle,
      message: words.permissionPrompt(safeExtName),
      detail,
    })
    return response === 1
  }

  #handlePopupCreated(own: Session, rawPopup: unknown): void {
    if (!isPopupLike(rawPopup)) return
    if (
      !isExtensionId(rawPopup.extensionId) ||
      this.#activatingExtensionId !== rawPopup.extensionId
    ) {
      rawPopup.destroy()
      return
    }
    if (this.#activePopup !== null && this.#activePopup.popup !== rawPopup) {
      this.closePopup()
    }
    const popupWin = rawPopup.browserWindow
    if (popupWin === undefined || popupWin.isDestroyed()) {
      rawPopup.destroy()
      return
    }

    const initialUrl = popupWin.webContents.getURL()
    if (initialUrl !== '' && !isSameExtensionOrigin(initialUrl, rawPopup.extensionId)) {
      rawPopup.destroy()
      return
    }

    popupWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    popupWin.webContents.on('will-navigate', (event, url) => {
      if (!isSameExtensionOrigin(url, rawPopup.extensionId)) event.preventDefault()
    })
    popupWin.webContents.on('will-redirect', (event) => {
      event.preventDefault()
    })
    popupWin.webContents.on('did-start-navigation', (_event, url, _inPage, isMainFrame) => {
      if (isMainFrame && !isSameExtensionOrigin(url, rawPopup.extensionId)) {
        this.closePopup()
      }
    })

    if (HIDDEN) {
      // Keep hidden test runs completely invisible without blocking popup layout or sizing.
      Object.defineProperty(rawPopup, 'show', {
        value: () => undefined,
        configurable: true,
      })
    }

    const record: ActivePopup = { popup: rawPopup, session: own, fallbackTimer: null }
    this.#activePopup = record

    let lastPreferred: { width: number; height: number } | null = null
    popupWin.webContents.on('preferred-size-changed', (_event, size) => {
      const parsed = parseMeasuredSize(size)
      if (parsed !== null) lastPreferred = parsed
    })

    popupWin.webContents.on('before-input-event', (event, input) => {
      if (isEscapeInputEvent(input)) {
        event.preventDefault()
        this.closePopup()
      }
    })
    popupWin.webContents.on('input-event', (_event, inputEvent) => {
      if (isEscapeInputEvent(inputEvent)) this.closePopup()
    })

    popupWin.on('blur', () => {
      this.scheduleBlurClose()
    })

    const clamp = (): void => {
      clampPopupBounds(popupWin, this.#window)
    }
    const resizeAndPosition = (size: { width: number; height: number }): void => {
      rawPopup.setSize(size)
      rawPopup.updatePosition?.()
      clamp()
    }
    rawPopup.on('resized', clamp)
    rawPopup.on('moved', clamp)

    popupWin.once('closed', () => {
      if (record.fallbackTimer !== null) {
        clearTimeout(record.fallbackTimer)
        record.fallbackTimer = null
      }
      if (this.#activePopup === record) this.#activePopup = null
    })

    void rawPopup.whenReady().then(() => {
      if (this.#activePopup !== record || rawPopup.isDestroyed() || popupWin.isDestroyed()) return
      const readyUrl = popupWin.webContents.getURL()
      if (!isSameExtensionOrigin(readyUrl, rawPopup.extensionId)) {
        this.closePopup()
        return
      }
      // Guard upstream race where loadURL resolves after preferred-size-changed and resets to 25x25.
      const nowBounds = popupWin.getBounds()
      if (
        lastPreferred !== null &&
        (nowBounds.width <= POPUP_MIN_WIDTH || nowBounds.height <= POPUP_MIN_HEIGHT) &&
        (lastPreferred.width > POPUP_MIN_WIDTH || lastPreferred.height > POPUP_MIN_HEIGHT)
      ) {
        resizeAndPosition(lastPreferred)
      }
      record.fallbackTimer = setTimeout(() => {
        record.fallbackTimer = null
        if (this.#activePopup !== record || rawPopup.isDestroyed() || popupWin.isDestroyed()) {
          return
        }
        const bounds = popupWin.getBounds()
        if (bounds.width <= POPUP_MIN_WIDTH || bounds.height <= POPUP_MIN_HEIGHT) {
          const measureScript =
            '(() => {' +
            'const b = document.body;' +
            'const d = document.documentElement;' +
            'const r = b ? b.getBoundingClientRect() : { width: 0, height: 0 };' +
            'return {' +
            '  width: Math.ceil(Math.max(r.width, b ? b.scrollWidth : 0, d ? d.scrollWidth : 0)),' +
            '  height: Math.ceil(Math.max(r.height, b ? b.scrollHeight : 0, d ? d.scrollHeight : 0))' +
            '};' +
            '})()'
          void popupWin.webContents
            .executeJavaScript(measureScript)
            .then((measured: unknown) => {
              if (
                this.#activePopup !== record ||
                rawPopup.isDestroyed() ||
                popupWin.isDestroyed()
              ) {
                return
              }
              const size = parseMeasuredSize(measured) ?? lastPreferred
              if (size !== null) resizeAndPosition(size)
              else clamp()
              if (!HIDDEN && !popupWin.isVisible()) popupWin.show()
            })
            .catch(() => undefined)
        } else {
          rawPopup.updatePosition?.()
          clamp()
          if (!HIDDEN && !popupWin.isVisible()) popupWin.show()
        }
      }, POPUP_FALLBACK_MS)
    })
  }
}
