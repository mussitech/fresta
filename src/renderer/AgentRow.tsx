import type { AgentState } from '../shared/agents.ts'
import { colorOf, placeOf, statusOf, titleOf } from './agent-status.ts'
import { Glyphs } from './Glyphs.tsx'
import { useText } from './text.ts'

/** Who an agent is, the same everywhere: first the name of the session, when it has one. */
export function AgentIdentity({ agent }: { agent: AgentState }) {
  const title = titleOf(agent)
  return (
    <>
      <span className="face">
        <Glyphs text={title.charAt(0)} />
      </span>
      <span className="who">
        <strong className="label">{title}</strong>
        <small className="label">{placeOf(agent)}</small>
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
