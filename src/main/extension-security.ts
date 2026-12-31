import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { isExtensionId } from '../shared/extensions.ts'

export const MAX_EXTENSION_JSON_BYTES = 1024 * 1024
export const MAX_EXTENSION_ICON_BYTES = 2 * 1024 * 1024

const MAX_TABS_QUERY_PATTERN_LENGTH = 512
const MAX_TABS_QUERY_WILDCARDS = 8
const MAX_TABS_QUERY_URL_PATTERNS = 64
const MAX_CONTEXT_MENU_WILDCARDS = 2
const MAX_SET_ICON_ENTRIES = 16
const SAFE_IMAGE_DATA_URL_PATTERN =
  /^data:image\/(?:png|jpeg|jpg|gif|webp|bmp|x-icon);base64,[A-Za-z0-9+/=\s]+$/i
const URL_SCHEME_PREFIX_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:/

function isDisallowedDisplayCharCode(code: number): boolean {
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x061c ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  )
}

export interface RouterEventIdentity {
  type?: unknown
  senderFrame?: { origin?: unknown; url?: unknown } | null
  serviceWorker?: { scope?: unknown } | null
}

export interface GrantedExtensionAccess {
  permissions: ReadonlySet<string>
  hostPatterns: readonly string[]
  declaredOrigins: ReadonlySet<string>
}

export interface RouterAuthContext {
  callerExtensionId: string | null
  claimedExtensionId: unknown
  handlerName: unknown
  args: unknown[]
  access: GrantedExtensionAccess
  activatingExtensionId: string | null
  extensionPath?: string
  resolveTabUrl?: (tabId: number | undefined) => string | null
  canRemoveTabId?: (tabId: number) => boolean
  isAgentCertBlocked?: (tabId: number | undefined, url: string) => boolean
}

export type RouterAuthResult = { ok: true } | { ok: false; reason: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const items: string[] = []
  for (const entry of value) {
    if (typeof entry === 'string' && entry.trim() !== '') items.push(entry.trim())
  }
  return items
}

function isMatchPatternString(value: string): boolean {
  return value === '<all_urls>' || value.includes('://')
}

/**
 * Resolves `relativePath` inside `rootDir` with `realpathSync`-based symlink containment.
 * Rejects path traversal (`..`), backslashes, NUL bytes, Windows drive prefixes, dangling
 * symlinks, and any symlink pointing outside `rootDir`.
 */
export function resolveInside(rootDir: string, relativePath: string): string | null {
  if (relativePath === '' || relativePath.includes('\0') || relativePath.includes('\\')) return null
  const trimmed = relativePath.replace(/^\/+/, '')
  if (trimmed === '' || /^[A-Za-z]:/.test(trimmed)) return null

  const parts = trimmed.split('/')
  if (parts.some((part) => part === '..')) return null

  let realRoot: string
  try {
    realRoot = realpathSync(rootDir)
  } catch {
    return null
  }

  const candidate = resolve(realRoot, trimmed)
  if (candidate !== realRoot && !candidate.startsWith(`${realRoot}${sep}`)) return null

  let cursor = realRoot
  for (const part of parts) {
    if (part === '' || part === '.') continue
    cursor = join(cursor, part)
    let stat: ReturnType<typeof lstatSync>
    try {
      stat = lstatSync(cursor)
    } catch {
      // Non-existent tail: every existing ancestor has already been verified inside realRoot.
      return candidate
    }
    if (stat.isSymbolicLink()) {
      let resolved: string
      try {
        resolved = realpathSync(cursor)
      } catch {
        return null
      }
      if (resolved !== realRoot && !resolved.startsWith(`${realRoot}${sep}`)) return null
    }
  }

  try {
    const finalReal = realpathSync(candidate)
    if (finalReal !== realRoot && !finalReal.startsWith(`${realRoot}${sep}`)) return null
    return finalReal
  } catch {
    return null
  }
}

/** Reads and parses a regular JSON file only when its size is within `maxBytes`. */
export function readBoundedJson(filePath: string, maxBytes = MAX_EXTENSION_JSON_BYTES): unknown {
  try {
    const stat = lstatSync(filePath)
    if (!stat.isFile() || stat.size > maxBytes) return null
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

/** Whether `url` is strictly `http:` or `https:`. */
export function isHttpOrHttpsUrl(url: string): boolean {
  if (!URL.canParse(url)) return false
  const { protocol } = new URL(url)
  return protocol === 'http:' || protocol === 'https:'
}

/** Whether `url` has the exact origin `chrome-extension://<extensionId>`. */
export function isSameExtensionOrigin(url: string, extensionId: string): boolean {
  if (!isExtensionId(extensionId) || !URL.canParse(url)) return false
  const parsed = new URL(url)
  if (
    parsed.protocol !== 'chrome-extension:' ||
    parsed.hostname.toLowerCase() !== extensionId ||
    parsed.port !== '' ||
    parsed.username !== '' ||
    parsed.password !== ''
  ) {
    return false
  }
  const prefix = `chrome-extension://${extensionId}`
  const lowerHref = parsed.href.toLowerCase()
  return lowerHref === prefix || lowerHref.startsWith(`${prefix}/`)
}

/**
 * Validates that an absolute tab URL requested by an extension is strictly `http:`, `https:`,
 * `about:blank`, or an exact `chrome-extension://<callerExtensionId>/...` URL.
 * Rejects `file:`, `data:`, `view-source:`, `devtools:`, `javascript:`, `chrome:`, and
 * cross-extension `chrome-extension://` URLs.
 */
export function isSafeExtensionTabUrl(url: string, callerExtensionId?: string): boolean {
  if (url === 'about:blank') return true
  if (!URL.canParse(url)) return false
  const parsed = new URL(url)
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return true
  if (parsed.protocol === 'chrome-extension:') {
    return callerExtensionId !== undefined && isSameExtensionOrigin(parsed.href, callerExtensionId)
  }
  return false
}

/**
 * Resolves a tab URL from `tabs.create` / `tabs.update` / `windows.create` (allowing relative
 * paths within the calling extension) and validates it against `isSafeExtensionTabUrl`.
 */
export function resolveSafeExtensionTabUrl(
  rawUrl: string,
  callerExtensionId: string,
): string | null {
  if (!isExtensionId(callerExtensionId)) return null
  if (rawUrl === 'about:blank') return 'about:blank'
  if (rawUrl.trim() === '') return null
  try {
    const resolved = new URL(rawUrl, `chrome-extension://${callerExtensionId}/`).href
    return isSafeExtensionTabUrl(resolved, callerExtensionId) ? resolved : null
  } catch {
    return null
  }
}

/**
 * Resolves an extension popup path (`default_popup` or `setPopup`) and ensures it stays strictly
 * within `chrome-extension://<callerExtensionId>`.
 */
export function resolveExtensionPopupUrl(
  popupPath: string,
  callerExtensionId: string,
): string | null {
  if (!isExtensionId(callerExtensionId)) return null
  if (popupPath.trim() === '') return null
  try {
    const resolved = new URL(popupPath, `chrome-extension://${callerExtensionId}/`).href
    return isSameExtensionOrigin(resolved, callerExtensionId) ? resolved : null
  } catch {
    return null
  }
}

/**
 * Derives the authenticated caller extension ID exclusively from the Electron IPC sender frame
 * origin (`chrome-extension://<id>`) or service worker scope (`chrome-extension://<id>/`).
 */
export function extractCallerExtensionId(event: RouterEventIdentity): string | null {
  const raw =
    event.type === 'service-worker'
      ? event.serviceWorker?.scope
      : event.type === 'frame'
        ? event.senderFrame?.origin
        : undefined
  if (typeof raw !== 'string' || !URL.canParse(raw)) return null
  const parsed = new URL(raw)
  if (parsed.protocol !== 'chrome-extension:') return null
  const id = parsed.hostname.toLowerCase()
  if (!isExtensionId(id)) return null
  return isSameExtensionOrigin(parsed.href, id) ? id : null
}

/** Linear-time wildcard matcher (`*` matches any sequence) without regex backtracking. */
export function matchWildcard(pattern: string, text: string): boolean {
  let pi = 0
  let ti = 0
  let starIdx = -1
  let matchIdx = 0
  while (ti < text.length) {
    if (pi < pattern.length && pattern[pi] === text[ti]) {
      pi += 1
      ti += 1
    } else if (pi < pattern.length && pattern[pi] === '*') {
      starIdx = pi
      matchIdx = ti
      pi += 1
    } else if (starIdx !== -1) {
      pi = starIdx + 1
      matchIdx += 1
      ti = matchIdx
    } else {
      return false
    }
  }
  while (pi < pattern.length && pattern[pi] === '*') pi += 1
  return pi === pattern.length
}

/** Matches a Chrome extension host match pattern against an `http:` or `https:` URL. */
export function matchesHostPattern(pattern: string, targetUrl: string): boolean {
  if (!URL.canParse(targetUrl)) return false
  const parsed = new URL(targetUrl)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  if (pattern === '<all_urls>') return true

  const schemeSep = pattern.indexOf('://')
  if (schemeSep === -1) return false
  const scheme = pattern.slice(0, schemeSep)
  const rest = pattern.slice(schemeSep + 3)
  const pathStart = rest.indexOf('/')
  if (pathStart === -1) return false

  if (scheme === '*') {
    // Matches both http: and https: (already validated above).
  } else if (scheme === 'http') {
    if (parsed.protocol !== 'http:') return false
  } else if (scheme === 'https') {
    if (parsed.protocol !== 'https:') return false
  } else {
    return false
  }

  const hostPattern = rest.slice(0, pathStart).toLowerCase().replace(/\.$/, '')
  const targetHost = parsed.hostname.toLowerCase().replace(/\.$/, '')
  if (hostPattern === '' || targetHost === '') return false

  if (hostPattern === '*') {
    // Matches any host.
  } else if (hostPattern.startsWith('*.')) {
    const suffix = hostPattern.slice(2)
    if (suffix === '' || suffix.includes('*')) return false
    if (targetHost !== suffix && !targetHost.endsWith(`.${suffix}`)) return false
  } else {
    if (hostPattern.includes('*')) return false
    if (targetHost !== hostPattern) return false
  }

  const pathPattern = rest.slice(pathStart)
  return matchWildcard(pathPattern, `${parsed.pathname}${parsed.search}`)
}

/** Whether any pattern in `hostPatterns` grants access to `targetUrl`. */
export function hasHostPermission(hostPatterns: readonly string[], targetUrl: string): boolean {
  return hostPatterns.some((pattern) => matchesHostPattern(pattern, targetUrl))
}

/** Whether `hostPatterns` grant cookie access for a cookie's domain, path, and secure flag. */
export function cookieMatchesHostPatterns(
  cookie: { domain?: unknown; path?: unknown; secure?: unknown },
  hostPatterns: readonly string[],
): boolean {
  if (typeof cookie.domain !== 'string') return false
  const host = cookie.domain.trim().replace(/^\.+/, '').toLowerCase()
  if (
    host === '' ||
    host.includes('/') ||
    host.includes('@') ||
    host.includes(':') ||
    host.includes('?') ||
    host.includes('#') ||
    host.includes('\\') ||
    /\s/.test(host)
  ) {
    return false
  }
  const rawPath = typeof cookie.path === 'string' && cookie.path.startsWith('/') ? cookie.path : '/'
  const isSecure = cookie.secure === true
  const httpsUrl = `https://${host}${rawPath}`
  if (hasHostPermission(hostPatterns, httpsUrl)) return true
  if (!isSecure) {
    const httpUrl = `http://${host}${rawPath}`
    if (hasHostPermission(hostPatterns, httpUrl)) return true
  }
  return false
}

/** Extracts permissions, host patterns, and declared optional origins from an extension manifest. */
export function extractManifestAccess(
  manifest: unknown,
  dynamicGranted?: { permissions?: unknown; origins?: unknown },
): GrantedExtensionAccess {
  const permissions = new Set<string>()
  const hostPatterns = new Set<string>()
  const declaredOrigins = new Set<string>()

  if (isRecord(manifest)) {
    for (const entry of readStringArray(manifest['permissions'])) {
      if (isMatchPatternString(entry)) {
        hostPatterns.add(entry)
        declaredOrigins.add(entry)
      } else {
        permissions.add(entry)
      }
    }
    for (const entry of readStringArray(manifest['host_permissions'])) {
      hostPatterns.add(entry)
      declaredOrigins.add(entry)
    }
    for (const entry of readStringArray(manifest['optional_host_permissions'])) {
      declaredOrigins.add(entry)
    }
    for (const entry of readStringArray(manifest['optional_permissions'])) {
      if (isMatchPatternString(entry)) declaredOrigins.add(entry)
    }
  }

  if (dynamicGranted !== undefined) {
    for (const entry of readStringArray(dynamicGranted.permissions)) {
      if (isMatchPatternString(entry)) hostPatterns.add(entry)
      else permissions.add(entry)
    }
    for (const entry of readStringArray(dynamicGranted.origins)) {
      hostPatterns.add(entry)
    }
  }

  return {
    permissions,
    hostPatterns: [...hostPatterns],
    declaredOrigins,
  }
}

/** Whether an extension may read sensitive tab metadata (`url`, `title`, `favIconUrl`). */
export function canInspectTab(
  access: GrantedExtensionAccess,
  tabUrl: string | undefined,
  callerExtensionId: string,
): boolean {
  if (access.permissions.has('tabs')) return true
  if (tabUrl === undefined || tabUrl === '') return false
  if (isSameExtensionOrigin(tabUrl, callerExtensionId)) return true
  return hasHostPermission(access.hostPatterns, tabUrl)
}

/** Returns a shallow clone of a tab object with sensitive fields omitted when unauthorized. */
export function redactTabDetails(
  rawTab: unknown,
  access: GrantedExtensionAccess,
  callerExtensionId: string,
): unknown {
  if (!isRecord(rawTab)) return rawTab
  const tabUrl = typeof rawTab['url'] === 'string' ? rawTab['url'] : undefined
  if (canInspectTab(access, tabUrl, callerExtensionId)) return rawTab
  const clone: Record<string, unknown> = { ...rawTab }
  delete clone['url']
  delete clone['title']
  delete clone['favIconUrl']
  return clone
}

/** Returns a shallow clone of a window object whose embedded `tabs` array is redacted. */
export function redactWindowDetails(
  rawWin: unknown,
  access: GrantedExtensionAccess,
  callerExtensionId: string,
): unknown {
  if (!isRecord(rawWin) || !Array.isArray(rawWin['tabs'])) return rawWin
  return {
    ...rawWin,
    tabs: rawWin['tabs'].map((tab) => redactTabDetails(tab, access, callerExtensionId)),
  }
}

/**
 * Filters `tabs.query` results in linear time for `url`/`title` patterns (bypassing upstream's
 * backtracking RegExp) and redacts tab metadata when the caller lacks inspection access.
 */
export function filterTabsQueryResults(
  rawTabs: readonly unknown[],
  queryInfo: unknown,
  access: GrantedExtensionAccess,
  callerExtensionId: string,
): unknown[] {
  const info = isRecord(queryInfo) ? queryInfo : null
  const titleFilter = info !== null && typeof info['title'] === 'string' ? info['title'] : null
  const rawUrlFilter = info?.['url']
  const urlFilters: string[] | null =
    typeof rawUrlFilter === 'string'
      ? [rawUrlFilter]
      : Array.isArray(rawUrlFilter) && rawUrlFilter.every((item) => typeof item === 'string')
        ? rawUrlFilter
        : null
  const probedSensitive = titleFilter !== null || urlFilters !== null

  const matched: unknown[] = []
  for (const tab of rawTabs) {
    if (probedSensitive) {
      if (!isRecord(tab)) continue
      const tabUrl = typeof tab['url'] === 'string' ? tab['url'] : undefined
      if (!canInspectTab(access, tabUrl, callerExtensionId)) continue
      if (titleFilter !== null) {
        if (typeof tab['title'] !== 'string' || !matchWildcard(titleFilter, tab['title'])) {
          continue
        }
      }
      if (urlFilters !== null) {
        if (
          tabUrl === undefined ||
          !urlFilters.some((pattern) => pattern === '<all_urls>' || matchWildcard(pattern, tabUrl))
        ) {
          continue
        }
      }
    }
    matched.push(redactTabDetails(tab, access, callerExtensionId))
  }
  return matched
}

/**
 * Filters and redacts outgoing extension event arguments for `callerExtensionId`.
 * Returns `null` when the event must be dropped for this extension.
 */
export function redactExtensionEventArgs(
  eventName: string,
  args: readonly unknown[],
  access: GrantedExtensionAccess,
  callerExtensionId: string,
): unknown[] | null {
  if (!isAllowedEventForExtension(eventName, access)) return null

  if (eventName === 'cookies.onChanged') {
    const changeInfo = args[0]
    if (
      !isRecord(changeInfo) ||
      !isRecord(changeInfo['cookie']) ||
      !cookieMatchesHostPatterns(changeInfo['cookie'], access.hostPatterns)
    ) {
      return null
    }
    return [...args]
  }

  if (
    eventName === 'tabs.onCreated' ||
    eventName === 'browserAction.onClicked' ||
    eventName === 'action.onClicked'
  ) {
    return [redactTabDetails(args[0], access, callerExtensionId), ...args.slice(1)]
  }

  if (eventName === 'contextMenus.onClicked') {
    const rawInfo = args[0]
    const rawTab = args[1]
    const tabUrl =
      isRecord(rawTab) && typeof rawTab['url'] === 'string'
        ? rawTab['url']
        : isRecord(rawInfo) && typeof rawInfo['pageUrl'] === 'string'
          ? rawInfo['pageUrl']
          : undefined
    let safeInfo = rawInfo
    if (isRecord(rawInfo)) {
      const clone: Record<string, unknown> = { ...rawInfo }
      const canInspectPage = canInspectTab(access, tabUrl, callerExtensionId)
      if (!canInspectPage) {
        delete clone['pageUrl']
      }
      const frameUrl = typeof rawInfo['frameUrl'] === 'string' ? rawInfo['frameUrl'] : undefined
      const canInspectFrame =
        frameUrl !== undefined ? canInspectTab(access, frameUrl, callerExtensionId) : canInspectPage
      if (!canInspectFrame) {
        delete clone['frameUrl']
      }
      const canInspectSource = frameUrl !== undefined ? canInspectFrame : canInspectPage
      if (
        !canInspectSource ||
        (typeof rawInfo['linkUrl'] === 'string' &&
          !canInspectTab(access, rawInfo['linkUrl'], callerExtensionId))
      ) {
        delete clone['linkUrl']
      }
      if (
        !canInspectSource ||
        (typeof rawInfo['srcUrl'] === 'string' &&
          !canInspectTab(access, rawInfo['srcUrl'], callerExtensionId))
      ) {
        delete clone['srcUrl']
      }
      safeInfo = clone
    }
    return [safeInfo, redactTabDetails(rawTab, access, callerExtensionId), ...args.slice(2)]
  }

  if (eventName === 'tabs.onUpdated') {
    const tabIdArg = args[0]
    const changeInfo = args[1]
    const tabDetails = args[2]
    const rawUrl =
      isRecord(tabDetails) && typeof tabDetails['url'] === 'string' ? tabDetails['url'] : undefined
    if (!canInspectTab(access, rawUrl, callerExtensionId)) {
      if (!isRecord(changeInfo)) return null
      const redactedChange: Record<string, unknown> = { ...changeInfo }
      delete redactedChange['url']
      delete redactedChange['title']
      delete redactedChange['favIconUrl']
      if (Object.keys(redactedChange).length === 0) return null
      return [
        tabIdArg,
        redactedChange,
        redactTabDetails(tabDetails, access, callerExtensionId),
        ...args.slice(3),
      ]
    }
    return [...args]
  }

  if (eventName === 'windows.onCreated' || eventName === 'windows.onBoundsChanged') {
    return [redactWindowDetails(args[0], access, callerExtensionId), ...args.slice(1)]
  }

  return [...args]
}

/** Sanitizes and truncates untrusted extension strings shown inside native dialogs. */
export function sanitizePermissionDisplayText(value: string, maxLength: number): string {
  let stripped = ''
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    stripped += isDisallowedDisplayCharCode(code) ? ' ' : (value[i] ?? '')
  }
  const cleaned = stripped.replace(/\s+/g, ' ').trim()
  if (cleaned.length <= maxLength) return cleaned
  return `${cleaned.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`
}

/** Verifies every requested origin in `permissions.request` was declared in the manifest. */
export function areRequestedOriginsDeclared(
  origins: unknown,
  declaredOrigins: ReadonlySet<string>,
): boolean {
  if (origins === undefined) return true
  if (!Array.isArray(origins)) return false
  for (const item of origins) {
    if (typeof item !== 'string' || item.trim() === '') return false
    if (!declaredOrigins.has(item)) return false
  }
  return true
}

/** Whether an extension may subscribe to or receive an event channel. */
export function isAllowedEventForExtension(
  eventName: string,
  access: GrantedExtensionAccess,
): boolean {
  if (eventName.startsWith('cookies.')) return access.permissions.has('cookies')
  if (eventName.startsWith('webNavigation.')) return access.permissions.has('webNavigation')
  if (eventName.startsWith('notifications.')) return access.permissions.has('notifications')
  if (eventName.startsWith('contextMenus.')) return access.permissions.has('contextMenus')
  return true
}

function isSafeTabsQueryPattern(pattern: unknown): boolean {
  if (typeof pattern !== 'string' || pattern.length > MAX_TABS_QUERY_PATTERN_LENGTH) return false
  let wildcards = 0
  for (let i = 0; i < pattern.length; i += 1) {
    if (pattern[i] === '*') {
      wildcards += 1
      if (wildcards > MAX_TABS_QUERY_WILDCARDS) return false
    }
  }
  return true
}

/** Ensures patterns passed to upstream's RegExp-based matcher stay strictly linear-time. */
function isSafeContextMenuPattern(pattern: unknown): boolean {
  if (typeof pattern !== 'string' || pattern.length > MAX_TABS_QUERY_PATTERN_LENGTH) return false
  if (pattern.includes('**')) return false
  let wildcards = 0
  for (let i = 0; i < pattern.length; i += 1) {
    if (pattern[i] === '*') {
      wildcards += 1
      if (wildcards > MAX_CONTEXT_MENU_WILDCARDS) return false
    }
  }
  return true
}

function isBoundedImageDataUrl(value: string): boolean {
  return value.length <= MAX_EXTENSION_ICON_BYTES && SAFE_IMAGE_DATA_URL_PATTERN.test(value)
}

function isValidExtensionLocalIconPath(
  extensionPath: string | undefined,
  relPath: string,
): boolean {
  if (typeof extensionPath !== 'string' || extensionPath === '') return false
  if (
    relPath === '' ||
    relPath !== relPath.trim() ||
    URL_SCHEME_PREFIX_PATTERN.test(relPath) ||
    URL.canParse(relPath)
  ) {
    return false
  }
  const resolved = resolveInside(extensionPath, relPath)
  if (resolved === null) return false
  try {
    const stat = lstatSync(resolved)
    return stat.isFile() && stat.size <= MAX_EXTENSION_ICON_BYTES
  } catch {
    return false
  }
}

function isValidSetIconDetails(
  details: Record<string, unknown>,
  extensionPath: string | undefined,
): boolean {
  const pathVal = details['path']
  if (pathVal !== undefined) {
    if (typeof pathVal === 'string') {
      if (!isValidExtensionLocalIconPath(extensionPath, pathVal)) return false
    } else if (isRecord(pathVal)) {
      const entries = Object.entries(pathVal)
      if (entries.length === 0 || entries.length > MAX_SET_ICON_ENTRIES) return false
      for (const [, entry] of entries) {
        if (typeof entry !== 'string' || !isValidExtensionLocalIconPath(extensionPath, entry)) {
          return false
        }
      }
    } else {
      return false
    }
  }

  const imageData = details['imageData']
  if (imageData !== undefined) {
    if (typeof imageData === 'string') {
      if (!isBoundedImageDataUrl(imageData)) return false
    } else if (isRecord(imageData)) {
      const entries = Object.entries(imageData)
      if (entries.length === 0 || entries.length > MAX_SET_ICON_ENTRIES) return false
      for (const [, entry] of entries) {
        if (typeof entry !== 'string' || !isBoundedImageDataUrl(entry)) return false
      }
    } else {
      return false
    }
  }

  return true
}

function isValidNotificationIconUrl(iconUrl: unknown, extensionPath: string | undefined): boolean {
  if (typeof iconUrl !== 'string') return false
  const normalized = iconUrl.trim()
  if (normalized === '') return false
  if (normalized.toLowerCase().startsWith('data:')) {
    return isBoundedImageDataUrl(normalized)
  }
  return isValidExtensionLocalIconPath(extensionPath, iconUrl)
}

/**
 * Server-side authorization gate for every `crx-msg` extension API invocation.
 * Enforces sender identity binding, native messaging block, manifest/host permissions,
 * safe tab/popup/icon paths, agent certificate policy, and protected tab checks.
 */
export function authorizeRouterCall(ctx: RouterAuthContext): RouterAuthResult {
  const { callerExtensionId, claimedExtensionId, handlerName, args, access } = ctx
  if (callerExtensionId === null || !isExtensionId(callerExtensionId)) {
    return { ok: false, reason: 'Caller is not an authenticated extension context' }
  }
  if (typeof claimedExtensionId !== 'string' || claimedExtensionId !== callerExtensionId) {
    return { ok: false, reason: 'Extension ID does not match caller origin' }
  }
  if (typeof handlerName !== 'string' || handlerName === '') {
    return { ok: false, reason: 'Invalid extension API handler' }
  }

  if (
    handlerName === 'runtime.sendNativeMessage' ||
    handlerName === 'runtime.connectNative' ||
    handlerName === 'runtime.disconnectNative'
  ) {
    return { ok: false, reason: 'Native messaging is disabled' }
  }

  if (
    handlerName === 'browserAction.getState' ||
    handlerName === 'browserAction.activate' ||
    handlerName === 'browserAction.addObserver' ||
    handlerName === 'browserAction.removeObserver' ||
    handlerName === 'action.getState' ||
    handlerName === 'action.activate' ||
    handlerName === 'action.addObserver' ||
    handlerName === 'action.removeObserver'
  ) {
    return { ok: false, reason: 'Internal browserAction RPC is disabled' }
  }

  if (handlerName.startsWith('browserAction.') || handlerName.startsWith('action.')) {
    if (
      handlerName === 'browserAction.getUserSettings' ||
      handlerName === 'action.getUserSettings'
    ) {
      return { ok: true }
    }
    if (handlerName === 'browserAction.openPopup' || handlerName === 'action.openPopup') {
      if (ctx.activatingExtensionId !== callerExtensionId) {
        return { ok: false, reason: 'openPopup requires a user toolbar click' }
      }
      return { ok: true }
    }
    const details = args[0]
    if (!isRecord(details)) {
      return { ok: false, reason: 'Invalid browserAction details' }
    }
    const tabId = details['tabId']
    if (
      tabId !== undefined &&
      (typeof tabId !== 'number' || !Number.isInteger(tabId) || tabId < 0)
    ) {
      return { ok: false, reason: 'Invalid tabId in browserAction call' }
    }
    if (handlerName === 'browserAction.setPopup' || handlerName === 'action.setPopup') {
      if (details['popup'] !== undefined && details['popup'] !== null) {
        if (typeof details['popup'] !== 'string') {
          return { ok: false, reason: 'Invalid popup URL' }
        }
        if (
          details['popup'] !== '' &&
          resolveExtensionPopupUrl(details['popup'], callerExtensionId) === null
        ) {
          return { ok: false, reason: 'Popup URL must stay within the extension origin' }
        }
      }
    } else if (handlerName === 'browserAction.setIcon' || handlerName === 'action.setIcon') {
      if (!isValidSetIconDetails(details, ctx.extensionPath)) {
        return { ok: false, reason: 'Invalid extension icon path' }
      }
    }
    return { ok: true }
  }

  if (handlerName.startsWith('cookies.')) {
    if (!access.permissions.has('cookies')) {
      return { ok: false, reason: 'Permission "cookies" is required' }
    }
    const details = args[0]
    if (
      handlerName === 'cookies.get' ||
      handlerName === 'cookies.set' ||
      handlerName === 'cookies.remove'
    ) {
      if (!isRecord(details) || typeof details['url'] !== 'string') {
        return { ok: false, reason: 'Cookie operation requires a target URL' }
      }
      if (!hasHostPermission(access.hostPatterns, details['url'])) {
        return { ok: false, reason: 'Host permission denied for cookie URL' }
      }
      if (handlerName === 'cookies.set') {
        if (
          (details['domain'] !== undefined && typeof details['domain'] !== 'string') ||
          (details['path'] !== undefined && typeof details['path'] !== 'string') ||
          (details['secure'] !== undefined && typeof details['secure'] !== 'boolean')
        ) {
          return { ok: false, reason: 'Invalid cookie attributes in cookies.set' }
        }
        const parsed = new URL(details['url'])
        const rawDomain = typeof details['domain'] === 'string' ? details['domain'].trim() : ''
        const rawPath = typeof details['path'] === 'string' ? details['path'] : ''
        if (rawPath !== '' && !rawPath.startsWith('/')) {
          return { ok: false, reason: 'Invalid cookie path in cookies.set' }
        }
        const defaultPath =
          !parsed.pathname.startsWith('/') || parsed.pathname.indexOf('/', 1) === -1
            ? '/'
            : parsed.pathname.slice(0, parsed.pathname.lastIndexOf('/'))
        const effectiveCookie = {
          domain: rawDomain !== '' ? rawDomain : parsed.hostname,
          path: rawPath !== '' ? rawPath : defaultPath,
          secure:
            typeof details['secure'] === 'boolean'
              ? details['secure']
              : parsed.protocol === 'https:',
        }
        if (!cookieMatchesHostPatterns(effectiveCookie, access.hostPatterns)) {
          return { ok: false, reason: 'Host permission denied for cookie domain' }
        }
      }
    } else if (handlerName === 'cookies.getAll') {
      if (isRecord(details) && typeof details['url'] === 'string') {
        if (!hasHostPermission(access.hostPatterns, details['url'])) {
          return { ok: false, reason: 'Host permission denied for cookie URL' }
        }
      }
    }
    return { ok: true }
  }

  if (handlerName === 'tabs.query') {
    const info = args[0]
    if (info !== undefined && !isRecord(info)) {
      return { ok: false, reason: 'Invalid tabs.query filter' }
    }
    if (isRecord(info)) {
      if (info['title'] !== undefined && !isSafeTabsQueryPattern(info['title'])) {
        return { ok: false, reason: 'Unsafe title pattern in tabs.query' }
      }
      if (info['url'] !== undefined) {
        if (typeof info['url'] === 'string') {
          if (!isSafeTabsQueryPattern(info['url'])) {
            return { ok: false, reason: 'Unsafe URL pattern in tabs.query' }
          }
        } else if (Array.isArray(info['url'])) {
          if (
            info['url'].length > MAX_TABS_QUERY_URL_PATTERNS ||
            !info['url'].every((item) => isSafeTabsQueryPattern(item))
          ) {
            return { ok: false, reason: 'Unsafe URL pattern in tabs.query' }
          }
        } else {
          return { ok: false, reason: 'Invalid URL filter in tabs.query' }
        }
      }
    }
    return { ok: true }
  }

  if (handlerName === 'tabs.update') {
    if (typeof args[0] === 'number' && (!Number.isInteger(args[0]) || args[0] <= 0)) {
      return { ok: false, reason: 'Invalid tab ID in tabs.update' }
    }
    const tabId = typeof args[0] === 'number' ? args[0] : undefined
    const props = isRecord(args[0]) ? args[0] : args[1]
    if (isRecord(props) && props['url'] !== undefined) {
      if (typeof props['url'] !== 'string') {
        return { ok: false, reason: 'Invalid URL in tabs.update' }
      }
      const resolved = resolveSafeExtensionTabUrl(props['url'], callerExtensionId)
      if (resolved === null) {
        return { ok: false, reason: 'Blocked unsafe URL in tabs.update' }
      }
      if (ctx.isAgentCertBlocked?.(tabId, resolved)) {
        return { ok: false, reason: 'Navigation blocked by agent certificate policy' }
      }
    }
    return { ok: true }
  }

  if (handlerName === 'tabs.create') {
    const details = args[0]
    if (isRecord(details) && details['url'] !== undefined) {
      if (typeof details['url'] !== 'string') {
        return { ok: false, reason: 'Invalid URL in tabs.create' }
      }
      if (resolveSafeExtensionTabUrl(details['url'], callerExtensionId) === null) {
        return { ok: false, reason: 'Blocked unsafe URL in tabs.create' }
      }
    }
    return { ok: true }
  }

  if (handlerName === 'windows.create') {
    const details = args[0]
    if (isRecord(details) && details['url'] !== undefined) {
      const urls = Array.isArray(details['url']) ? details['url'] : [details['url']]
      for (const raw of urls) {
        if (
          typeof raw !== 'string' ||
          resolveSafeExtensionTabUrl(raw, callerExtensionId) === null
        ) {
          return { ok: false, reason: 'Blocked unsafe URL in windows.create' }
        }
      }
    }
    return { ok: true }
  }

  if (handlerName === 'tabs.insertCSS' || handlerName === 'tabs.removeCSS') {
    if (!access.permissions.has('scripting') && !access.permissions.has('tabs')) {
      return { ok: false, reason: 'Permission "scripting" or "tabs" is required' }
    }
    if (typeof args[0] === 'number' && (!Number.isInteger(args[0]) || args[0] <= 0)) {
      return { ok: false, reason: 'Invalid tab ID in tabs.insertCSS' }
    }
    const tabId = typeof args[0] === 'number' ? args[0] : undefined
    const tabUrl = ctx.resolveTabUrl?.(tabId) ?? null
    if (tabUrl === null || !isHttpOrHttpsUrl(tabUrl)) {
      return { ok: false, reason: 'Cannot inject CSS into non-web tab' }
    }
    if (!hasHostPermission(access.hostPatterns, tabUrl)) {
      return { ok: false, reason: 'Host permission denied for target tab' }
    }
    return { ok: true }
  }

  if (handlerName === 'tabs.remove') {
    const raw = args[0]
    const ids = Array.isArray(raw) ? raw : [raw]
    for (const id of ids) {
      if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
        return { ok: false, reason: 'Invalid tab ID in tabs.remove' }
      }
      if (ctx.canRemoveTabId && !ctx.canRemoveTabId(id)) {
        return { ok: false, reason: 'Cannot close pinned or agent tab' }
      }
    }
    return { ok: true }
  }

  if (handlerName.startsWith('webNavigation.')) {
    if (!access.permissions.has('webNavigation')) {
      return { ok: false, reason: 'Permission "webNavigation" is required' }
    }
    return { ok: true }
  }

  if (handlerName.startsWith('notifications.')) {
    if (!access.permissions.has('notifications')) {
      return { ok: false, reason: 'Permission "notifications" is required' }
    }
    if (handlerName === 'notifications.create') {
      const opts = isRecord(args[0])
        ? args[0]
        : typeof args[0] === 'string' && isRecord(args[1])
          ? args[1]
          : null
      if (opts === null) {
        return { ok: false, reason: 'Invalid notification options' }
      }
      if (!isValidNotificationIconUrl(opts['iconUrl'], ctx.extensionPath)) {
        return { ok: false, reason: 'Invalid notification iconUrl' }
      }
    }
    return { ok: true }
  }

  if (handlerName.startsWith('contextMenus.')) {
    if (!access.permissions.has('contextMenus')) {
      return { ok: false, reason: 'Permission "contextMenus" is required' }
    }
    if (handlerName === 'contextMenus.create' && isRecord(args[0])) {
      for (const field of ['targetUrlPatterns', 'documentUrlPatterns'] as const) {
        const patterns = args[0][field]
        if (patterns !== undefined) {
          if (
            !Array.isArray(patterns) ||
            patterns.length > MAX_TABS_QUERY_URL_PATTERNS ||
            !patterns.every((item) => isSafeContextMenuPattern(item))
          ) {
            return { ok: false, reason: `Unsafe ${field} in contextMenus.create` }
          }
        }
      }
    }
    return { ok: true }
  }

  if (handlerName === 'permissions.request') {
    const req = args[0]
    if (!isRecord(req)) return { ok: false, reason: 'Invalid permissions request' }
    if (req['permissions'] !== undefined) {
      if (
        !Array.isArray(req['permissions']) ||
        !req['permissions'].every((item) => typeof item === 'string')
      ) {
        return { ok: false, reason: 'Invalid permissions array' }
      }
    }
    if (!areRequestedOriginsDeclared(req['origins'], access.declaredOrigins)) {
      return { ok: false, reason: 'Permissions request includes undeclared origin' }
    }
    return { ok: true }
  }

  return { ok: true }
}
