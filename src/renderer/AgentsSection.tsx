import { useId, useState } from 'react'
import type { AgentState } from '../shared/agents.ts'
import {
  AGENT_ACCOUNT_LEVELS,
  AGENT_ATTENTION_MODES,
  AGENT_FILE_LEVELS,
  type AgentAttentionMode,
  type Settings,
} from '../shared/settings.ts'
import type { AgentPermission } from '../shared/logins.ts'
import { AgentRow } from './AgentRow.tsx'
import { Choices } from './settings/agents/Choices.tsx'
import { ConnectAgents } from './ConnectAgents.tsx'
import { BELL, DOWNLOAD, KEY, UPLOAD, VOLUME, VOLUME_OFF } from './icons.tsx'
import { PermissionRecord } from './settings/agents/PermissionsScreen.tsx'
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

/** What every agent of this profile may do without asking; the only way with nobody around. */
function May({ settings }: { settings: Settings }) {
  const { agents: words } = useText()
  const { may } = words
  const [isFailed, setFailed] = useState(false)
  const save = (change: Partial<Settings>): void => {
    setFailed(false)
    window.browser
      .run({ type: 'save-settings', settings: { ...settings, ...change } })
      .catch(() => {
        setFailed(true)
      })
  }
  const fileOptions = (texts: typeof may.uploadLevel, warns: boolean) =>
    AGENT_FILE_LEVELS.map((value) => ({
      value,
      ...texts[value],
      isWarning: warns && value === 'any-site',
    }))
  return (
    <section className="card may">
      <div className="setting may-title">
        <span>
          {may.title}
          <small>{may.hint}</small>
        </span>
      </div>
      <Choices
        label={may.accounts}
        icon={KEY}
        name="agent-accounts"
        options={AGENT_ACCOUNT_LEVELS.map((value) => ({ value, ...may.account[value] }))}
        value={settings.agentAccounts}
        note={may.accountsNote}
        onPick={(agentAccounts) => {
          save({ agentAccounts })
        }}
      />
      <Choices
        label={may.upload}
        icon={UPLOAD}
        name="agent-uploads"
        options={fileOptions(may.uploadLevel, true)}
        value={settings.agentUploads}
        onPick={(agentUploads) => {
          save({ agentUploads })
        }}
      />
      <Choices
        label={may.download}
        icon={DOWNLOAD}
        name="agent-downloads"
        options={fileOptions(may.downloadLevel, false)}
        value={settings.agentDownloads}
        note={may.downloadNote}
        onPick={(agentDownloads) => {
          save({ agentDownloads })
        }}
      />
      {isFailed && (
        <p className="may-error" role="alert">
          {may.failed}
        </p>
      )}
    </section>
  )
}

interface Props {
  agents: AgentState[]
  settings: Settings
  permissions: AgentPermission[]
  isVaultOpen: boolean
  isVaultReadable: boolean
}

export function AgentsSection(props: Props) {
  const { agents, settings, permissions, isVaultOpen, isVaultReadable } = props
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
      <May settings={settings} />
      <PermissionRecord
        permissions={permissions}
        settings={settings}
        isOpen={isVaultOpen}
        isReadable={isVaultReadable}
      />
      <ConnectAgents />
    </>
  )
}
