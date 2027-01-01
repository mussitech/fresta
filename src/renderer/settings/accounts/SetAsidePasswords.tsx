import { useEffect, useRef, useState } from 'react'
import type { LoginInfo } from '../../../shared/logins.ts'
import { ConfirmDialog } from '../../ConfirmDialog.tsx'
import { EYE, EYE_OFF } from '../../icons.tsx'
import { useText } from '../../text.ts'
import { usePassword } from '../../usePassword.ts'

/** One of them, seen only when asked for, after the same check as the password in use. */
function SetAsideRow({ id, index }: { id: string; index: number }) {
  const { accounts: words } = useText()
  const { seen, error, toggle } = usePassword(id)
  const password = seen?.discarded[index]
  const label = words.setAside.row(index + 1)
  return (
    <li>
      <span className="grant">
        <strong>{label}</strong>
        <small className={password === undefined ? 'dots' : 'seen-password'}>
          {password ?? '••••••••••'}
        </small>
        {error && <small role="alert">{error}</small>}
      </span>
      <button
        type="button"
        className="icon small"
        aria-label={words.passwordOf(label)}
        aria-pressed={password !== undefined}
        title={password === undefined ? words.showPassword : words.hidePassword}
        onClick={toggle}
      >
        {password === undefined ? EYE : EYE_OFF}
      </button>
    </li>
  )
}

/** The passwords an agent or a sign-in put aside for one account, which the person may throw away. */
export function SetAsidePasswords({ login }: { login: LoginInfo }) {
  const { accounts } = useText()
  const words = accounts.setAside
  /** The list the person is asked about, by its revision. */
  const [askedAt, setAskedAt] = useState<number | null>(null)
  const [isCleared, setCleared] = useState(false)
  const [isFailed, setFailed] = useState(false)
  const done = useRef<HTMLParagraphElement>(null)
  const count = login.setAside ?? 0
  const revision = login.setAsideRevision ?? 0
  // The question was about another list: it closes, and says so.
  const isStale = askedAt !== null && askedAt !== revision
  useEffect(() => {
    // The button that asked for it is gone with the list.
    if (isCleared && count === 0) done.current?.focus()
  }, [isCleared, count])
  if (count === 0) {
    return isCleared ? (
      <p className="card set-aside-done" ref={done} tabIndex={-1} role="status">
        {words.cleared}
      </p>
    ) : null
  }
  return (
    <section className="card set-aside">
      <div className="setting">
        <span>
          {words.title}
          <small>{words.hint}</small>
        </span>
      </div>
      <ul className="grants site-rules" aria-label={words.title}>
        {Array.from({ length: count }, (_, index) => (
          <SetAsideRow key={`${revision} ${index}`} id={login.id} index={index} />
        ))}
      </ul>
      <div className="setting">
        <span>
          {(isFailed || isStale) && (
            <small role="alert">{isStale ? words.changed : words.failed}</small>
          )}
        </span>
        <button
          type="button"
          className="secondary compact"
          onClick={() => {
            setFailed(false)
            setAskedAt(revision)
          }}
        >
          {words.clear}
        </button>
      </div>
      {askedAt === revision && (
        <ConfirmDialog
          title={words.sure}
          action={words.confirm}
          onConfirm={() => {
            window.browser.run({ type: 'clear-set-aside-passwords', id: login.id, revision }).then(
              () => {
                setCleared(true)
              },
              () => {
                setFailed(true)
              },
            )
          }}
          onClose={() => {
            setAskedAt(null)
          }}
        >
          {words.sureText}
        </ConfirmDialog>
      )}
    </section>
  )
}
