import { useState } from 'react'
import type { LoginInfo } from '../../../shared/logins.ts'
import { ConfirmDialog } from '../../ConfirmDialog.tsx'
import { TRASH } from '../../icons.tsx'
import { isolated } from '../../isolated.tsx'
import { visible } from '../../../shared/unseen.ts'
import { useText } from '../../text.ts'
import { hostOf } from './login-form.ts'

interface Props {
  login: LoginInfo
  /** Whether the site has other accounts. */
  isShared: boolean
  onRemoved: () => void
}

/** Kept out of the list, where it would be one slip away from the other buttons. */
export function RemoveAccount({ login, isShared, onRemoved }: Props) {
  const { accountForm, accounts: words, common } = useText()
  const [isAsking, setAsking] = useState(false)
  const name = visible(login.name)
  // With another account on the site, a look-alike name is not enough to tell which one goes.
  const username = isShared ? visible(login.username) : ''
  return (
    <>
      <button
        type="button"
        className="remove-account"
        aria-label={common.removeNamed([name, username].filter(Boolean).join(' · '))}
        onClick={() => {
          setAsking(true)
        }}
      >
        {TRASH}
        {words.remove}
      </button>
      {isAsking && (
        <ConfirmDialog
          title={isolated(words.removeSure(name), [name])}
          action={words.remove}
          onConfirm={() => {
            void window.browser.run({ type: 'remove-login', id: login.id }).then(onRemoved)
          }}
          onClose={() => {
            setAsking(false)
          }}
        >
          {username !== '' && (
            <>
              {accountForm.username}: <bdi>{username}</bdi>
              <br />
            </>
          )}
          {words.removeText(hostOf(login.origin))}
        </ConfirmDialog>
      )}
    </>
  )
}
