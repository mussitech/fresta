import { colorOf } from './agent-status.ts'
import { isAgentPrompt } from '../shared/logins.ts'
import { AgentPanel } from './AgentPanel.tsx'
import { AddressBar } from './AddressBar.tsx'
import { LoginBar } from './LoginBar.tsx'
import { NewTab } from './NewTab.tsx'
import { PrivateTab } from './PrivateTab.tsx'
import { PermissionBar } from './PermissionBar.tsx'
import { SettingsScreen } from './SettingsScreen.tsx'
import { TabStrip } from './TabStrip.tsx'
import { useFollowAgents } from './useFollowAgents.ts'
import type { BrowserState } from '../shared/types.ts'
import { useText } from './text.ts'

export function App({ state }: { state: BrowserState }) {
  const { page } = useText()
  useFollowAgents(state)
  const { settingsTab } = state
  const activeId = settingsTab?.active ? null : state.activeId
  const active = state.tabs.find((tab) => tab.id === activeId)
  const watched = state.agents.find((agent) => agent.id === active?.agentId)
  return (
    <div className={state.panelOpen ? 'with-panel' : ''}>
      <header className="toolbar">
        <TabStrip
          tabs={state.tabs}
          agents={state.agents}
          activeId={activeId}
          settings={settingsTab}
        />
        {state.prompt ? (
          <PermissionBar key={state.prompt.id} prompt={state.prompt} />
        ) : state.loginPrompt && !isAgentPrompt(state.loginPrompt) ? (
          <LoginBar key={state.loginPrompt.id} prompt={state.loginPrompt} />
        ) : (
          <AddressBar
            key={active?.id ?? 'settings'}
            tab={active}
            tabs={state.tabs}
            agents={state.agents}
            panelOpen={state.panelOpen}
            settings={settingsTab?.active ? settingsTab.section : null}
            bookmarksVersion={state.bookmarksVersion}
          />
        )}
      </header>
      {watched && (
        <div
          className={watched.doing === null ? 'agent-frame' : 'agent-frame live'}
          style={colorOf(watched)}
        />
      )}
      {settingsTab && (
        <SettingsScreen
          hidden={!settingsTab.active}
          sites={state.sites}
          section={settingsTab.section}
          settings={state.settings}
          accountsOpen={state.accountsOpen}
          logins={state.logins}
          draft={state.loginDraft}
          historyVersion={state.historyVersion}
          bookmarksVersion={state.bookmarksVersion}
          agents={state.agents}
          update={state.update}
        />
      )}
      {active?.error ? (
        <main className="screen">
          <h1>{page.failed}</h1>
          <p>{active.error}</p>
          <button className="primary" onClick={() => void window.browser.run({ type: 'reload' })}>
            {page.retry}
          </button>
        </main>
      ) : (
        active?.url === '' &&
        (active.isPrivate ? (
          <PrivateTab key={active.id} />
        ) : (
          <NewTab
            key={active.id}
            agents={state.agents}
            tabs={state.tabs}
            panelOpen={state.panelOpen}
            bookmarksVersion={state.bookmarksVersion}
          />
        ))
      )}
      {state.panelOpen && (
        <AgentPanel agents={state.agents} tabs={state.tabs} activeId={activeId} />
      )}
    </div>
  )
}
