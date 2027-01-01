import { TOOLBAR_HEIGHT } from './types.ts'

export const DEFAULT_PROFILE_ID = 'default'
export const DEFAULT_PROFILE_NAME = 'Default'

export const PROFILES_POPOVER_WIDTH = 344
export const PROFILES_POPOVER_MAX_HEIGHT = 560
export const PROFILES_POPOVER_GUTTER = 16
export const PROFILES_POPOVER_TOP_GUTTER = 4
export const PROFILES_POPOVER_GAP = 4
export const PROFILES_POPOVER_EDGE = 8
export const PROFILES_POPOVER_DOCK_INSET = 12

export interface ProfilesPopoverAnchor {
  x?: number
  y?: number
  width?: number
  height?: number
}

export interface ProfilesPopoverBounds {
  x: number
  y: number
  width: number
  height: number
}

export const PROFILE_COLORS = [
  'indigo',
  'emerald',
  'amber',
  'rose',
  'sky',
  'violet',
  'coral',
  'slate',
] as const

export type ProfilePresetColor = (typeof PROFILE_COLORS)[number]
export type CustomProfileColor = `#${string}`
export type ProfileColor = ProfilePresetColor | CustomProfileColor

export const PROFILE_PRESET_HEX: Readonly<Record<ProfilePresetColor, CustomProfileColor>> = {
  indigo: '#7c8cf8',
  emerald: '#52c994',
  amber: '#e8b44c',
  rose: '#ec7594',
  sky: '#5eb8ee',
  violet: '#a78bfa',
  coral: '#f08365',
  slate: '#94a0b8',
}

export const DEFAULT_PROFILE_COLOR: ProfilePresetColor = 'indigo'
export const MAX_PROFILES = 20
export const MAX_PROFILE_NAME_LEN = 40
export const MAX_PROFILE_AVATAR_BYTES = 256 * 1024
export const MAX_PROFILE_AVATAR_DIMENSION = 160
export const MAX_PROFILE_AVATAR_DATA_URL_LEN = Math.ceil((MAX_PROFILE_AVATAR_BYTES * 4) / 3) + 64

/** Persisted profile metadata stored in `<userDataDir>/profiles.json`. */
export interface ProfileRecord {
  id: string
  name: string
  color: ProfileColor
  avatar?: string
  createdAt: number
  lastUsedAt: number
}

/** Live profile summary exposed in `BrowserState` to renderer screens. */
export interface ProfileSummary extends ProfileRecord {
  isDefault: boolean
  openWindows: number
}

/** Ownership parsed from a persistent Electron session partition name. */
export interface PartitionOwner {
  readonly profileId: string
  readonly accountId: string | null
}

const PROFILE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/
const ACCOUNT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
const PERSIST_PREFIX = 'persist:'
const DEFAULT_PARTITION = 'persist:default'
const DEFAULT_ACCOUNT_PREFIX = 'persist:account-'
const PROFILE_PARTITION_PREFIX = 'persist:profile-'
const PROFILE_ACCOUNT_PREFIX = 'persist:p-'
const PROFILE_ACCOUNT_SEPARATOR = '-account-'
const SAFE_PARTITION_DIR_PATTERN = /^[A-Za-z0-9._-]+$/
const DELETABLE_PARTITION_DIR_PATTERN =
  /^(?:profile-[a-z0-9-]+|p-[a-z0-9-]+-account-[A-Za-z0-9_-]+)$/

const PROFILE_COLOR_SET: ReadonlySet<string> = new Set(PROFILE_COLORS)
const CUSTOM_PROFILE_COLOR_HEX = /^#([0-9a-f]{6})$/
const PROFILE_AVATAR_DATA_URL_PATTERN = /^data:image\/(?:png|webp);base64,[A-Za-z0-9+/]+={0,2}$/

// Control characters (Unicode Cc: C0/DEL/C1) and invisible bidi/format characters stripped from labels.
const LINE_BREAK_OR_TAB = /[\r\n\t\u2028\u2029]+/g
const CONTROL_AND_FORMAT_CHARS =
  /[\p{Cc}\u061c\u200b\u200c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu

/** Whether `value` is one of the 8 built-in profile preset color tokens. */
export function isPresetProfileColor(value: unknown): value is ProfilePresetColor {
  return typeof value === 'string' && PROFILE_COLOR_SET.has(value)
}

/**
 * Whether `value` is a strict 6-digit hex color (`#rrggbb` after trim/lowercase).
 * Rejects 3-digit hex, alpha hex, named colors, and CSS functions/expressions.
 */
export function isCustomProfileColor(value: unknown): value is CustomProfileColor {
  if (typeof value !== 'string') return false
  return CUSTOM_PROFILE_COLOR_HEX.test(value.trim().toLowerCase())
}

/** Parses and normalizes a preset token or 6-digit hex color to lowercase `#rrggbb`, or `null`. */
export function parseProfileColor(value: unknown): ProfileColor | null {
  if (isPresetProfileColor(value)) return value
  if (typeof value !== 'string') return null
  const match = CUSTOM_PROFILE_COLOR_HEX.exec(value.trim().toLowerCase())
  const hex = match?.[1]
  return hex !== undefined ? `#${hex}` : null
}

/** Whether `value` is a valid preset or custom `#rrggbb` profile color. */
export function isValidProfileColor(value: unknown): value is ProfileColor {
  return isPresetProfileColor(value) || isCustomProfileColor(value)
}

/** Alias of `isValidProfileColor` for compatibility across callers. */
export function isProfileColor(value: unknown): value is ProfileColor {
  return isValidProfileColor(value)
}

/** Normalizes any valid preset or custom hex color, falling back safely when invalid. */
export function normalizeProfileColor(
  value: unknown,
  fallback: ProfileColor = DEFAULT_PROFILE_COLOR,
): ProfileColor {
  return parseProfileColor(value) ?? parseProfileColor(fallback) ?? DEFAULT_PROFILE_COLOR
}

/**
 * Resolves a profile color into a CSS-injection-safe value for `--profile-color`:
 * `var(--profile-<preset>)` for presets, or a strictly validated `#rrggbb` hex string.
 */
export function resolveProfileColorCss(color: unknown): string {
  const parsed = parseProfileColor(color)
  if (parsed === null) return `var(--profile-${DEFAULT_PROFILE_COLOR})`
  if (isPresetProfileColor(parsed)) return `var(--profile-${parsed})`
  return parsed
}

/** Returns the localized preset name for built-in colors, or uppercase `#RRGGBB` for custom colors. */
export function profileColorDisplayLabel(
  color: ProfileColor,
  texts:
    | Readonly<Record<ProfilePresetColor, string>>
    | { readonly colors: Readonly<Record<ProfilePresetColor, string>> },
): string {
  const palette = 'colors' in texts ? texts.colors : texts
  const parsed = parseProfileColor(color)
  if (parsed === null) return palette[DEFAULT_PROFILE_COLOR]
  if (isPresetProfileColor(parsed)) return palette[parsed]
  return parsed.toUpperCase()
}

/** Whether `value` is a bounded PNG or WebP base64 data URL safe to render as a profile avatar. */
export function isSafeProfileAvatarDataUrl(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_PROFILE_AVATAR_DATA_URL_LEN &&
    PROFILE_AVATAR_DATA_URL_PATTERN.test(value)
  )
}

/**
 * Whether `value` is a safe profile identifier (`'default'` or lowercase alphanumeric/hyphen slug,
 * 1..32 chars, excluding path traversal, separators, and Windows reserved device names).
 */
export function isValidProfileId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (value === DEFAULT_PROFILE_ID) return true
  return PROFILE_ID_PATTERN.test(value) && !WINDOWS_RESERVED_NAME.test(value)
}

/** Whether `value` is a safe vault account identifier suitable for Electron partition names. */
export function isValidAccountId(value: unknown): value is string {
  return typeof value === 'string' && ACCOUNT_ID_PATTERN.test(value)
}

/**
 * Trims and sanitizes a profile display name, stripping control/bidi characters and capping length
 * to `MAX_PROFILE_NAME_LEN`. Returns `null` when empty or not a string.
 */
export function normalizeProfileName(raw: unknown): string | null {
  return typeof raw === 'string' ? cleanName(raw, MAX_PROFILE_NAME_LEN) : null
}

/**
 * A name that cannot hide or reorder what is read around it: one line, with no control or direction
 * characters, and `most` characters at most. Null when nothing is left.
 */
export function cleanName(raw: string, most: number): string | null {
  const cleaned = raw
    .replace(LINE_BREAK_OR_TAB, ' ')
    .replace(CONTROL_AND_FORMAT_CHARS, '')
    .trim()
    .slice(0, most)
    .trim()
  return cleaned === '' ? null : cleaned
}

/**
 * Generates a collision-free valid profile ID slug from `name`, strictly avoiding `'default'`
 * and any ID in `existingIds` (including pending-delete profile IDs).
 */
export function slugifyProfileName(name: string, existingIds: ReadonlySet<string>): string {
  const ascii = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  let base = ascii.slice(0, 26).replace(/-+$/g, '')
  if (base === '' || base === DEFAULT_PROFILE_ID || !isValidProfileId(base)) {
    base = 'profile'
  }
  if (!existingIds.has(base) && base !== DEFAULT_PROFILE_ID && isValidProfileId(base)) {
    return base
  }
  for (let suffix = 2; suffix < 10_000; suffix++) {
    const tail = `-${suffix}`
    const prefix = base.slice(0, Math.max(1, 32 - tail.length)).replace(/-+$/g, '') || 'profile'
    const candidate = `${prefix}${tail}`
    if (
      !existingIds.has(candidate) &&
      candidate !== DEFAULT_PROFILE_ID &&
      isValidProfileId(candidate)
    ) {
      return candidate
    }
  }
  throw new Error('Could not allocate a unique profile identifier')
}

/**
 * Primary persistent Electron session partition for `profileId`.
 * - `'default'` keeps `'persist:default'` so v1.0.3 signed-in sessions survive with zero logout.
 * - Non-default profiles use `'persist:profile-<id>'`.
 */
export function partitionOfProfile(profileId: string): string {
  if (!isValidProfileId(profileId)) {
    throw new Error('Invalid profile ID')
  }
  return profileId === DEFAULT_PROFILE_ID
    ? DEFAULT_PARTITION
    : `${PROFILE_PARTITION_PREFIX}${profileId}`
}

/**
 * Parses any persistent Fresta browsing partition into its unique `(profileId, accountId)` owner.
 * Returns `null` for non-persistent, private (`apart-*`), malformed, or unknown partitions.
 *
 * Uses `lastIndexOf('-account-')` for non-default account partitions so every partition string
 * maps to at most ONE profile, eliminating cross-profile prefix collisions by construction.
 */
export function parsePartitionOwner(partition: string): PartitionOwner | null {
  if (partition === DEFAULT_PARTITION) {
    return { profileId: DEFAULT_PROFILE_ID, accountId: null }
  }
  if (partition.startsWith(DEFAULT_ACCOUNT_PREFIX)) {
    const accountId = partition.slice(DEFAULT_ACCOUNT_PREFIX.length)
    return isValidAccountId(accountId) ? { profileId: DEFAULT_PROFILE_ID, accountId } : null
  }
  if (partition.startsWith(PROFILE_PARTITION_PREFIX)) {
    const profileId = partition.slice(PROFILE_PARTITION_PREFIX.length)
    return profileId !== DEFAULT_PROFILE_ID && isValidProfileId(profileId)
      ? { profileId, accountId: null }
      : null
  }
  if (partition.startsWith(PROFILE_ACCOUNT_PREFIX)) {
    const rest = partition.slice(PROFILE_ACCOUNT_PREFIX.length)
    const sep = rest.lastIndexOf(PROFILE_ACCOUNT_SEPARATOR)
    if (sep <= 0) return null
    const profileId = rest.slice(0, sep)
    const accountId = rest.slice(sep + PROFILE_ACCOUNT_SEPARATOR.length)
    if (profileId === DEFAULT_PROFILE_ID || !isValidProfileId(profileId)) return null
    if (!isValidAccountId(accountId)) return null
    return { profileId, accountId }
  }
  return null
}

/**
 * Persistent Electron session partition for a saved vault account inside `profileId`.
 * - `'default'` keeps `'persist:account-<accountId>'` for zero-logout v1.0.3 compatibility.
 * - Non-default profiles use `'persist:p-<profileId>-account-<accountId>'`, strictly prefix-disjoint
 *   from `'default'`'s `'persist:account-*'` namespace.
 */
export function partitionOfAccount(profileId: string, accountId: string): string {
  if (!isValidProfileId(profileId)) {
    throw new Error('Invalid profile ID')
  }
  if (!isValidAccountId(accountId)) {
    throw new Error('Invalid account ID')
  }
  const partition =
    profileId === DEFAULT_PROFILE_ID
      ? `${DEFAULT_ACCOUNT_PREFIX}${accountId}`
      : `${PROFILE_ACCOUNT_PREFIX}${profileId}${PROFILE_ACCOUNT_SEPARATOR}${accountId}`
  const parsed = parsePartitionOwner(partition)
  if (parsed === null || parsed.profileId !== profileId || parsed.accountId !== accountId) {
    throw new Error(
      `Account ID "${accountId}" cannot form an unambiguous partition for "${profileId}"`,
    )
  }
  return partition
}

/**
 * Strips `'persist:'` from a persistent partition name to get its `<userDataDir>/Partitions/<dir>`
 * directory name (e.g. `'persist:profile-work'` -> `'profile-work'`).
 */
export function partitionDirName(partition: string): string {
  if (!partition.startsWith(PERSIST_PREFIX)) {
    throw new Error(`Not a persistent partition: "${partition}"`)
  }
  const dir = partition.slice(PERSIST_PREFIX.length)
  if (
    dir === '' ||
    dir === '.' ||
    dir === '..' ||
    dir.includes('..') ||
    !SAFE_PARTITION_DIR_PATTERN.test(dir)
  ) {
    throw new Error(`Invalid partition directory name: "${dir}"`)
  }
  return dir
}

/**
 * Returns `true` ONLY when `partition` is a persistent Fresta browsing partition strictly owned
 * by `profileId`. Never returns `true` for another profile, private (`apart-*`), or unknown names.
 */
export function isPartitionOwnedByProfile(partition: string, profileId: string): boolean {
  if (!isValidProfileId(profileId)) return false
  const owner = parsePartitionOwner(partition)
  return owner !== null && owner.profileId === profileId
}

/**
 * Whether `dirName` (inside `<userDataDir>/Partitions/`) is a safe non-default profile partition
 * directory eligible for queued physical deletion (`pendingDelete[]`), optionally pinned to `profileId`.
 */
export function isDeletablePartitionDir(dirName: string, expectedProfileId?: string): boolean {
  if (!DELETABLE_PARTITION_DIR_PATTERN.test(dirName)) return false
  const owner = parsePartitionOwner(`${PERSIST_PREFIX}${dirName}`)
  if (owner === null || owner.profileId === DEFAULT_PROFILE_ID) return false
  if (expectedProfileId !== undefined && owner.profileId !== expectedProfileId) return false
  return true
}

function createGraphemeSegmenter(): Intl.Segmenter | null {
  try {
    return new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  } catch {
    return null
  }
}

const GRAPHEME_SEGMENTER = createGraphemeSegmenter()
const LEADING_EMOJI_GRAPHEME = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u
const WORD_WITH_MARKS = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu

function firstGrapheme(text: string): string {
  if (text === '') return ''
  if (GRAPHEME_SEGMENTER !== null) {
    for (const { segment } of GRAPHEME_SEGMENTER.segment(text)) {
      return segment
    }
  }
  return Array.from(text)[0] ?? ''
}

/** Extracts crisp 1-2 grapheme Unicode-safe initials from a profile display name. */
export function profileInitials(name: string): string {
  const trimmed = name.trim()
  if (trimmed === '') return '?'
  const lead = firstGrapheme(trimmed)
  if (LEADING_EMOJI_GRAPHEME.test(lead)) {
    return lead
  }
  const normalized = trimmed.normalize('NFC')
  const words = normalized.match(WORD_WITH_MARKS)
  if (words !== null && words.length >= 2) {
    const first = firstGrapheme(words[0])
    const second = firstGrapheme(words[1] ?? '')
    return `${first}${second}`.toUpperCase().normalize('NFC')
  }
  const source = words !== null ? words[0] : normalized
  return (firstGrapheme(source) || '?').toUpperCase().normalize('NFC')
}

/** Computes right-aligned bounds for `#profiles` directly below the dock profile pill, clamped to the window. */
export function profilesPopoverBounds(
  window: { width: number; height: number },
  height: number,
  anchor?: ProfilesPopoverAnchor | null,
): ProfilesPopoverBounds {
  const winW = Number.isFinite(window.width)
    ? Math.max(1, Math.floor(window.width))
    : PROFILES_POPOVER_WIDTH + 2 * PROFILES_POPOVER_EDGE
  const winH = Number.isFinite(window.height)
    ? Math.max(1, Math.floor(window.height))
    : TOOLBAR_HEIGHT + 2 * PROFILES_POPOVER_EDGE + 1
  const width = Math.min(PROFILES_POPOVER_WIDTH, Math.max(1, winW - 2 * PROFILES_POPOVER_EDGE))
  const safeHeight = Number.isFinite(height) ? Math.max(0, Math.ceil(height)) : 0
  const anchorX =
    anchor !== null &&
    anchor !== undefined &&
    typeof anchor.x === 'number' &&
    Number.isFinite(anchor.x)
      ? anchor.x
      : null
  const anchorY =
    anchor !== null &&
    anchor !== undefined &&
    typeof anchor.y === 'number' &&
    Number.isFinite(anchor.y)
      ? anchor.y
      : null
  const anchorWidth =
    anchor !== null &&
    anchor !== undefined &&
    typeof anchor.width === 'number' &&
    Number.isFinite(anchor.width)
      ? Math.max(0, anchor.width)
      : 0
  const anchorHeight =
    anchor !== null &&
    anchor !== undefined &&
    typeof anchor.height === 'number' &&
    Number.isFinite(anchor.height) &&
    anchor.height >= 0
      ? anchor.height
      : null
  const anchorRight = anchorX !== null ? anchorX + anchorWidth : winW - PROFILES_POPOVER_DOCK_INSET
  const overhang = PROFILES_POPOVER_GUTTER - PROFILES_POPOVER_EDGE
  const hasFullWidth = winW >= PROFILES_POPOVER_WIDTH
  const rawX = anchorRight + PROFILES_POPOVER_GUTTER - width
  const minX = hasFullWidth
    ? -overhang
    : winW >= width + 2 * PROFILES_POPOVER_EDGE
      ? PROFILES_POPOVER_EDGE
      : 0
  const maxX = Math.max(
    minX,
    hasFullWidth ? winW - width + overhang : winW - width - PROFILES_POPOVER_EDGE,
  )
  const rawCardTop =
    anchorY !== null && anchorHeight !== null
      ? Math.max(0, anchorY + anchorHeight) + PROFILES_POPOVER_GAP
      : TOOLBAR_HEIGHT + PROFILES_POPOVER_GAP
  const rawY = Math.max(0, rawCardTop - PROFILES_POPOVER_TOP_GUTTER)
  const x = Math.round(Math.max(minX, Math.min(rawX, maxX)))
  const y = Math.ceil(Math.min(rawY, Math.max(0, winH - PROFILES_POPOVER_EDGE - 1)))
  const maxHeight = Math.max(1, Math.min(PROFILES_POPOVER_MAX_HEIGHT, winH - y))
  return {
    x,
    y,
    width,
    height: Math.min(safeHeight, maxHeight),
  }
}
