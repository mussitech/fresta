import type { ImportPasswordsResult } from '../../../shared/types.ts'
import { CHECK, CLOSE, INFO, WARN } from '../../icons.tsx'
import { useText } from '../../text.ts'

interface ImportNoticeProps {
  result: ImportPasswordsResult
  onDismiss: () => void
}

/** Inline feedback after a CSV import, reminding the person to delete the plaintext file. */
export function ImportNotice({ result, onDismiss }: ImportNoticeProps) {
  const { accounts: words, common, vault } = useText()
  const isError = result.error !== undefined
  const isEmpty = !isError && result.added === 0 && result.skipped === 0 && result.failed === 0
  const tone = isError ? 'error' : !isEmpty && result.added > 0 ? 'success' : 'neutral'
  const icon = isError ? WARN : !isEmpty && result.added > 0 ? CHECK : INFO
  const summary =
    result.error !== undefined
      ? result.error === 'no-keyring'
        ? vault.noKeyring
        : words.importError(result.error)
      : isEmpty
        ? words.importEmpty
        : words.importDone(result.added, result.skipped, result.failed)
  return (
    <section className="card import-notice" data-tone={tone} role={isError ? 'alert' : 'status'}>
      <span className="import-notice-mark" aria-hidden="true">
        {icon}
      </span>
      <div className="import-notice-body">
        <p className="import-notice-summary">{summary}</p>
        {!isError && !isEmpty && (
          <p className="import-warning">
            {WARN}
            <span>{words.importDeleteWarning}</span>
          </p>
        )}
      </div>
      <button
        type="button"
        className="icon small import-notice-close"
        aria-label={common.close}
        title={common.close}
        onClick={onDismiss}
      >
        {CLOSE}
      </button>
    </section>
  )
}
