import { KEY, UPLOAD } from '../../icons.tsx'
import { useText } from '../../text.ts'

interface NoAccountsProps {
  isImporting: boolean
  onImport: () => void
}

export function NoAccounts({ isImporting, onImport }: NoAccountsProps) {
  const { accounts: words } = useText()
  return (
    <div className="card empty">
      {KEY}
      <h2>{words.empty}</h2>
      <p>{words.emptyHint}</p>
      <ul>
        {words.ways.map(({ title, text }) => (
          <li key={title}>
            <strong>{title}</strong>
            {text}
          </li>
        ))}
      </ul>
      <div className="empty-actions">
        <button
          type="button"
          className="secondary import-button"
          disabled={isImporting}
          onClick={onImport}
        >
          {UPLOAD}
          <span>{isImporting ? words.importing : words.importCsv}</span>
        </button>
      </div>
    </div>
  )
}
