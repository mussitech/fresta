import type { SiteRule } from '../../../shared/permissions.ts'
import { TRASH } from '../../icons.tsx'
import { useText } from '../../text.ts'

/** What the person answered to sites, to take back. */
export function SitePermissions({ rules }: { rules: SiteRule[] }) {
  const { permission: words } = useText()
  return (
    <section className="card">
      <div className="setting">
        <span>
          {words.title}
          <small>{rules.length > 0 ? words.hint : words.none}</small>
        </span>
      </div>
      {rules.length > 0 && (
        <ul className="grants site-rules">
          {rules.map((rule) => {
            const { host } = new URL(rule.origin)
            const name = [words.names[rule.permission], rule.app].join(' ').trim()
            return (
              <li key={[rule.origin, name].join(' ')}>
                <span className="grant">
                  <strong className="label">{host}</strong>
                  <small className="label">
                    {name} · {words.answers[rule.answer]}
                  </small>
                </span>
                <button
                  className="icon remove"
                  aria-label={words.forget(name, host)}
                  title={words.forget(name, host)}
                  onClick={() => void window.browser.run({ type: 'forget-permission', rule })}
                >
                  {TRASH}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
