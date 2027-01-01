import { AGENT_ACCOUNT_LEVELS, type Settings } from '../../../shared/settings.ts'
import { KEY } from '../../icons.tsx'
import { useText } from '../../text.ts'
import { Choices } from './Choices.tsx'
import { useAgentLevels } from './useAgentLevels.ts'

/** What agents may do with accounts without asking; the only way with nobody around. */
export function AccountsScreen({ settings }: { settings: Settings }) {
  const { agents: words, settings: titles } = useText()
  const { may } = words
  const { isFailed, change } = useAgentLevels(settings)
  return (
    <>
      <header>
        <h1>{titles.accountAccess}</h1>
        <p>{words.accountsIntro}</p>
      </header>
      <section className="card may">
        <Choices
          label={may.accounts}
          icon={KEY}
          name="agent-accounts"
          options={AGENT_ACCOUNT_LEVELS.map((value) => ({ value, ...may.account[value] }))}
          value={settings.agentAccounts}
          note={may.accountsNote}
          onPick={(agentAccounts) => {
            change({ agentAccounts })
          }}
        />
        {isFailed && (
          <p className="may-error" role="alert">
            {may.failed}
          </p>
        )}
      </section>
    </>
  )
}
