import { EXTENSIONS_ENABLED } from './extensions.ts'

/**
 * The menu of the settings, in its order, and the one list of its screens: the menu, the addresses and
 * the types come from here. A group with several screens folds; one whose only screen has its name is a
 * link. A screen's name is what follows `fresta://settings/`.
 */
const MENU = [
  {
    group: 'agents',
    screens: [
      'agents/projects',
      'agents/accounts',
      'agents/files',
      'agents/permissions',
      'agents/alerts',
      'agents/connect',
    ],
  },
  { group: 'accounts', screens: ['accounts'] },
  { group: 'library', screens: ['library/bookmarks', 'library/history', 'library/downloads'] },
  { group: 'profiles', screens: ['profiles'] },
  { group: 'browser', screens: ['browser/appearance', 'browser/start', 'browser/extensions'] },
  {
    group: 'privacy',
    screens: ['privacy/ad-blocking', 'privacy/site-permissions', 'privacy/clear-data'],
  },
  { group: 'about', screens: ['about'] },
] as const

export type SettingsGroup = (typeof MENU)[number]['group']
export type SettingsSection = (typeof MENU)[number]['screens'][number]

export interface SettingsEntry {
  group: SettingsGroup
  screens: readonly SettingsSection[]
}

export const SETTINGS_MENU: readonly SettingsEntry[] = MENU

export const SETTINGS_SECTIONS: readonly SettingsSection[] = SETTINGS_MENU.flatMap(
  (entry) => entry.screens,
)

export const settingsGroupOf = (section: SettingsSection): SettingsGroup | undefined =>
  SETTINGS_MENU.find((entry) => entry.screens.includes(section))?.group

/** Screens that exist for the given state of the extensions flag. */
export const visibleSettingsSections = (
  extensionsEnabled: boolean = EXTENSIONS_ENABLED,
): readonly SettingsSection[] =>
  extensionsEnabled
    ? SETTINGS_SECTIONS
    : SETTINGS_SECTIONS.filter((section) => section !== 'browser/extensions')

/** A screen that the extensions flag hides gives its place to the accounts. */
export const activeSettingsSection = (
  section: SettingsSection,
  extensionsEnabled: boolean = EXTENSIONS_ENABLED,
): SettingsSection =>
  !extensionsEnabled && section === 'browser/extensions' ? 'accounts' : section

const SETTINGS_ADDRESS = 'fresta://settings'

export const settingsAddress = (section: SettingsSection): string =>
  `${SETTINGS_ADDRESS}/${section}`

/** Addresses from when each area was one screen: they lead to the nearest one. */
const OLD_ADDRESSES: ReadonlyMap<string, SettingsSection> = new Map([
  [SETTINGS_ADDRESS, 'accounts'],
  [`${SETTINGS_ADDRESS}/agents`, 'agents/accounts'],
  [`${SETTINGS_ADDRESS}/browsing`, 'browser/appearance'],
  [`${SETTINGS_ADDRESS}/privacy`, 'privacy/ad-blocking'],
  [`${SETTINGS_ADDRESS}/downloads`, 'library/downloads'],
  [`${SETTINGS_ADDRESS}/history`, 'library/history'],
  [`${SETTINGS_ADDRESS}/bookmarks`, 'library/bookmarks'],
  [`${SETTINGS_ADDRESS}/extensions`, 'browser/extensions'],
  ['fresta://history', 'library/history'],
  ['fresta://bookmarks', 'library/bookmarks'],
  ['fresta://downloads', 'library/downloads'],
  ['fresta://profiles', 'profiles'],
  ['fresta://extensions', 'browser/extensions'],
])

/** The screen an address leads to; null when it is not an address of the settings. */
export function settingsSectionOf(
  address: string,
  extensionsEnabled: boolean = EXTENSIONS_ENABLED,
): SettingsSection | null {
  const text = address.trim().toLowerCase()
  const known =
    SETTINGS_SECTIONS.find((section) => text === settingsAddress(section)) ??
    OLD_ADDRESSES.get(text)
  if (known !== undefined) return activeSettingsSection(known, extensionsEnabled)
  return text.startsWith(`${SETTINGS_ADDRESS}/`) ? 'accounts' : null
}
