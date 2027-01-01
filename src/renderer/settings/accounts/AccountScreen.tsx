import {
  permissionsToUse,
  type AgentPermission,
  type LoginForm,
  type LoginInfo,
  type SiteInfo,
} from '../../../shared/logins.ts'
import type { AgentAccounts } from '../../../shared/settings.ts'
import { useText } from '../../text.ts'
import { useMounted } from '../../useMounted.ts'
import { Breadcrumb } from '../Breadcrumb.tsx'
import { AccountForm } from './AccountForm.tsx'
import { hostOf } from './login-form.ts'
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
  const { accounts: words, common } = useText()
  const isMounted = useMounted()
  const isNew = form.id === undefined
  const saved = logins.find(({ id }) => id === form.id)
  return (
    <>
      <Breadcrumb
        parent={common.accounts}
        path={isNew ? [words.add] : [hostOf(form.origin), saved?.name ?? form.name]}
        onBack={onClose}
      />
      <header>
        <h1>{isNew ? words.add : (saved?.name ?? form.name)}</h1>
        <p>{words.addIntro}</p>
      </header>
      <AccountForm
        key={`${form.origin} ${form.name}`}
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
          isShared={logins.some(({ id, origin }) => id !== saved.id && origin === saved.origin)}
          onRemoved={() => {
            if (isMounted.current) onClose()
          }}
        />
      )}
    </>
  )
}
