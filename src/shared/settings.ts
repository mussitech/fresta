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

/** Whether an agent has to ask before it uses a saved account for the first time. */
export type AgentAccounts = 'ask' | 'allow'

/** Whether the browser looks for new versions by itself. */
export type UpdateCheck = 'auto' | 'manual'

export interface Settings {
  /** Of the browser itself. */
  language: Language | 'system'
  searchEngine: SearchEngine
  /** What the browser opens with. */
  startWith: StartWith
  /** Opened at start when there are no tabs to bring back; empty for a blank tab. */
  homePage: string
  agentAccounts: AgentAccounts
  updates: UpdateCheck
}

export const DEFAULT_SETTINGS: Settings = {
  language: 'system',
  searchEngine: 'duckduckgo',
  startWith: 'tabs',
  homePage: '',
  agentAccounts: 'ask',
  updates: 'auto',
}

const isEngine = (value: unknown): value is SearchEngine =>
  typeof value === 'string' && Object.hasOwn(SEARCH_ENGINES, value)

/** Reads settings from an untrusted value, falling back field by field. */
export function parseSettings(value: unknown, fallback: Settings = DEFAULT_SETTINGS): Settings {
  const raw: {
    language?: unknown
    searchEngine?: unknown
    startWith?: unknown
    homePage?: unknown
    agentAccounts?: unknown
    updates?: unknown
  } = typeof value === 'object' && value !== null ? value : {}
  return {
    language:
      raw.language === 'system' || isLanguage(raw.language) ? raw.language : fallback.language,
    searchEngine: isEngine(raw.searchEngine) ? raw.searchEngine : fallback.searchEngine,
    startWith:
      raw.startWith === 'tabs' || raw.startWith === 'home' ? raw.startWith : fallback.startWith,
    homePage: typeof raw.homePage === 'string' ? raw.homePage.trim() : fallback.homePage,
    agentAccounts:
      raw.agentAccounts === 'ask' || raw.agentAccounts === 'allow'
        ? raw.agentAccounts
        : fallback.agentAccounts,
    updates: raw.updates === 'auto' || raw.updates === 'manual' ? raw.updates : fallback.updates,
  }
}

/** The areas of the settings tab, in the order of its menu. */
export const SETTINGS_SECTIONS = [
  'accounts',
  'agents',
  'bookmarks',
  'history',
  'downloads',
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
  if (text === 'fresta://bookmarks') return 'bookmarks'
  if (text === 'fresta://downloads') return 'downloads'
  if (text !== SETTINGS_ADDRESS && !text.startsWith(`${SETTINGS_ADDRESS}/`)) return null
  return SETTINGS_SECTIONS.find((section) => text === settingsAddress(section)) ?? 'accounts'
}
