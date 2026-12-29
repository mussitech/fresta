export const SEARCH_ENGINES = {
  duckduckgo: { label: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
  google: { label: 'Google', url: 'https://www.google.com/search?q=' },
  brave: { label: 'Brave Search', url: 'https://search.brave.com/search?q=' },
  bing: { label: 'Bing', url: 'https://www.bing.com/search?q=' },
} as const

export type SearchEngine = keyof typeof SEARCH_ENGINES

export interface Settings {
  searchEngine: SearchEngine
  /** Opened at start; empty for a blank tab. */
  homePage: string
}

export const DEFAULT_SETTINGS: Settings = { searchEngine: 'duckduckgo', homePage: '' }

const isEngine = (value: unknown): value is SearchEngine =>
  typeof value === 'string' && Object.hasOwn(SEARCH_ENGINES, value)

/** Reads settings from an untrusted value, falling back field by field. */
export function parseSettings(value: unknown, fallback: Settings = DEFAULT_SETTINGS): Settings {
  const raw: { searchEngine?: unknown; homePage?: unknown } =
    typeof value === 'object' && value !== null ? value : {}
  return {
    searchEngine: isEngine(raw.searchEngine) ? raw.searchEngine : fallback.searchEngine,
    homePage: typeof raw.homePage === 'string' ? raw.homePage.trim() : fallback.homePage,
  }
}

/** The areas of the settings tab, in the order of its menu. */
export const SETTINGS_SECTIONS = [
  'accounts',
  'agents',
  'history',
  'browsing',
  'privacy',
  'about',
] as const
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

const SETTINGS_ADDRESS = 'fresta://settings'

export const settingsAddress = (section: SettingsSection): string =>
  `${SETTINGS_ADDRESS}/${section}`

/** The area an address leads to; null when it is not an address of the settings. */
export function settingsSectionOf(address: string): SettingsSection | null {
  const text = address.trim().toLowerCase()
  if (text === 'fresta://history') return 'history'
  if (text !== SETTINGS_ADDRESS && !text.startsWith(`${SETTINGS_ADDRESS}/`)) return null
  return SETTINGS_SECTIONS.find((section) => text === settingsAddress(section)) ?? 'accounts'
}
