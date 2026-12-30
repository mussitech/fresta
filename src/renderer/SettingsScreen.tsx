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

/** What each part of the menu answers for, in its order. */
const GROUPS = ['Access', 'Library', 'Browser'] as const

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
      group: 'Access',
      title: 'Accounts',
      icon: KEY,
      count: logins.length,
      show: () => <Accounts isOpen={accountsOpen} logins={logins} sites={sites} draft={draft} />,
    },
    agents: {
      group: 'Access',
      title: 'Agents',
      icon: ORBIT,
      count: agents.filter((agent) => agent.connected).length,
      show: () => <AgentsSection agents={agents} settings={settings} />,
    },
    bookmarks: {
      group: 'Library',
      title: 'Bookmarks',
      icon: STAR,
      show: () => <BookmarksSection version={bookmarksVersion} />,
    },
    history: {
      group: 'Library',
      title: 'History',
      icon: CLOCK,
      show: () => <HistorySection version={historyVersion} />,
    },
    browsing: {
      group: 'Browser',
      title: 'Browsing',
      icon: GLOBE,
      show: () => <Browsing settings={settings} />,
    },
    privacy: { group: 'Browser', title: 'Privacy', icon: SHIELD, show: () => <Privacy /> },
    about: { group: 'Browser', title: 'About', icon: INFO, show: () => <About /> },
  }
  return (
    <div className="settings" hidden={hidden}>
      <nav aria-label="Settings">
        {GROUPS.map((group) => (
          <section key={group} aria-label={group}>
            <h2 className="group-label">{group}</h2>
            {SETTINGS_SECTIONS.filter((id) => areas[id].group === group).map((id) => {
              const { title, icon, count = 0 } = areas[id]
              return (
                <button
                  key={id}
                  title={title}
                  aria-current={id === section ? 'page' : undefined}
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
      {section !== 'accounts' && <main key={section}>{areas[section].show()}</main>}
      {/* Always there: a form half filled in must survive a look at another section. */}
      <main key="accounts" hidden={section !== 'accounts'}>
        {areas.accounts.show()}
      </main>
    </div>
  )
}
