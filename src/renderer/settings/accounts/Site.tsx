import {
  type agentMarkIn,
  type LoginForm,
  type LoginInfo,
  type SiteInfo,
} from '../../../shared/logins.ts'
import { siteNameOf } from '../../../shared/permissions.ts'
import { PLUS, SLIDERS } from '../../icons.tsx'
import { Monogram } from '../../Monogram.tsx'
import { useText } from '../../text.ts'
import { Account } from './Account.tsx'
import { hostOf } from '../../../shared/address.ts'
import { EMPTY } from './login-form.ts'

interface SiteProps {
  site: SiteInfo
  accounts: LoginInfo[]
  /** Made from every saved account, those a search leaves out too. */
  markOf: ReturnType<typeof agentMarkIn>
  onEdit: (form: LoginForm) => void
  onConfigure: () => void
}

export function Site({ site, accounts, markOf, onEdit, onConfigure }: SiteProps) {
  const { accounts: words } = useText()
  const { origin, env, domains } = site
  const host = hostOf(origin)
  const named = siteNameOf(origin)
  return (
    <section className="card site-card">
      <div className="site">
        <Monogram host={host} />
        <div className="site-meta">
          <h2>
            <span className="label">{named}</span>
            {env && <span className="chip env">{env}</span>}
          </h2>
          {domains.length > 0 && (
            <p className="label">{words.also(domains.map(hostOf).join(', '))}</p>
          )}
        </div>
        <div className="site-actions">
          <button
            type="button"
            className="icon small site-action"
            data-opens={`site ${origin}`}
            aria-label={words.editSite(named)}
            title={words.editSiteHint}
            onClick={onConfigure}
          >
            {SLIDERS}
          </button>
          <button
            type="button"
            className="icon small site-action"
            data-opens={`add ${origin}`}
            aria-label={words.addAnotherFor(named)}
            title={words.addAnother}
            onClick={() => {
              onEdit({ ...EMPTY, origin })
            }}
          >
            {PLUS}
          </button>
        </div>
      </div>
      <ul className="account-list">
        {accounts.map((login) => (
          <Account
            key={login.id}
            login={login}
            host={host}
            agentMark={markOf(login)}
            onEdit={() => {
              const { id, name, username, kind } = login
              onEdit({ ...EMPTY, id, origin, name, username, kind })
            }}
          />
        ))}
      </ul>
    </section>
  )
}
