import type { ReactNode } from 'react'
import type { AgentState } from '../../shared/agents.ts'
import type { BookmarkItem } from '../../shared/bookmarks.ts'
import type { DownloadsSummary } from '../../shared/downloads.ts'
import { EXTENSIONS_ENABLED } from '../../shared/extensions.ts'
import type { AgentPermission, LoginForm, LoginInfo, SiteInfo } from '../../shared/logins.ts'
import type { ProfileSummary } from '../../shared/profiles.ts'
import {
  activeSettingsSection,
  VISIBLE_SETTINGS_SECTIONS,
  type Settings,
  type SettingsSection,
} from '../../shared/settings.ts'
import { BookmarksSection } from './library/BookmarksSection.tsx'
import { DownloadsSection } from './library/DownloadsSection.tsx'
import { ExtensionsSection } from './browser/ExtensionsSection.tsx'
import { HistorySection } from './library/HistorySection.tsx'
import { Accounts } from './accounts/Accounts.tsx'
import { AgentsSection } from '../AgentsSection.tsx'
import {
  BOOKMARK,
  CLOCK,
  DOWNLOAD,
  GLOBE,
  INFO,
  KEY,
  ORBIT,
  PUZZLE,
  SHIELD,
  USERS,
} from '../icons.tsx'
import { About, Browsing, Privacy } from '../Preferences.tsx'
import { ProfilesSection } from './profiles/ProfilesSection.tsx'
import type { SiteRule } from '../../shared/permissions.ts'
import { useText } from '../text.ts'
import type { UpdateState } from '../../shared/types.ts'
import { useExtensions } from '../useExtensions.ts'

interface Props {
  /** Behind another tab: it stays as it was left, with what was typed. */
  hidden: boolean
  section: SettingsSection
  settings: Settings
  accountsOpen: boolean
  accountsReadable: boolean
  logins: LoginInfo[]
  sites: SiteInfo[]
  siteRules: SiteRule[]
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
  update: UpdateState
}

/** What each part of the menu answers for, in its order. */
const GROUPS = ['access', 'library', 'browser'] as const

interface Area {
  group: (typeof GROUPS)[number]
  title: string
  icon: ReactNode
  count?: number
  show: () => ReactNode
}

/** The control center. A new area needs its name in `SETTINGS_SECTIONS` and an entry here. */
export function SettingsScreen({
  hidden,
  section,
  siteRules,
  agentPermissions,
  settings,
  accountsOpen,
  accountsReadable,
  logins,
  sites,
  draft,
  agents,
  historyVersion,
  bookmarkItems,
  downloadsVersion,
  downloadsSummary,
  extensionsVersion,
  profile,
  profiles,
  update,
}: Props) {
  const { common, settings: words } = useText()
  const resolvedSection = activeSettingsSection(section)
  const extensions = useExtensions(extensionsVersion, EXTENSIONS_ENABLED)
  const enabledExtensions = extensions?.filter((item) => item.enabled).length ?? 0
  const areas: Record<SettingsSection, Area> = {
    accounts: {
      group: 'access',
      title: common.accounts,
      icon: KEY,
      count: logins.length,
      show: () => (
        <Accounts
          isOpen={accountsOpen}
          logins={logins}
          sites={sites}
          draft={draft}
          permissions={agentPermissions}
          level={settings.agentAccounts}
        />
      ),
    },
    agents: {
      group: 'access',
      title: common.agents,
      icon: ORBIT,
      count: agents.filter((agent) => agent.connected).length,
      show: () => (
        <AgentsSection
          agents={agents}
          settings={settings}
          permissions={agentPermissions}
          isVaultOpen={accountsOpen}
          isVaultReadable={accountsReadable}
        />
      ),
    },
    bookmarks: {
      group: 'library',
      title: common.bookmarks,
      icon: BOOKMARK,
      show: () => <BookmarksSection items={bookmarkItems} />,
    },
    history: {
      group: 'library',
      title: common.history,
      icon: CLOCK,
      show: () => <HistorySection version={historyVersion} />,
    },
    downloads: {
      group: 'library',
      title: common.downloads,
      icon: DOWNLOAD,
      count: downloadsSummary.active,
      show: () => (
        <DownloadsSection version={downloadsVersion} summary={downloadsSummary} active={!hidden} />
      ),
    },
    profiles: {
      group: 'browser',
      title: common.profiles,
      icon: USERS,
      count: profiles.length,
      show: () => <ProfilesSection currentProfile={profile} profiles={profiles} />,
    },
    browsing: {
      group: 'browser',
      title: words.browsing,
      icon: GLOBE,
      show: () => <Browsing settings={settings} />,
    },
    extensions: {
      group: 'browser',
      title: common.extensions,
      icon: PUZZLE,
      count: enabledExtensions,
      show: () => <ExtensionsSection extensions={extensions} />,
    },
    privacy: {
      group: 'browser',
      title: words.privacy,
      icon: SHIELD,
      show: () => <Privacy rules={siteRules} settings={settings} />,
    },
    about: {
      group: 'browser',
      title: words.about,
      icon: INFO,
      show: () => <About settings={settings} update={update} />,
    },
  }
  return (
    <div className="settings" hidden={hidden}>
      <nav aria-label={common.settings}>
        {GROUPS.map((group) => (
          <section key={group} aria-label={words.groups[group]}>
            <h2 className="group-label">{words.groups[group]}</h2>
            {VISIBLE_SETTINGS_SECTIONS.filter((id) => areas[id].group === group).map((id) => {
              const { title, icon, count = 0 } = areas[id]
              return (
                <button
                  key={id}
                  type="button"
                  title={title}
                  aria-label={title}
                  aria-current={id === resolvedSection ? 'page' : undefined}
                  onClick={() => void window.browser.run({ type: 'open-settings', section: id })}
                >
                  <span className="app-icon">{icon}</span>
                  <span className="label">{title}</span>
                  {count > 0 && <span className="count">{count}</span>}
                </button>
              )
            })}
          </section>
        ))}
      </nav>
      {resolvedSection !== 'accounts' && (
        <main key={resolvedSection}>{areas[resolvedSection].show()}</main>
      )}
      {/* Always there: a form half filled in must survive a look at another section. */}
      <main key="accounts" hidden={resolvedSection !== 'accounts'}>
        {areas.accounts.show()}
      </main>
    </div>
  )
}
