import type { ReactNode } from 'react'
import type { AgentState } from '../shared/agents.ts'
import type { LoginForm, LoginInfo, SiteInfo } from '../shared/logins.ts'
import { SETTINGS_SECTIONS, type Settings, type SettingsSection } from '../shared/settings.ts'
import { BookmarksSection } from './BookmarksSection.tsx'
import { HistorySection } from './HistorySection.tsx'
import { Accounts } from './Accounts.tsx'
import { colorOf, statusOf } from './agent-status.ts'
import { ConnectAgents } from './ConnectAgents.tsx'
import { CLOCK, GLOBE, INFO, KEY, ORBIT, SHIELD, STAR } from './icons.tsx'
import { About, AgentAccess, Browsing, Privacy } from './Preferences.tsx'

function AgentsSection({ agents, settings }: { agents: AgentState[]; settings: Settings }) {
  const connected = agents.filter((agent) => agent.connected)
  return (
    <>
      <header>
        <h1>Agents</h1>
        <p>The programs that can use this browser.</p>
      </header>
      {connected.length > 0 && (
        <section className="card">
          {connected.map((agent) => (
            <div key={agent.id} className="setting" style={colorOf(agent)}>
              <span className="face">{agent.name.charAt(0)}</span>
              <span>
                {agent.name}
                <small>{agent.project}</small>
              </span>
              <span className="value">{statusOf(agent, 0)}</span>
            </div>
          ))}
        </section>
      )}
      <AgentAccess settings={settings} />
      <ConnectAgents />
    </>
  )
}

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
