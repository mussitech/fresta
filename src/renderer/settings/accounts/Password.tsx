import type { LoginInfo } from '../../../shared/logins.ts'
import { CHECK, COPY, EYE, EYE_OFF } from '../../icons.tsx'
import { useText } from '../../text.ts'
import { usePassword } from '../../usePassword.ts'

/** Where the password is, seen or not: the row keeps its shape when it shows. */
export function Password({ login, label }: { login: LoginInfo; label: string }) {
  const { accounts: words } = useText()
  const { seen, isCopied, error, toggle, copy } = usePassword(login.id)
  return (
    <div className="password">
      <div className="password-box">
        <span className={seen ? 'seen-password' : 'dots'} aria-hidden={!seen}>
          {seen ? seen.password : '••••••••••'}
        </span>
        <button
          type="button"
          className="icon small"
          aria-label={words.passwordOf(label)}
          aria-pressed={seen !== null}
          title={seen ? words.hidePassword : words.showPassword}
          onClick={toggle}
        >
          {seen ? EYE_OFF : EYE}
        </button>
        <button
          type="button"
          className="icon small"
          aria-label={words.copyPasswordOf(label)}
          title={isCopied ? words.copied : words.copyPassword}
          onClick={copy}
        >
          {isCopied ? CHECK : COPY}
        </button>
      </div>
      <span className="sr-only" role="status" aria-live="polite">
        {isCopied ? words.copied : ''}
      </span>
      {seen?.next && (
        <p>
          <span className="seen-password">{seen.next}</span>
          <small>{words.notConfirmed}</small>
        </p>
      )}
      {seen && seen.discarded.length > 0 && (
        <p>
          {seen.discarded.map((other) => (
            <span key={other} className="seen-password">
              {other}
            </span>
          ))}
          <small>{words.discarded(seen.discarded.length)}</small>
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
