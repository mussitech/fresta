import type { ReactNode } from 'react'
import type { AgentState } from '../shared/agents.ts'
import type { LoginForm, LoginInfo, SiteInfo } from '../shared/logins.ts'
import { SETTINGS_SECTIONS, type Settings, type SettingsSection } from '../shared/settings.ts'
import { BookmarksSection } from './BookmarksSection.tsx'
import { HistorySection } from './HistorySection.tsx'
import { Accounts } from './Accounts.tsx'
import { AgentsSection } from './AgentsSection.tsx'
import { CLOCK, GLOBE, INFO, KEY, ORBIT, SHIELD, STAR } from './icons.tsx'
import { About, Browsing, Privacy } from './Preferences.tsx'

interface Props {
  /** Behind another tab: it stays as it was left, with what was typed. */
  hidden: boolean
  section: SettingsSection
  settings: Settings
  accountsOpen: boolean
  logins: LoginInfo[]
  sites: SiteInfo[]
  /** An account an agent asked for: shown first, whatever was open. */
  draft: LoginForm | null
  agents: AgentState[]
  historyVersion: number
  bookmarksVersion: number
}

interface Area {
  title: string
  icon: ReactNode
  count?: number
  show: () => ReactNode
}

/** The control center. A new area needs its name in `SETTINGS_SECTIONS` and an entry here. */
export function SettingsScreen({
  hidden,
  section,
  settings,
  accountsOpen,
  logins,
  sites,
  draft,
  agents,
  historyVersion,
  bookmarksVersion,
}: Props) {
  const areas: Record<SettingsSection, Area> = {
    accounts: {
      title: 'Accounts',
      icon: KEY,
      count: logins.length,
      show: () => <Accounts isOpen={accountsOpen} logins={logins} sites={sites} draft={draft} />,
    },
    agents: {
      title: 'Agents',
      icon: ORBIT,
      count: agents.filter((agent) => agent.connected).length,
      show: () => <AgentsSection agents={agents} settings={settings} />,
    },
    bookmarks: {
      title: 'Bookmarks',
      icon: STAR,
      show: () => <BookmarksSection version={bookmarksVersion} />,
    },
    history: {
      title: 'History',
      icon: CLOCK,
      show: () => <HistorySection version={historyVersion} />,
    },
    browsing: { title: 'Browsing', icon: GLOBE, show: () => <Browsing settings={settings} /> },
    privacy: { title: 'Privacy', icon: SHIELD, show: () => <Privacy /> },
    about: { title: 'About', icon: INFO, show: () => <About /> },
  }
  return (
    <div className="settings" hidden={hidden}>
      <nav aria-label="Settings">
        {SETTINGS_SECTIONS.map((id) => {
          const { title, icon, count = 0 } = areas[id]
          return (
            <button
              key={id}
              title={title}
              aria-current={id === section ? 'page' : undefined}
              onClick={() => void window.browser.run({ type: 'open-settings', section: id })}
            >
              {icon}
              <span>{title}</span>
              {count > 0 && <span className="count">{count}</span>}
            </button>
          )
        })}
      </nav>
      {section !== 'accounts' && <main key={section}>{areas[section].show()}</main>}
      {/* Always there: a form half filled in must survive a look at another section. */}
      <main key="accounts" hidden={section !== 'accounts'}>
        {areas.accounts.show()}
      </main>
    </div>
  )
}
