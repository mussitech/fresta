import { isLocalHost } from './address.ts'
import { EXTENSIONS_ENABLED } from './extensions.ts'
import { isLanguage, type Language } from './i18n/languages.ts'

export const SEARCH_ENGINES = {
  duckduckgo: { label: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
  google: { label: 'Google', url: 'https://www.google.com/search?q=' },
  brave: { label: 'Brave Search', url: 'https://search.brave.com/search?q=' },
  bing: { label: 'Bing', url: 'https://www.bing.com/search?q=' },
} as const

export type SearchEngine = keyof typeof SEARCH_ENGINES

/** The tabs of last time, or the home page. */
export type StartWith = 'tabs' | 'home'

/**
 * What agents do with accounts without asking: nothing, signing in, or also creating accounts. The
 * open levels have names that 1.1.0 does not know, so that going back to it asks again.
 */
export const AGENT_ACCOUNT_LEVELS = ['ask', 'sign-in', 'create'] as const
export type AgentAccounts = (typeof AGENT_ACCOUNT_LEVELS)[number]

/** Whether agents ask before a site gets files from this computer. */
export const AGENT_UPLOAD_LEVELS = ['ask', 'any-site'] as const
export type AgentUploads = (typeof AGENT_UPLOAD_LEVELS)[number]

/** Whether agents ask before they download a file. */
export const AGENT_DOWNLOAD_LEVELS = ['any-site', 'ask'] as const
export type AgentDownloads = (typeof AGENT_DOWNLOAD_LEVELS)[number]

/** Whether the browser looks for new versions by itself. */
export type UpdateCheck = 'auto' | 'manual'

/** How Fresta gets the person's attention when an agent needs them. */
export const AGENT_ATTENTION_MODES = ['quiet', 'alert', 'focus'] as const
export type AgentAttentionMode = (typeof AGENT_ATTENTION_MODES)[number]

/** Corners of the visible page area where the agent HUD can dock. */
export const HUD_CORNERS = ['bottom-right', 'bottom-left', 'top-right', 'top-left'] as const
export type HudCorner = (typeof HUD_CORNERS)[number]

export interface Settings {
  /** Of the browser itself. */
  language: Language | 'system'
  searchEngine: SearchEngine
  /** What the browser opens with. */
  startWith: StartWith
  /** Opened at start when there are no tabs to bring back; empty for a blank tab. */
  homePage: string
  agentAccounts: AgentAccounts
  agentUploads: AgentUploads
  agentDownloads: AgentDownloads
  updates: UpdateCheck
  /** How Fresta calls for attention when an agent needs the person. */
  agentAttention: AgentAttentionMode
  /** Whether to play a soft alert sound when an agent needs the person. */
  agentAlertSound: boolean
  /** Blocks common ad networks and trackers while browsing. */
  adBlock: boolean
  /** Normalized hostnames where the ad blocker is paused. */
  adBlockAllow: string[]
  /** Corner of the page area where the agent HUD docks. */
  hudCorner: HudCorner
  /** Whether the agent HUD starts collapsed to a compact indicator badge. */
  hudCompact: boolean
  /** Whether the optional bookmarks bar is visible below the address bar. */
  showBookmarksBar: boolean
  /** Whether to ask where to save each file instead of saving directly to Downloads. */
  askWhereToSave: boolean
}

export const MAX_AD_BLOCK_ALLOW = 500

const MAX_HOST_LENGTH = 253
const IPV6_LITERAL = /^\[[0-9a-f:.]+\]$/

/** Normalizes a host for ad-block allowlist matching, returning empty string when invalid. */
export function normalizeAdBlockHost(host: unknown): string {
  if (typeof host !== 'string') return ''
  const trimmed = host.trim().toLowerCase()
  if (trimmed === '' || trimmed.length > MAX_HOST_LENGTH) return ''
  if (trimmed.includes('://') || /[\s/?#@\\]/.test(trimmed)) return ''
  if (trimmed.includes('[') || trimmed.includes(']')) {
    if (!IPV6_LITERAL.test(trimmed)) return ''
    try {
      const normalized = new URL(`https://${trimmed}`).hostname
      return normalized === '' || normalized.length > MAX_HOST_LENGTH ? '' : normalized
    } catch {
      return ''
    }
  }
  if (trimmed.includes(':')) return ''
  const stripped = trimmed.endsWith('.') ? trimmed.slice(0, -1) : trimmed
  if (
    stripped === '' ||
    stripped.startsWith('.') ||
    stripped.endsWith('.') ||
    stripped.includes('..')
  ) {
    return ''
  }
  let parsed: URL
  try {
    parsed = new URL(`https://${stripped}`)
  } catch {
    return ''
  }
  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') return ''
  const normalized = parsed.hostname.endsWith('.') ? parsed.hostname.slice(0, -1) : parsed.hostname
  return normalized === '' || normalized.length > MAX_HOST_LENGTH || normalized.includes('..')
    ? ''
    : normalized
}

/**
 * Parses an untrusted ad-block allowlist into deduplicated, normalized remote hosts
 * capped at `MAX_AD_BLOCK_ALLOW` with FIFO eviction of the oldest entries.
 */
export function parseAdBlockAllow(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const hosts = new Set<string>()
  for (const entry of raw) {
    const host = normalizeAdBlockHost(entry)
    if (host === '' || isLocalHost(host)) continue
    if (!hosts.has(host)) {
      if (hosts.size >= MAX_AD_BLOCK_ALLOW) {
        const oldest = hosts.values().next().value
        if (oldest !== undefined) hosts.delete(oldest)
      }
      hosts.add(host)
    }
  }
  return [...hosts]
}

/** Extracts the normalized hostname of an http(s) URL, or null for any other address. */
export function siteHostOf(url: string): string | null {
  if (url === '') return null
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  const host = normalizeAdBlockHost(parsed.hostname)
  return host === '' ? null : host
}

/** Settings shared across the whole browser (stored in global `app.json`). */
export type AppSettings = Pick<
  Settings,
  'language' | 'updates' | 'agentAttention' | 'agentAlertSound'
>

/** Settings scoped to a single browser profile (stored in that profile's `settings.json`). */
export type ProfileSettings = Omit<
  Settings,
  'language' | 'updates' | 'agentAttention' | 'agentAlertSound'
>

export const DEFAULT_APP_SETTINGS: AppSettings = {
  language: 'system',
  updates: 'auto',
  agentAttention: 'alert',
  agentAlertSound: true,
}

export const DEFAULT_PROFILE_SETTINGS: ProfileSettings = {
  searchEngine: 'duckduckgo',
  startWith: 'tabs',
  homePage: '',
  agentAccounts: 'ask',
  agentUploads: 'ask',
  agentDownloads: 'any-site',
  adBlock: true,
  adBlockAllow: [],
  hudCorner: 'bottom-right',
  hudCompact: false,
  showBookmarksBar: false,
  askWhereToSave: false,
}

export const DEFAULT_SETTINGS: Settings = {
  ...DEFAULT_APP_SETTINGS,
  ...DEFAULT_PROFILE_SETTINGS,
}

const isEngine = (value: unknown): value is SearchEngine =>
  typeof value === 'string' && Object.hasOwn(SEARCH_ENGINES, value)

const isHudCorner = (value: unknown): value is HudCorner =>
  HUD_CORNERS.some((corner) => corner === value)

export const isAgentAttentionMode = (value: unknown): value is AgentAttentionMode =>
  AGENT_ATTENTION_MODES.some((mode) => mode === value)

/** 'allow' is what 1.1.0 stored, and its screen only spoke of signing in. Anything unknown asks. */
const agentAccountsOf = (value: unknown): AgentAccounts =>
  value === 'allow' ? 'sign-in' : (AGENT_ACCOUNT_LEVELS.find((level) => level === value) ?? 'ask')

/** Reads global app settings from an untrusted value, falling back field by field. */
export function parseAppSettings(
  value: unknown,
  fallback: AppSettings = DEFAULT_APP_SETTINGS,
): AppSettings {
  const raw: {
    language?: unknown
    updates?: unknown
    agentAttention?: unknown
    agentAlertSound?: unknown
  } = typeof value === 'object' && value !== null ? value : {}
  return {
    language:
      raw.language === 'system' || isLanguage(raw.language) ? raw.language : fallback.language,
    updates: raw.updates === 'auto' || raw.updates === 'manual' ? raw.updates : fallback.updates,
    agentAttention: isAgentAttentionMode(raw.agentAttention)
      ? raw.agentAttention
      : fallback.agentAttention,
    agentAlertSound:
      typeof raw.agentAlertSound === 'boolean' ? raw.agentAlertSound : fallback.agentAlertSound,
  }
}

/** Reads per-profile settings from an untrusted value, excluding global `language` and `updates`. */
export function parseProfileSettings(
  value: unknown,
  fallback: ProfileSettings = DEFAULT_PROFILE_SETTINGS,
): ProfileSettings {
  const raw: {
    searchEngine?: unknown
    startWith?: unknown
    homePage?: unknown
    agentAccounts?: unknown
    agentUploads?: unknown
    agentDownloads?: unknown
    adBlock?: unknown
    adBlockAllow?: unknown
    hudCorner?: unknown
    hudCompact?: unknown
    showBookmarksBar?: unknown
    askWhereToSave?: unknown
  } = typeof value === 'object' && value !== null ? value : {}
  return {
    searchEngine: isEngine(raw.searchEngine) ? raw.searchEngine : fallback.searchEngine,
    startWith:
      raw.startWith === 'tabs' || raw.startWith === 'home' ? raw.startWith : fallback.startWith,
    homePage: typeof raw.homePage === 'string' ? raw.homePage.trim() : fallback.homePage,
    agentAccounts:
      raw.agentAccounts === undefined ? fallback.agentAccounts : agentAccountsOf(raw.agentAccounts),
    agentUploads:
      AGENT_UPLOAD_LEVELS.find((level) => level === raw.agentUploads) ?? fallback.agentUploads,
    agentDownloads:
      AGENT_DOWNLOAD_LEVELS.find((level) => level === raw.agentDownloads) ??
      fallback.agentDownloads,
    adBlock: typeof raw.adBlock === 'boolean' ? raw.adBlock : fallback.adBlock,
    adBlockAllow: Array.isArray(raw.adBlockAllow)
      ? parseAdBlockAllow(raw.adBlockAllow)
      : parseAdBlockAllow(fallback.adBlockAllow),
    hudCorner: isHudCorner(raw.hudCorner) ? raw.hudCorner : fallback.hudCorner,
    hudCompact: typeof raw.hudCompact === 'boolean' ? raw.hudCompact : fallback.hudCompact,
    showBookmarksBar:
      typeof raw.showBookmarksBar === 'boolean' ? raw.showBookmarksBar : fallback.showBookmarksBar,
    askWhereToSave:
      typeof raw.askWhereToSave === 'boolean' ? raw.askWhereToSave : fallback.askWhereToSave,
  }
}

/** Combines a profile's settings with the browser's global settings for the UI state. */
export function mergeSettings(profile: ProfileSettings, app: AppSettings): Settings {
  return {
    ...profile,
    language: app.language,
    updates: app.updates,
    agentAttention: app.agentAttention,
    agentAlertSound: app.agentAlertSound,
  }
}

/** Reads settings from an untrusted value, falling back field by field. */
export function parseSettings(value: unknown, fallback: Settings = DEFAULT_SETTINGS): Settings {
  return mergeSettings(parseProfileSettings(value, fallback), parseAppSettings(value, fallback))
}

/** The areas of the settings tab, in the order of its menu. */
export const SETTINGS_SECTIONS = [
  'accounts',
  'agents',
  'bookmarks',
  'history',
  'downloads',
  'profiles',
  'browsing',
  'extensions',
  'privacy',
  'about',
] as const
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

/** Settings areas shown in the sidebar navigation for the given extensions flag state. */
export const visibleSettingsSections = (
  extensionsEnabled: boolean = EXTENSIONS_ENABLED,
): readonly SettingsSection[] =>
  extensionsEnabled
    ? SETTINGS_SECTIONS
    : SETTINGS_SECTIONS.filter((section) => section !== 'extensions')

/** Settings areas currently shown in the sidebar navigation. */
export const VISIBLE_SETTINGS_SECTIONS: readonly SettingsSection[] = visibleSettingsSections()

/** Coerces feature-flagged settings sections back to `'accounts'` while disabled. */
export const activeSettingsSection = (
  section: SettingsSection,
  extensionsEnabled: boolean = EXTENSIONS_ENABLED,
): SettingsSection => (!extensionsEnabled && section === 'extensions' ? 'accounts' : section)

const SETTINGS_ADDRESS = 'fresta://settings'

export const settingsAddress = (section: SettingsSection): string =>
  `${SETTINGS_ADDRESS}/${section}`

/** The area an address leads to; null when it is not an address of the settings. */
export function settingsSectionOf(
  address: string,
  extensionsEnabled: boolean = EXTENSIONS_ENABLED,
): SettingsSection | null {
  const text = address.trim().toLowerCase()
  if (text === 'fresta://history') return 'history'
  if (text === 'fresta://bookmarks') return 'bookmarks'
  if (text === 'fresta://downloads') return 'downloads'
  if (text === 'fresta://profiles') return 'profiles'
  if (text === 'fresta://extensions') return activeSettingsSection('extensions', extensionsEnabled)
  if (text !== SETTINGS_ADDRESS && !text.startsWith(`${SETTINGS_ADDRESS}/`)) return null
  const matched =
    SETTINGS_SECTIONS.find((section) => text === settingsAddress(section)) ?? 'accounts'
  return activeSettingsSection(matched, extensionsEnabled)
}
