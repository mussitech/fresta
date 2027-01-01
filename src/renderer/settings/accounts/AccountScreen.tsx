import {
  permissionsToUse,
  agentMarkIn,
  othersOnHost,
  type AgentPermission,
  type LoginForm,
  type LoginInfo,
  type SiteInfo,
} from '../../../shared/logins.ts'
import type { AgentAccounts } from '../../../shared/settings.ts'
import { siteNameOf } from '../../../shared/permissions.ts'
import { AccountName } from '../../AccountName.tsx'
import { useText } from '../../text.ts'
import { useMounted } from '../../useMounted.ts'
import { Breadcrumb } from '../Breadcrumb.tsx'
import { AccountForm } from './AccountForm.tsx'
import { RemoveAccount } from './RemoveAccount.tsx'
import { SetAsidePasswords } from './SetAsidePasswords.tsx'

interface Props {
  form: LoginForm
  logins: LoginInfo[]
  permissions: AgentPermission[]
  level: AgentAccounts
  sites: SiteInfo[]
  /** Whether an agent asked for this account. */
  isAsked: boolean
  onClose: () => void
}

/** The screen of one account, new or saved. */
export function AccountScreen({
  form,
  logins,
  permissions,
  level,
  sites,
  isAsked,
  onClose,
}: Props) {
  const { ask, accounts: words, common } = useText()
  const isMounted = useMounted()
  const isNew = form.id === undefined
  const saved = logins.find(({ id }) => id === form.id)
  const mark = saved ? agentMarkIn(logins)(saved) : null
  // Asked for by an agent: as its card did, the form says what the site already has.
  const others = isAsked && isNew ? othersOnHost({ id: '', origin: form.origin }, logins).length : 0
  const named = <AccountName name={saved?.name ?? form.name} />
  return (
    <>
      <Breadcrumb
        parent={common.accounts}
        path={isNew ? [words.add] : [siteNameOf(form.origin), named]}
        onBack={onClose}
      />
      <header>
        <h1>{isNew ? words.add : named}</h1>
        <p>
          {mark && (
            <>
              <span className="chip">{words.agentMarks[mark]}</span>
              <br />
            </>
          )}
          {words.addIntro}
          {others > 0 && ` ${ask.addSaved(others)}`}
        </p>
      </header>
      <AccountForm
        // Another account or draft starts clean: a password typed for one never goes to another.
        key={JSON.stringify([form.id, form.origin, form.name, form.username])}
        start={form}
        sites={sites}
        permissions={saved ? permissionsToUse(permissions, saved) : []}
        saved={saved}
        level={level}
        isAsked={isAsked}
        onClose={onClose}
      />
      {saved && <SetAsidePasswords key={saved.id} login={saved} />}
      {saved && (
        <RemoveAccount
          key={`remove ${saved.id}`}
          login={saved}
          logins={logins}
          onRemoved={() => {
            if (isMounted.current) onClose()
          }}
        />
      )}
    </>
  )
}
