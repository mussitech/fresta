import type { ReactNode } from 'react'
import type { AgentState } from '../../shared/agents.ts'
import type { BookmarkItem } from '../../shared/bookmarks.ts'
import type { DownloadsSummary } from '../../shared/downloads.ts'
import { EXTENSIONS_ENABLED } from '../../shared/extensions.ts'
import type { AgentPermission, LoginForm, LoginInfo, SiteInfo } from '../../shared/logins.ts'
import type { SiteRule } from '../../shared/permissions.ts'
import type { ProfileSummary } from '../../shared/profiles.ts'
import { activeSettingsSection, type SettingsSection } from '../../shared/settings-screens.ts'
import type { Settings } from '../../shared/settings.ts'
import type { UpdateState } from '../../shared/types.ts'
import { useExtensions } from '../useExtensions.ts'
import { AboutScreen } from './about/AboutScreen.tsx'
import { Accounts } from './accounts/Accounts.tsx'
import { AccountsScreen } from './agents/AccountsScreen.tsx'
import { AlertsScreen } from './agents/AlertsScreen.tsx'
import { ConnectScreen } from './agents/ConnectScreen.tsx'
import { FilesScreen } from './agents/FilesScreen.tsx'
import { PermissionsScreen } from './agents/PermissionsScreen.tsx'
import { ProjectsScreen } from './agents/projects/ProjectsScreen.tsx'
import { AppearanceScreen } from './browser/AppearanceScreen.tsx'
import { ExtensionsSection } from './browser/ExtensionsSection.tsx'
import { StartScreen } from './browser/StartScreen.tsx'
import { BookmarksSection } from './library/BookmarksSection.tsx'
import { DownloadsSection } from './library/DownloadsSection.tsx'
import { HistorySection } from './library/HistorySection.tsx'
import { AdBlockScreen } from './privacy/AdBlockScreen.tsx'
import { ClearDataScreen } from './privacy/ClearDataScreen.tsx'
import { SitePermissionsScreen } from './privacy/SitePermissionsScreen.tsx'
import { ProfilesSection } from './profiles/ProfilesSection.tsx'
import { SettingsMenu, type SettingsCounts } from './SettingsMenu.tsx'
import { useSettingsTitles } from './titles.ts'

interface Props {
  /** Behind another tab: it stays as it was left, with what was typed. */
  hidden: boolean
  section: SettingsSection
  /** See `SettingsTab`. */
  asked: number
  settings: Settings
  accountsOpen: boolean
  accountsReadable: boolean
  accountsNeedKeyring: boolean
  accountsExposed: boolean
  logins: LoginInfo[]
  sites: SiteInfo[]
  siteRules: SiteRule[]
  certificateExceptions: string[]
  agentPermissions: AgentPermission[]
  /** An account an agent asked for: shown first, whatever was open. */
  draft: LoginForm | null
  agents: AgentState[]
  historyVersion: number
  bookmarkItems: BookmarkItem[]
  downloadsVersion: number
  downloadsSummary: DownloadsSummary
  extensionsVersion: number
  profile: ProfileSummary
  profiles: ProfileSummary[]
  projectRulesVersion: number
  update: UpdateState
}

/** Screens with forms: what was half typed on them stays while another one is looked at. */
const KEPT: readonly SettingsSection[] = ['accounts', 'profiles']

/** The control center: one menu, and one subject on each screen. */
export function SettingsScreen(props: Props) {
  const { hidden, settings, logins, agents, profiles, downloadsSummary } = props
  const current = activeSettingsSection(props.section)
  const titles = useSettingsTitles()
  const extensions = useExtensions(props.extensionsVersion, EXTENSIONS_ENABLED)
  const screens: Record<SettingsSection, () => ReactNode> = {
    'agents/projects': () => (
      <ProjectsScreen profiles={profiles} version={props.projectRulesVersion} isShown={!hidden} />
    ),
    'agents/accounts': () => <AccountsScreen settings={settings} />,
    'agents/files': () => <FilesScreen settings={settings} />,
    'agents/permissions': () => (
      <PermissionsScreen
        permissions={props.agentPermissions}
        logins={logins}
        settings={settings}
        isOpen={props.accountsOpen}
        isReadable={props.accountsReadable}
        needsKeyring={props.accountsNeedKeyring}
      />
    ),
    'agents/alerts': () => <AlertsScreen settings={settings} />,
    'agents/connect': () => <ConnectScreen agents={agents} />,
    accounts: () => (
      <Accounts
        isOpen={props.accountsOpen}
        isReadable={props.accountsReadable}
        needsKeyring={props.accountsNeedKeyring}
        isExposed={props.accountsExposed}
        logins={logins}
        sites={props.sites}
        draft={props.draft}
        permissions={props.agentPermissions}
        level={settings.agentAccounts}
      />
    ),
    'library/bookmarks': () => <BookmarksSection items={props.bookmarkItems} />,
    'library/history': () => <HistorySection version={props.historyVersion} />,
    'library/downloads': () => (
      <DownloadsSection
        settings={settings}
        version={props.downloadsVersion}
        summary={downloadsSummary}
        active={!hidden}
      />
    ),
    profiles: () => (
      <ProfilesSection
        currentProfile={props.profile}
        profiles={profiles}
        isShown={current === 'profiles'}
        isTabHidden={hidden}
      />
    ),
    'browser/appearance': () => <AppearanceScreen settings={settings} />,
    'browser/start': () => <StartScreen settings={settings} />,
    'browser/extensions': () => <ExtensionsSection extensions={extensions} />,
    'privacy/ad-blocking': () => <AdBlockScreen settings={settings} />,
    'privacy/site-permissions': () => (
      <SitePermissionsScreen
        rules={props.siteRules}
        certificates={props.certificateExceptions}
        permissions={props.agentPermissions}
        settings={settings}
        isOpen={props.accountsOpen}
        isReadable={props.accountsReadable}
      />
    ),
    'privacy/clear-data': () => <ClearDataScreen />,
    about: () => <AboutScreen settings={settings} update={props.update} />,
  }
  const counts: SettingsCounts = {
    agents: agents.filter((agent) => agent.connected).length,
    accounts: logins.length,
    profiles: profiles.length,
    'library/downloads': downloadsSummary.active,
    'browser/extensions': extensions?.filter((item) => item.enabled).length ?? 0,
  }
  return (
    <div className="settings" hidden={hidden}>
      <SettingsMenu current={current} asked={props.asked} counts={counts} />
      {!KEPT.includes(current) && <main key={current}>{screens[current]()}</main>}
      {KEPT.map((section) => (
        <main key={section} hidden={current !== section}>
          {screens[section]()}
        </main>
      ))}
      <span className="sr-only" role="status">
        {titles.screens[current]}
      </span>
    </div>
  )
}
