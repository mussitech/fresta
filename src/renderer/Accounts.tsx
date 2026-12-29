import { useState } from 'react'
import { ENVIRONMENTS, type LoginForm, type LoginInfo, type SiteInfo } from '../shared/logins.ts'
import { AccountForm } from './AccountForm.tsx'
import { Breadcrumb } from './Breadcrumb.tsx'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { KEY, PENCIL, PLUS, TRASH } from './icons.tsx'
import { Monogram } from './Monogram.tsx'
import { namesOf } from './names-of.ts'
import { SiteForm } from './SiteForm.tsx'

const EMPTY: LoginForm = {
  origin: '',
  name: '',
  username: '',
  kind: 'password',
  password: '',
  code: '',
}

interface AccountProps {
  login: LoginInfo
  onEdit: () => void
}

function Account({ login, onEdit }: AccountProps) {
  const { run } = window.browser
  const [isAsking, setAsking] = useState(false)
  return (
    <li className="account">
      <div>
        <p className="account-name">
          <strong>{login.name}</strong>
          <span className="chip">{login.kind === 'email' ? 'Email code' : 'Password'}</span>
          {login.hasCode && <span className="chip">2FA</span>}
        </p>
        <p className="label">{login.username || 'No username'}</p>
      </div>
      <button
        className="secondary compact"
        title="Open the site in a tab with this account's own sign-in"
        onClick={() => void run({ type: 'open-login', id: login.id })}
      >
        Open
      </button>
      <button className="icon" aria-label={`Edit ${login.name}`} title="Edit" onClick={onEdit}>
        {PENCIL}
      </button>
      <button
        className="icon remove"
        aria-label={`Remove ${login.name}`}
        title="Remove"
        onClick={() => {
          setAsking(true)
        }}
      >
        {TRASH}
      </button>
      {isAsking && (
        <ConfirmDialog
          title={`Remove ${login.name}?`}
          action="Remove account"
          onConfirm={() => void run({ type: 'remove-login', id: login.id })}
          onClose={() => {
            setAsking(false)
          }}
        >
          Its password and its sign-in on {new URL(login.origin).host} are erased from this
          computer, and its tabs close. This cannot be undone.
        </ConfirmDialog>
      )}
    </li>
  )
}

function NoAccounts() {
  return (
    <div className="card empty">
      {KEY}
      <h2>No accounts yet</h2>
      <p>There are three ways to add one:</p>
      <ul>
        <li>
          <strong>Sign in as usual</strong>
          The browser offers to save the account.
        </li>
        <li>
          <strong>Add it here</strong>
          Several for the same site, each with a nickname.
        </li>
        <li>
          <strong>Let an agent ask</strong>
          It says which one it needs and you fill it in.
        </li>
      </ul>
    </div>
  )
}

interface SiteProps {
  site: SiteInfo
  accounts: LoginInfo[]
  onEdit: (form: LoginForm) => void
  onConfigure: () => void
}

function Site({ site, accounts, onEdit, onConfigure }: SiteProps) {
  const { origin, env, domains } = site
  const { host } = new URL(origin)
  return (
    <section className="card">
      <div className="site">
        <Monogram host={host} />
        <div>
          <h2>
            <span className="label">{host}</span>
            {env && <span className="chip env">{env}</span>}
          </h2>
          {domains.length > 0 && (
            <p className="label">Also {domains.map((domain) => new URL(domain).host).join(', ')}</p>
          )}
        </div>
        <button
          className="icon"
          aria-label={`Edit the site ${host}`}
          title="Edit site: group, environment and associated domains"
          onClick={onConfigure}
        >
          {PENCIL}
        </button>
        <button
          className="icon"
          aria-label={`Add another account for ${host}`}
          title="Add another account"
          onClick={() => {
            onEdit({ ...EMPTY, origin })
          }}
        >
          {PLUS}
        </button>
      </div>
      <ul>
        {accounts.map((login) => (
          <Account
            key={login.id}
            login={login}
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

interface Props {
  isOpen: boolean
  logins: LoginInfo[]
  sites: SiteInfo[]
  /** An account an agent asked for. */
  draft: LoginForm | null
}

export function Accounts({ isOpen, logins, sites, draft }: Props) {
  const [chosen, setChosen] = useState<LoginForm | null>(null)
  const [configured, setConfigured] = useState<SiteInfo | null>(null)
  const [filter, setFilter] = useState('')
  const groups = namesOf(sites.map(({ group }) => group))
  const envs = namesOf(
    sites.map(({ env }) => env),
    ENVIRONMENTS,
  )
  const form = draft ?? chosen
  if (form) {
    const isNew = form.id === undefined
    const close = (): void => {
      setChosen(null)
      if (draft) void window.browser.run({ type: 'drop-login-draft' })
    }
    return (
      <>
        <Breadcrumb
          parent="Accounts"
          path={isNew ? ['Add account'] : [new URL(form.origin).host, form.name]}
          onBack={close}
        />
        <header>
          <h1>{isNew ? 'Add account' : form.name}</h1>
          <p>Encrypted on this computer. No agent ever sees the password.</p>
        </header>
        <AccountForm
          key={`${form.origin} ${form.name}`}
          start={form}
          sites={sites}
          allowed={logins.find(({ id }) => id === form.id)?.allowed ?? []}
          isAsked={draft !== null}
          onClose={close}
        />
      </>
    )
  }
  if (configured) {
    const close = (): void => {
      setConfigured(null)
    }
    return (
      <>
        <Breadcrumb parent="Accounts" path={[new URL(configured.origin).host]} onBack={close} />
        <header>
          <h1>{new URL(configured.origin).host}</h1>
          <p>For all the accounts of this site.</p>
        </header>
        <SiteForm start={configured} sites={sites} onClose={close} />
      </>
    )
  }
  const accounts = Map.groupBy(logins, (login) => login.origin)
  // The chosen environment may be gone since.
  const env = envs.includes(filter) ? filter : ''
  const shown = [...accounts.keys()]
    .map(
      (origin) =>
        sites.find((site) => site.origin === origin) ?? { origin, group: '', env: '', domains: [] },
    )
    .filter((site) => env === '' || site.env === env)
    .sort((one, other) => envs.indexOf(one.env) - envs.indexOf(other.env))
  return (
    <>
      <header>
        <h1>Accounts</h1>
        <p>
          Click a sign-in field to use one. Agents sign in with them too, and are never given a
          password.
        </p>
        <button
          className="primary"
          onClick={() => {
            setChosen(EMPTY)
          }}
        >
          Add account
        </button>
      </header>
      {!isOpen ? (
        <div className="card empty">
          {KEY}
          <h2>Your accounts are locked</h2>
          <p>Your system is asking whether this browser can read them. Allow it to go on.</p>
        </div>
      ) : (
        logins.length === 0 && <NoAccounts />
      )}
      {envs.length > 0 && (
        <div className="segments" role="radiogroup" aria-label="Environment">
          {['', ...envs].map((name) => (
            <label key={name}>
              <input
                type="radio"
                name="env"
                checked={name === env}
                onChange={() => {
                  setFilter(name)
                }}
              />
              {name || 'All'}
            </label>
          ))}
        </div>
      )}
      {[...groups, ''].map((group) => {
        const members = shown.filter((site) => site.group === group)
        if (members.length === 0) return null
        return (
          <section key={group} className="account-group">
            {groups.length > 0 && <h2>{group || 'No group'}</h2>}
            {members.map((site) => (
              <Site
                key={site.origin}
                site={site}
                accounts={accounts.get(site.origin) ?? []}
                onEdit={setChosen}
                onConfigure={() => {
                  setConfigured(site)
                }}
              />
            ))}
          </section>
        )
      })}
    </>
  )
}
