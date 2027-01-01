import { parsePartitionOwner } from './profiles.ts'

/** Temporarily gates Chrome extension loading, toolbar actions, and Settings UI. */
// shortcut: an extension that reloads or sends a tab does not end an agent's move of it; say
// `moved` there before turning them on.
export const EXTENSIONS_ENABLED: boolean = false
export const EXTENSIONS_DISABLED_ERROR = 'Extensions are temporarily disabled'

export type ExtensionSource = 'store' | 'unpacked'

export interface ExtensionInfo {
  id: string
  name: string
  version: string
  description: string
  enabled: boolean
  source: ExtensionSource
  /** Path on disk when loaded unpacked; omitted for Chrome Web Store extensions. */
  unpackedPath?: string
  /** Options page URL (`chrome-extension://<id>/...`), or null when none is declared. */
  optionsUrl: string | null
  /** Extension icon encoded as a `data:` URL, or empty string when unavailable. */
  iconDataUrl: string
  /** Manifest permissions and host permissions requested by the extension. */
  permissions: string[]
}

export interface ExtensionActionItem {
  id: string
  title: string
  iconDataUrl: string
  badgeText: string
  badgeColor: string
  hasPopup: boolean
}

export interface ExtensionsState {
  disabledIds: string[]
  unpackedPaths: string[]
}

export type InstallExtensionResult =
  { ok: true; extension: ExtensionInfo } | { ok: false; error: string }

export const CHROME_WEB_STORE_URL = 'https://chromewebstore.google.com/'
export const MAX_STATE_ENTRIES = 200

const EXTENSION_ID_PATTERN = /^[a-p]{32}$/
const MAX_BADGE_COLOR_LEN = 48
const HEX_COLOR_PATTERN = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const RGB_COMMA_PATTERN =
  /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0|1|0?\.\d+|\d{1,3}%))?\s*\)$/i
const RGB_SPACE_PATTERN =
  /^rgba?\(\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})(?:\s*\/\s*(0|1|0?\.\d+|\d{1,3}%))?\s*\)$/i
const SAFE_RGB_COLOR_PATTERN =
  /^rgba?\(\s*(?:\d{1,3}%?\s*,\s*){2}\d{1,3}%?(?:\s*,\s*(?:0|1|0?\.\d+|\d{1,3}%))?\s*\)$|^rgba?\(\s*(?:\d{1,3}%?\s+){2}\d{1,3}%?(?:\s*\/\s*(?:0|1|0?\.\d+|\d{1,3}%))?\s*\)$/i
const SAFE_HSL_COLOR_PATTERN =
  /^hsla?\(\s*\d{1,3}(?:\.\d+)?(?:deg|rad|grad|turn)?\s*,\s*\d{1,3}(?:\.\d+)?%\s*,\s*\d{1,3}(?:\.\d+)?%(?:\s*,\s*(?:0|1|0?\.\d+|\d{1,3}%))?\s*\)$|^hsla?\(\s*\d{1,3}(?:\.\d+)?(?:deg|rad|grad|turn)?\s+\d{1,3}(?:\.\d+)?%\s+\d{1,3}(?:\.\d+)?%(?:\s*\/\s*(?:0|1|0?\.\d+|\d{1,3}%))?\s*\)$/i
const NAMED_COLOR_PATTERN = /^[a-zA-Z]{3,20}$/
const NAMED_RGBA: Record<string, readonly [number, number, number, number]> = {
  transparent: [0, 0, 0, 0],
  black: [0, 0, 0, 1],
  white: [255, 255, 255, 1],
  red: [255, 0, 0, 1],
  green: [0, 128, 0, 1],
  blue: [0, 0, 255, 1],
  yellow: [255, 255, 0, 1],
  orange: [255, 165, 0, 1],
  cyan: [0, 255, 255, 1],
  magenta: [255, 0, 255, 1],
  lime: [0, 255, 0, 1],
  gray: [128, 128, 128, 1],
  grey: [128, 128, 128, 1],
}

/** Whether `value` is a valid 32-character Chrome extension ID (`a`–`p`). */
export function isExtensionId(value: unknown): value is string {
  return typeof value === 'string' && EXTENSION_ID_PATTERN.test(value)
}

/** Whether `url` is a PNG data URL safe to render as an extension icon. */
export function isSafePngDataUrl(url: string): boolean {
  return url.startsWith('data:image/png;base64,')
}

/** Whether `color` is a safe CSS badge color (hex, rgb/rgba, hsl/hsla, or named CSS color). */
export function isSafeBadgeColor(color: string): boolean {
  const trimmed = color.trim()
  if (trimmed === '' || trimmed.length > MAX_BADGE_COLOR_LEN) return false
  return (
    HEX_COLOR_PATTERN.test(trimmed) ||
    SAFE_RGB_COLOR_PATTERN.test(trimmed) ||
    SAFE_HSL_COLOR_PATTERN.test(trimmed) ||
    NAMED_COLOR_PATTERN.test(trimmed)
  )
}

function parseAlphaComponent(raw: string | undefined): number {
  if (raw === undefined) return 1
  if (raw.endsWith('%')) {
    const pct = Number.parseFloat(raw.slice(0, -1))
    return Number.isFinite(pct) ? Math.min(1, Math.max(0, pct / 100)) : 1
  }
  const value = Number.parseFloat(raw)
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1
}

function parseColorRgba(color: string): readonly [number, number, number, number] | null {
  const trimmed = color.trim().toLowerCase()
  const named = NAMED_RGBA[trimmed]
  if (named !== undefined) return named
  const hexMatch = HEX_COLOR_PATTERN.exec(trimmed)
  const hex = hexMatch?.[1]
  if (hex !== undefined) {
    if (hex.length === 3 || hex.length === 4) {
      const r = Number.parseInt((hex[0] ?? '0').repeat(2), 16)
      const g = Number.parseInt((hex[1] ?? '0').repeat(2), 16)
      const b = Number.parseInt((hex[2] ?? '0').repeat(2), 16)
      const a = hex.length === 4 ? Number.parseInt((hex[3] ?? 'f').repeat(2), 16) / 255 : 1
      return [r, g, b, a]
    }
    const r = Number.parseInt(hex.slice(0, 2), 16)
    const g = Number.parseInt(hex.slice(2, 4), 16)
    const b = Number.parseInt(hex.slice(4, 6), 16)
    const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1
    return [r, g, b, a]
  }
  const rgbMatch = RGB_COMMA_PATTERN.exec(trimmed) ?? RGB_SPACE_PATTERN.exec(trimmed)
  if (rgbMatch !== null) {
    const r = Math.min(255, Number.parseInt(rgbMatch[1] ?? '0', 10))
    const g = Math.min(255, Number.parseInt(rgbMatch[2] ?? '0', 10))
    const b = Math.min(255, Number.parseInt(rgbMatch[3] ?? '0', 10))
    const a = parseAlphaComponent(rgbMatch[4])
    return [r, g, b, a]
  }
  return null
}

/** Computes a high-contrast foreground text color for a custom extension badge background. */
export function badgeTextColorFor(bgColor: string): string | undefined {
  const rgba = parseColorRgba(bgColor)
  if (rgba === null) return undefined
  if (rgba[3] < 0.5) return '#ffffff'
  const linear = [rgba[0], rgba[1], rgba[2]].map((channel) => {
    const s = channel / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  })
  const luminance =
    0.2126 * (linear[0] ?? 0) + 0.7152 * (linear[1] ?? 0) + 0.0722 * (linear[2] ?? 0)
  return luminance > 0.36 ? '#0e0e11' : '#ffffff'
}

/**
 * Whether `url` has the exact HTTPS Chrome Web Store origin (`https://chromewebstore.google.com`),
 * with no non-default port, credentials, or lookalike hostname suffix.
 */
export function isExactWebStoreOrigin(url: unknown): boolean {
  if (typeof url !== 'string') return false
  const trimmed = url.trim()
  if (trimmed === '') return false
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return false
  }
  return (
    parsed.protocol === 'https:' &&
    parsed.hostname === 'chromewebstore.google.com' &&
    parsed.port === '' &&
    parsed.username === '' &&
    parsed.password === ''
  )
}

/**
 * Extracts a normalized 32-char Chrome extension ID from a raw ID or an exact HTTPS Chrome Web
 * Store URL (`chromewebstore.google.com/detail/...` or `chrome.google.com/webstore/detail/...`).
 * Returns `null` for lookalike domains, HTTP URLs, custom ports, or invalid IDs.
 */
export function parseExtensionId(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const trimmed = input.trim()
  if (trimmed === '') return null

  const lowerRaw = trimmed.toLowerCase()
  if (EXTENSION_ID_PATTERN.test(lowerRaw)) return lowerRaw

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  const segments = parsed.pathname.split('/').filter((segment) => segment !== '')

  if (isExactWebStoreOrigin(trimmed)) {
    if (segments[0] !== 'detail') return null
    const slugged = segments[2]?.toLowerCase()
    if (slugged !== undefined && EXTENSION_ID_PATTERN.test(slugged)) return slugged
    const direct = segments[1]?.toLowerCase()
    if (direct !== undefined && EXTENSION_ID_PATTERN.test(direct)) return direct
    return null
  }

  if (
    parsed.protocol === 'https:' &&
    parsed.hostname === 'chrome.google.com' &&
    parsed.port === '' &&
    parsed.username === '' &&
    parsed.password === ''
  ) {
    if (segments[0] !== 'webstore' || segments[1] !== 'detail') return null
    const slugged = segments[3]?.toLowerCase()
    if (slugged !== undefined && EXTENSION_ID_PATTERN.test(slugged)) return slugged
    const direct = segments[2]?.toLowerCase()
    if (direct !== undefined && EXTENSION_ID_PATTERN.test(direct)) return direct
    return null
  }

  return null
}

/**
 * Whether an Electron session partition may host Chrome extensions.
 * Strictly limited to persistent Fresta profile and saved account partitions (`persist:default`,
 * `persist:account-*`, `persist:profile-*`, and `persist:p-*-account-*`). Private, temporary
 * (`apart-*`), and default internal sessions are always excluded.
 */
export function isExtensionPartition(partition: string, isPersistent: boolean): boolean {
  if (!isPersistent) return false
  return parsePartitionOwner(partition) !== null
}

/** Reads `extensions-state.json` from an untrusted value, deduplicating and sanitizing entries. */
export function parseExtensionsState(raw: unknown): ExtensionsState {
  if (typeof raw !== 'object' || raw === null) {
    return { disabledIds: [], unpackedPaths: [] }
  }
  const source: { disabledIds?: unknown; unpackedPaths?: unknown } = raw

  const disabled = new Set<string>()
  if (Array.isArray(source.disabledIds)) {
    for (const item of source.disabledIds) {
      if (disabled.size >= MAX_STATE_ENTRIES) break
      if (typeof item !== 'string') continue
      const id = item.trim().toLowerCase()
      if (EXTENSION_ID_PATTERN.test(id)) disabled.add(id)
    }
  }

  const unpacked = new Set<string>()
  if (Array.isArray(source.unpackedPaths)) {
    for (const item of source.unpackedPaths) {
      if (unpacked.size >= MAX_STATE_ENTRIES) break
      if (typeof item !== 'string') continue
      const trimmed = item.trim()
      if (trimmed === '' || trimmed.includes('\0')) continue
      unpacked.add(trimmed)
    }
  }

  return {
    disabledIds: [...disabled],
    unpackedPaths: [...unpacked],
  }
}
