import { accountDisplayOf, type AgentMark, type LoginInfo } from '../../../shared/logins.ts'
import { quotedName } from '../../../shared/unseen.ts'
import { AccountName } from '../../AccountName.tsx'
import { MAIL, PENCIL } from '../../icons.tsx'
import { useText } from '../../text.ts'
import { Password } from './Password.tsx'

interface AccountProps {
  login: LoginInfo
  host: string
  /** As `agentMarkIn` says. */
  agentMark: AgentMark | null
  onEdit: () => void
}

export function Account({ login, host, agentMark, onEdit }: AccountProps) {
  const { accounts: words, common } = useText()
  const { primary, secondary } = accountDisplayOf(login, host)
  const hasPrimary = primary !== ''
  const label = quotedName(primary || login.name, host)
  return (
    <li className="account">
      <div className="who">
        <p className="account-name">
          <strong className={hasPrimary ? 'label' : 'label account-muted'}>
            {hasPrimary ? <AccountName name={primary} /> : words.noUsername}
          </strong>
          {login.hasCode && <span className="chip badge-2fa">2FA</span>}
          {login.isRefused && <span className="chip">{words.refused}</span>}
        </p>
        {secondary !== null && (
          <p className="label account-sub">
            {secondary ? <AccountName name={secondary} /> : words.noUsername}
          </p>
        )}
        {agentMark && <p className="label account-sub">{words.agentMarks[agentMark]}</p>}
      </div>
      {login.kind === 'password' ? (
        <Password login={login} label={label} />
      ) : (
        <div className="password">
          <div className="credential-pill">
            <span className="credential-pill-icon" aria-hidden="true">
              {MAIL}
            </span>
            <span className="label">{words.emailCode}</span>
          </div>
        </div>
      )}
      <div className="account-actions">
        <button
          type="button"
          className="secondary compact"
          title={words.openHint}
          onClick={() => void window.browser.run({ type: 'open-login', id: login.id })}
        >
          {common.open}
        </button>
        <button
          type="button"
          className="icon small account-edit"
          data-opens={login.id}
          aria-label={words.editNamed(label)}
          title={common.edit}
          onClick={onEdit}
        >
          {PENCIL}
        </button>
      </div>
    </li>
  )
}
