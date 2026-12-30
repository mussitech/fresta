import type { AgentState } from '../shared/agents.ts'
import { colorOf, statusOf } from './agent-status.ts'
import { useText } from './text.ts'

/** Who an agent is, the same everywhere: first the name of the session, when it has one. */
export function AgentIdentity({ agent }: { agent: AgentState }) {
  const { name, project, session } = agent
  return (
    <>
      <span className="face">{name.charAt(0)}</span>
      <span className="who">
        <strong>{session ?? name}</strong>
        <small>{session === null ? project : `${name} · ${project}`}</small>
      </span>
    </>
  )
}

/** An agent as a line of a card. */
export function AgentRow({ agent }: { agent: AgentState }) {
  const texts = useText()
  return (
    <li className="setting" style={colorOf(agent)}>
      <AgentIdentity agent={agent} />
      <span className="presence">{statusOf(agent, 0, texts)}</span>
    </li>
  )
}
