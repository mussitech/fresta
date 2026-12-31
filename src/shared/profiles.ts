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

export type ProfileColor = (typeof PROFILE_COLORS)[number]

export const DEFAULT_PROFILE_COLOR: ProfileColor = 'indigo'
export const MAX_PROFILES = 20
export const MAX_PROFILE_NAME_LEN = 40
export const MAX_PROFILE_AVATAR_CODEPOINTS = 8
export const MAX_PROFILE_AVATAR_CODE_UNITS = 32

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

// Control characters (Unicode Cc: C0/DEL/C1) and invisible bidi/format characters stripped from labels.
const LINE_BREAK_OR_TAB = /[\r\n\t]+/g
const CONTROL_AND_FORMAT_CHARS =
  /[\p{Cc}\u061c\u200b\u200c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu

/** Whether `value` is a valid profile color token. */
export function isProfileColor(value: unknown): value is ProfileColor {
  return typeof value === 'string' && PROFILE_COLOR_SET.has(value)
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
  if (typeof raw !== 'string') return null
  const cleaned = raw
    .replace(LINE_BREAK_OR_TAB, ' ')
    .replace(CONTROL_AND_FORMAT_CHARS, '')
    .trim()
    .slice(0, MAX_PROFILE_NAME_LEN)
    .trim()
  return cleaned === '' ? null : cleaned
}

/** Sanitizes an optional short profile avatar string (emoji or badge), returning `undefined` when empty. */
export function normalizeProfileAvatar(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const cleaned = raw.replace(LINE_BREAK_OR_TAB, '').replace(CONTROL_AND_FORMAT_CHARS, '').trim()
  if (cleaned === '') return undefined
  const sliced = Array.from(cleaned).slice(0, MAX_PROFILE_AVATAR_CODEPOINTS).join('')
  return sliced.length <= MAX_PROFILE_AVATAR_CODE_UNITS
    ? sliced
    : sliced.slice(0, MAX_PROFILE_AVATAR_CODE_UNITS)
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
