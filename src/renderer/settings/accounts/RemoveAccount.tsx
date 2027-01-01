import { useState } from 'react'
import { isToldByMaker, othersOnHost, type LoginInfo } from '../../../shared/logins.ts'
import { siteNameOf } from '../../../shared/permissions.ts'
import { visible } from '../../../shared/unseen.ts'
import { AccountName } from '../../AccountName.tsx'
import { ConfirmDialog } from '../../ConfirmDialog.tsx'
import { TRASH } from '../../icons.tsx'
import { isolated } from '../../isolated.tsx'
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
  // With another account on the site, a look-alike name is not enough to tell which one goes.
  const isShared = othersOnHost(login, logins).length > 0
  const isToldApart = isToldByMaker(login, logins)
  const said = [
    visible(login.name),
    isShared ? visible(login.username) || words.noUsername : '',
    isToldApart ? words.madeByAgent : '',
  ]
  return (
    <>
      <button
        type="button"
        className="remove-account"
        aria-label={common.removeNamed(said.filter(Boolean).join(' · '))}
        onClick={() => {
          setAsking(true)
        }}
      >
        {TRASH}
        {words.remove}
      </button>
      {isAsking && (
        <ConfirmDialog
          title={isolated(words.removeSure(login.name), [login.name], (name) => (
            <AccountName name={name} />
          ))}
          action={words.remove}
          onConfirm={() => {
            void window.browser.run({ type: 'remove-login', id: login.id }).then(onRemoved)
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
          {isToldApart && <span className="confirm-account">{words.madeByAgent}</span>}
          {words.removeText(siteNameOf(login.origin))}
        </ConfirmDialog>
      )}
    </>
  )
}
