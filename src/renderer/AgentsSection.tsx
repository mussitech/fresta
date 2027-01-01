import { useId } from 'react'
import type { AgentState } from '../shared/agents.ts'
import {
  AGENT_ACCOUNT_LEVELS,
  AGENT_ATTENTION_MODES,
  AGENT_UPLOAD_LEVELS,
  type AgentAttentionMode,
  type Settings,
} from '../shared/settings.ts'
import { isFileAction, type AgentPermission } from '../shared/logins.ts'
import { Grants } from './AccountForm.tsx'
import { AgentRow } from './AgentRow.tsx'
import { ConnectAgents } from './ConnectAgents.tsx'
import { BELL, DOWNLOAD, FILE, KEY, VOLUME, VOLUME_OFF } from './icons.tsx'
import { Segments } from './Segments.tsx'
import { useText } from './text.ts'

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

/** What agents stop to ask; the only way for one that works with nobody around. */
function Access({ settings }: { settings: Settings }) {
  const { agents: words } = useText()
  const accessHintId = useId()
  const { agentAccounts } = settings
  return (
    <section className="card">
      <div className="setting setting-attention">
        <span className="app-icon">{KEY}</span>
        <span>
          {words.savedAccounts}
          <small id={accessHintId}>{words.meaning[agentAccounts]}</small>
        </span>
        <Segments
          label={words.savedAccounts}
          describedBy={accessHintId}
          name="agent-accounts"
          options={AGENT_ACCOUNT_LEVELS.map((value) => ({ value, text: words.access[value] }))}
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

/** Whether agents ask before files leave or arrive, and the sites where they no longer do. */
function Files({ settings, permissions }: Pick<Props, 'settings' | 'permissions'>) {
  const { agents: words } = useText()
  const hintId = useId()
  const given = permissions.filter(({ action }) => isFileAction(action))
  const rows = [
    { kind: 'upload', key: 'agentUploads', icon: FILE },
    { kind: 'download', key: 'agentDownloads', icon: DOWNLOAD },
  ] as const
  return (
    <section className="card">
      {rows.map(({ kind, key, icon }) => (
        <div key={kind} className="setting setting-attention">
          <span className="app-icon">{icon}</span>
          <span>
            {words.files[kind].name}
            <small id={`${hintId}-${kind}`}>{words.files[kind].meaning[settings[key]]}</small>
          </span>
          <Segments
            label={words.files[kind].name}
            describedBy={`${hintId}-${kind}`}
            name={`agent-${kind}s`}
            options={AGENT_UPLOAD_LEVELS.map((value) => ({
              value,
              text: words.files[kind].level[value],
            }))}
            value={settings[key]}
            onPick={(value) => {
              void window.browser.run({
                type: 'save-settings',
                settings: { ...settings, [key]: value },
              })
            }}
          />
        </div>
      ))}
      <div className="setting">
        <span>
          <small>{words.neverOpens}</small>
        </span>
      </div>
      {given.length > 0 && (
        <>
          <div className="setting">
            <span>
              {words.given}
              <small>{words.givenHint}</small>
            </span>
          </div>
          <div className="site-rules">
            <Grants permissions={given} />
          </div>
        </>
      )}
    </section>
  )
}

interface Props {
  agents: AgentState[]
  settings: Settings
  permissions: AgentPermission[]
}

export function AgentsSection({ agents, settings, permissions }: Props) {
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
      <Files settings={settings} permissions={permissions} />
      <ConnectAgents />
    </>
  )
}
