import type { AgentState } from '../../../shared/agents.ts'
import { AgentRow } from '../../AgentRow.tsx'
import { ConnectAgents } from '../../ConnectAgents.tsx'
import { useText } from '../../text.ts'

/** The agents here now, and the programs on this computer that can be connected. */
export function ConnectScreen({ agents }: { agents: AgentState[] }) {
  const { agents: words, settings: titles } = useText()
  const connected = agents.filter((agent) => agent.connected)
  return (
    <>
      <header>
        <h1>{titles.connect}</h1>
        <p>{words.intro}</p>
      </header>
      {connected.length > 0 && (
        <ul className="card" aria-label={words.hereNow}>
          {connected.map((agent) => (
            <AgentRow key={agent.id} agent={agent} />
          ))}
        </ul>
      )}
      <ConnectAgents />
    </>
  )
}
