import { useId } from 'react'
import type { AgentState } from '../shared/agents.ts'
import {
  AGENT_ATTENTION_MODES,
  type AgentAccounts,
  type AgentAttentionMode,
  type Settings,
} from '../shared/settings.ts'
import { AgentRow } from './AgentRow.tsx'
import { ConnectAgents } from './ConnectAgents.tsx'
import { BELL, KEY, VOLUME, VOLUME_OFF } from './icons.tsx'
import { Segments } from './Segments.tsx'
import { useText } from './text.ts'

const ACCESS: readonly AgentAccounts[] = ['ask', 'allow']
const ATTENTION_MODES: readonly AgentAttentionMode[] = AGENT_ATTENTION_MODES

/** How Fresta gets the person's attention when an agent needs input or approval. */
function Attention({ settings }: { settings: Settings }) {
  const { agents: words } = useText()
  const attentionHintId = useId()
  const soundHintId = useId()
  const { agentAttention, agentAlertSound } = settings
  const isQuiet = agentAttention === 'quiet'
  return (
    <section className="card" data-agent-attention-settings="">
      <div className="setting setting-attention">
        <span className="app-icon">{BELL}</span>
        <span>
          {words.attention}
          <small id={attentionHintId}>{words.attentionMeaning[agentAttention]}</small>
        </span>
        <Segments
          label={words.attention}
          describedBy={attentionHintId}
          name="agent-attention"
          options={ATTENTION_MODES.map((value) => ({
            value,
            text: words.attentionModes[value],
          }))}
          value={agentAttention}
          onPick={(mode) => {
            void window.browser.run({ type: 'set-agent-attention', mode })
          }}
        />
      </div>
      <div className={isQuiet ? 'setting setting-disabled' : 'setting'}>
        <span className="app-icon">{isQuiet || !agentAlertSound ? VOLUME_OFF : VOLUME}</span>
        <span>
          {words.alertSound}
          <small id={soundHintId}>
            {isQuiet ? words.alertSoundQuietHint : words.alertSoundHint}
          </small>
        </span>
        <button
          type="button"
          role="switch"
          className="setting-switch"
          aria-checked={isQuiet ? false : agentAlertSound}
          aria-label={words.alertSound}
          aria-describedby={soundHintId}
          disabled={isQuiet}
          onClick={() => {
            void window.browser.run({
              type: 'set-agent-alert-sound',
              enabled: !agentAlertSound,
            })
          }}
        >
          <span className="setting-switch-thumb" aria-hidden="true" />
        </button>
      </div>
    </section>
  )
}

/** Whether agents stop to ask; the only way for one that works with nobody around. */
function Access({ settings }: { settings: Settings }) {
  const { agents: words } = useText()
  const accessHintId = useId()
  const { agentAccounts } = settings
  return (
    <section className="card">
      <div className="setting">
        <span className="app-icon">{KEY}</span>
        <span>
          {words.savedAccounts}
          <small id={accessHintId}>{words.meaning[agentAccounts]}</small>
        </span>
        <Segments
          label={words.savedAccounts}
          describedBy={accessHintId}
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
      <Attention settings={settings} />
      <Access settings={settings} />
      <ConnectAgents />
    </>
  )
}
