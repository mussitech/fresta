import type { SiteRule } from '../../../shared/permissions.ts'
import { SHIELD, TRASH } from '../../icons.tsx'
import { useText } from '../../text.ts'

/** What the person answered to sites, to take back. */
export function SitePermissionsScreen({ rules }: { rules: SiteRule[] }) {
  const { permission: words, privacy, settings: titles } = useText()
  return (
    <>
      <header>
        <h1>{titles.sitePermissions}</h1>
        <p>{words.hint}</p>
      </header>
      {rules.length === 0 ? (
        <div className="card empty">
          {SHIELD}
          <h2>{words.none}</h2>
        </div>
      ) : (
        <ul className="card grants">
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
      <section className="card">
        <div className="setting quiet-link">
          <span>
            <small>{privacy.agentsLink}</small>
          </span>
          <button
            type="button"
            className="secondary compact"
            onClick={() =>
              void window.browser.run({ type: 'open-settings', section: 'agents/permissions' })
            }
          >
            {privacy.openAgents}
          </button>
        </div>
      </section>
    </>
  )
}
