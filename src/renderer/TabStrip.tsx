import { useRef, useState } from 'react'
import type { AgentState } from '../shared/agents.ts'
import { groupTabs } from '../shared/tab-order.ts'
import type { SettingsTab, TabState } from '../shared/types.ts'
import { colorOf, statusOf, titleOf } from './agent-status.ts'
import { CLOSE, MASK, PLUS, SLIDERS } from './icons.tsx'
import { Initials } from './Monogram.tsx'
import { SiteIcon } from './SiteIcon.tsx'
import { useText } from './text.ts'

function Tab({ tab, active, busy }: { tab: TabState; active: boolean; busy: boolean }) {
  const { toolbar: words } = useText()
  const { run } = window.browser
  return (
    <div className={`tab${active ? ' active' : ''}${tab.isPrivate ? ' private' : ''}`}>
      <button
        className="tab-title"
        aria-current={active}
        title={tab.account === null ? tab.title : words.tabAs(tab.title, tab.account)}
        onClick={() => void run({ type: 'select-tab', id: tab.id })}
      >
        {tab.isPrivate && tab.icon === 0 && !tab.loading ? (
          MASK
        ) : tab.account === null ? (
          <SiteIcon tab={tab} busy={tab.loading || busy} />
        ) : (
          <Initials account={tab.account} live={tab.loading || busy} />
        )}
        <span className="label">{tab.title}</span>
      </button>
      <button
        className="icon small"
        aria-label={words.closeTab(tab.title)}
        onClick={() => void run({ type: 'close-tab', id: tab.id })}
      >
        {CLOSE}
      </button>
    </div>
  )
}

/** The browser's own tab: an icon instead of a dot tells it from any page. */
function Settings({ active }: { active: boolean }) {
  const { common, toolbar: words } = useText()
  const { run } = window.browser
  return (
    <div className={active ? 'tab own active' : 'tab own'}>
      <button
        className="tab-title"
        aria-current={active}
        title={common.settings}
        onClick={() => void run({ type: 'open-settings' })}
      >
        {SLIDERS}
        <span className="label">{common.settings}</span>
      </button>
      <button
        className="icon small"
        aria-label={words.closeTab(common.settings)}
        onClick={() => void run({ type: 'close-settings' })}
      >
        {CLOSE}
      </button>
    </div>
  )
}

interface Props {
  tabs: TabState[]
  agents: AgentState[]
  activeId: number | null
  settings: SettingsTab | null
}

/** All the tabs of one agent, side by side. Folded, only the one on screen stays visible. */
function TabGroup({
  agent,
  tabs,
  activeId,
}: Omit<Props, 'agents' | 'settings'> & { agent: AgentState }) {
  const texts = useText()
  const [folded, setFolded] = useState(false)
  const shown = folded ? tabs.filter((tab) => tab.id === activeId) : tabs
  const working = agent.connected && agent.doing !== null
  return (
    <div className="tab-group" role="group" aria-label={titleOf(agent)} style={colorOf(agent)}>
      <button
        className="group-name"
        aria-expanded={!folded}
        title={`${titleOf(agent)}: ${statusOf(agent, tabs.length, texts)}`}
        onClick={() => {
          setFolded(!folded)
        }}
      >
        <span className="label">{titleOf(agent)}</span>
        {folded && <span className="count">{tabs.length}</span>}
      </button>
      {shown.map((tab) => (
        <Tab key={tab.id} tab={tab} active={tab.id === activeId} busy={working} />
      ))}
    </div>
  )
}

/** How long the button is held before it offers the other kind of tab. */
const HOLD = 450

function NewTabButton() {
  const { common, toolbar } = useText()
  const { run } = window.browser
  const timer = useRef(0)
  const held = useRef(false)
  const offer = (button: HTMLElement): void => {
    window.clearTimeout(timer.current)
    const { left, bottom } = button.getBoundingClientRect()
    void run({ type: 'open-tab-menu', x: left, y: bottom + 6 })
  }
  const letGo = (): void => {
    window.clearTimeout(timer.current)
  }
  return (
    <button
      className="icon"
      aria-label={common.newTab}
      aria-haspopup="menu"
      title={toolbar.newTabHint}
      onPointerDown={({ button, currentTarget }) => {
        held.current = false
        if (button !== 0) return
        timer.current = window.setTimeout(() => {
          held.current = true
          offer(currentTarget)
        }, HOLD)
      }}
      onPointerUp={letGo}
      onPointerLeave={letGo}
      onContextMenu={({ currentTarget }) => {
        offer(currentTarget)
      }}
      onClick={({ detail }) => {
        // Letting go after holding is not a click; the keyboard (detail 0) never holds.
        if (detail === 0 || !held.current) void run({ type: 'new-tab' })
      }}
    >
      {PLUS}
    </button>
  )
}

export function TabStrip({ tabs, agents, activeId, settings }: Props) {
  const { toolbar } = useText()
  return (
    <nav
      className="tabs"
      aria-label={toolbar.tabs}
      onClick={(event) => {
        // A mouse click leaves no focus behind; the keyboard (detail 0) keeps it.
        if (event.detail > 0 && document.activeElement instanceof HTMLElement)
          document.activeElement.blur()
      }}
    >
      {groupTabs(tabs).map((group) => {
        const [tab] = group
        const agent = agents.find((candidate) => candidate.id === tab.agentId)
        if (!agent) return <Tab key={tab.id} tab={tab} active={tab.id === activeId} busy={false} />
        return <TabGroup key={agent.id} agent={agent} tabs={group} activeId={activeId} />
      })}
      {settings && <Settings active={settings.active} />}
      <NewTabButton />
    </nav>
  )
}
