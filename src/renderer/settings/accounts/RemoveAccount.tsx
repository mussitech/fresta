import { useState } from 'react'
import type { LoginInfo } from '../../../shared/logins.ts'
import { ConfirmDialog } from '../../ConfirmDialog.tsx'
import { TRASH } from '../../icons.tsx'
import { useText } from '../../text.ts'
import { hostOf } from './login-form.ts'

/** Kept out of the list, where it would be one slip away from the other buttons. */
export function RemoveAccount({ login, onRemoved }: { login: LoginInfo; onRemoved: () => void }) {
  const { accounts: words, common } = useText()
  const [isAsking, setAsking] = useState(false)
  return (
    <>
      <button
        type="button"
        className="remove-account"
        aria-label={common.removeNamed(login.name)}
        onClick={() => {
          setAsking(true)
        }}
      >
        {TRASH}
        {words.remove}
      </button>
      {isAsking && (
        <ConfirmDialog
          title={words.removeSure(login.name)}
          action={words.remove}
          onConfirm={() => {
            void window.browser.run({ type: 'remove-login', id: login.id }).then(onRemoved)
          }}
          onClose={() => {
            setAsking(false)
          }}
        >
          {words.removeText(hostOf(login.origin))}
        </ConfirmDialog>
      )}
    </>
  )
}
