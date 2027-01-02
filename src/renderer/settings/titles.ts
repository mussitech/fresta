import type { SettingsGroup, SettingsSection } from '../../shared/settings-screens.ts'
import { useText } from '../text.ts'

/** What each group and screen is called, the same in the menu, on the screen and when announced. */
export function useSettingsTitles(): {
  groups: Record<SettingsGroup, string>
  screens: Record<SettingsSection, string>
} {
  const { common, settings: words } = useText()
  return {
    groups: {
      agents: common.agents,
      accounts: common.accounts,
      library: words.library,
      profiles: common.profiles,
      browser: words.browser,
      privacy: words.privacy,
      about: words.about,
    },
    screens: {
      'agents/projects': words.projects,
      'agents/accounts': words.accountAccess,
      'agents/files': words.files,
      'agents/permissions': words.permissions,
      'agents/alerts': words.alerts,
      'agents/connect': words.connect,
      accounts: common.accounts,
      'library/bookmarks': common.bookmarks,
      'library/history': common.history,
      'library/downloads': common.downloads,
      profiles: common.profiles,
      'browser/appearance': words.appearance,
      'browser/start': words.start,
      'browser/extensions': common.extensions,
      'privacy/ad-blocking': words.adBlocking,
      'privacy/site-permissions': words.sitePermissions,
      'privacy/clear-data': words.clearData,
      about: words.about,
    },
  }
}
