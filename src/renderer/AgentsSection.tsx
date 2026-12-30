import type { AgentState } from '../shared/agents.ts'
import type { AgentAccounts, Settings } from '../shared/settings.ts'
import { colorOf, statusOf } from './agent-status.ts'
import { ConnectAgents } from './ConnectAgents.tsx'
import { KEY } from './icons.tsx'
import { Segments } from './Segments.tsx'

const ACCESS: readonly { value: AgentAccounts; text: string }[] = [
  { value: 'ask', text: 'Ask me first' },
  { value: 'allow', text: 'Always allow' },
]
const MEANING: Record<AgentAccounts, string> = {
  ask: 'An agent waits for your OK the first time it uses each one',
  allow: 'Every connected agent can sign in with all of them',
}

/** Whether agents stop to ask; the only way for one that works with nobody around. */
function Access({ settings }: { settings: Settings }) {
  const { agentAccounts } = settings
  return (
    <section className="card">
      <div className="setting">
        <span className="app-icon">{KEY}</span>
        <span>
          Saved accounts
          <small>{MEANING[agentAccounts]}</small>
        </span>
        <Segments
          label="Saved accounts"
          name="agent-accounts"
          options={ACCESS}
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
  const connected = agents.filter((agent) => agent.connected)
  return (
    <>
      <header>
        <h1>Agents</h1>
        <p>They use this browser in the background, and open it when it is closed.</p>
      </header>
      {connected.length > 0 && (
        <section className="card" aria-label="Here now">
          {connected.map((agent) => (
            <div key={agent.id} className="setting" style={colorOf(agent)}>
              <span className="face">{agent.name.charAt(0)}</span>
              <span>
                {agent.name}
                <small>{agent.project}</small>
              </span>
              <span className="presence">{statusOf(agent, 0)}</span>
            </div>
          ))}
        </section>
      )}
      <Access settings={settings} />
      <ConnectAgents />
    </>
  )
}
