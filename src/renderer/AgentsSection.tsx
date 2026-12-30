import type { AgentState } from '../shared/agents.ts'
import type { AgentAccounts, Settings } from '../shared/settings.ts'
import { AgentRow } from './AgentRow.tsx'
import { ConnectAgents } from './ConnectAgents.tsx'
import { KEY } from './icons.tsx'
import { Segments } from './Segments.tsx'
import { useText } from './text.ts'

const ACCESS: readonly AgentAccounts[] = ['ask', 'allow']

/** Whether agents stop to ask; the only way for one that works with nobody around. */
function Access({ settings }: { settings: Settings }) {
  const { agents: words } = useText()
  const { agentAccounts } = settings
  return (
    <section className="card">
      <div className="setting">
        <span className="app-icon">{KEY}</span>
        <span>
          {words.savedAccounts}
          <small>{words.meaning[agentAccounts]}</small>
        </span>
        <Segments
          label={words.savedAccounts}
          name="agent-accounts"
          options={ACCESS.map((value) => ({ value, text: words.access[value] }))}
          value={agentAccounts}
          onPick={(value) => {
            void window.browser.run({
              type: 'save-settings',
              settings: { ...settings, agentAccounts: value },
            })
          }}
        />
      </div>
    </section>
  )
}

export function AgentsSection({ agents, settings }: { agents: AgentState[]; settings: Settings }) {
  const { agents: words, common } = useText()
  const connected = agents.filter((agent) => agent.connected)
  return (
    <>
      <header>
        <h1>{common.agents}</h1>
        <p>{words.intro}</p>
      </header>
      {connected.length > 0 && (
        <ul className="card" aria-label={words.hereNow}>
          {connected.map((agent) => (
            <AgentRow key={agent.id} agent={agent} />
          ))}
        </ul>
      )}
      <Access settings={settings} />
      <ConnectAgents />
    </>
  )
}
