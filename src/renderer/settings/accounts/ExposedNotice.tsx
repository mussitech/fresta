import { WARN } from '../../icons.tsx'
import { useText } from '../../text.ts'

/** Said for as long as the accounts file is written with the key that anyone has. */
export function ExposedNotice() {
  const { accounts: words } = useText()
  return (
    <section className="card import-notice" data-tone="error" role="alert">
      <span className="import-notice-mark" aria-hidden="true">
        {WARN}
      </span>
      <div className="import-notice-body">
        <p className="import-notice-summary">{words.exposed}</p>
        <p>{words.exposedWhatToDo}</p>
      </div>
    </section>
  )
}
