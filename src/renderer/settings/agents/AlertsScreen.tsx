import { useId } from 'react'
import {
  AGENT_ATTENTION_MODES,
  type AgentAttentionMode,
  type Settings,
} from '../../../shared/settings.ts'
import { BELL, VOLUME, VOLUME_OFF } from '../../icons.tsx'
import { Segments } from '../../Segments.tsx'
import { useText } from '../../text.ts'

const ATTENTION_MODES: readonly AgentAttentionMode[] = AGENT_ATTENTION_MODES

/** How Fresta gets the person's attention when an agent needs input or approval. */
export function AlertsScreen({ settings }: { settings: Settings }) {
  const { agents: words, settings: titles } = useText()
  const attentionHintId = useId()
  const soundHintId = useId()
  const { agentAttention, agentAlertSound } = settings
  const isQuiet = agentAttention === 'quiet'
  return (
    <>
      <header>
        <h1>{titles.alerts}</h1>
        <p>{words.alertsIntro}</p>
      </header>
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
    </>
  )
}
