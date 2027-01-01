import { useState } from 'react'
import { agentMarkIn, othersOnHost, type LoginInfo } from '../../../shared/logins.ts'
import { siteNameOf } from '../../../shared/permissions.ts'
import { visible } from '../../../shared/unseen.ts'
import { AccountName } from '../../AccountName.tsx'
import { ConfirmDialog } from '../../ConfirmDialog.tsx'
import { TRASH } from '../../icons.tsx'
import { isolated } from '../../isolated.tsx'
import { messageOf } from '../../message-of.ts'
import { useText } from '../../text.ts'

interface Props {
  login: LoginInfo
  logins: LoginInfo[]
  onRemoved: () => void
}

/** Kept out of the list, where it would be one slip away from the other buttons. */
export function RemoveAccount({ login, logins, onRemoved }: Props) {
  const { accountForm, accounts: words, common } = useText()
  const [isAsking, setAsking] = useState(false)
  const [error, setError] = useState('')
  // With another account on the site, a look-alike name is not enough to tell which one goes.
  const isShared = othersOnHost(login, logins).length > 0
  const mark = agentMarkIn(logins)(login)
  const said = [
    visible(login.name),
    isShared ? visible(login.username) || words.noUsername : '',
    mark ? words.agentMarks[mark] : '',
  ]
  return (
    <>
      <button
        type="button"
        className="remove-account"
        aria-label={common.removeNamed(said.filter(Boolean).join(' · '))}
        onClick={() => {
          setError('')
          setAsking(true)
        }}
      >
        {TRASH}
        {words.remove}
      </button>
      {error && <p role="alert">{error}</p>}
      {isAsking && (
        <ConfirmDialog
          title={isolated(words.removeSure(login.name), [login.name], (name) => (
            <AccountName name={name} />
          ))}
          action={words.remove}
          onConfirm={() => {
            window.browser
              .run({ type: 'remove-login', id: login.id })
              .then(onRemoved, (failure: unknown) => {
                setError(messageOf(failure))
              })
          }}
          onClose={() => {
            setAsking(false)
          }}
        >
          {isShared && (
            <span className="confirm-account">
              {login.username === '' ? (
                words.noUsername
              ) : (
                <>
                  {accountForm.username}: <AccountName name={login.username} />
                </>
              )}
            </span>
          )}
          {mark && <span className="confirm-account">{words.agentMarks[mark]}</span>}
          {words.removeText(siteNameOf(login.origin))}
        </ConfirmDialog>
      )}
    </>
  )
}
