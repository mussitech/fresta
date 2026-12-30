import { useState } from 'react'
import { ENVIRONMENTS, type LoginForm, type LoginInfo, type SiteInfo } from '../shared/logins.ts'
import { AccountForm } from './AccountForm.tsx'
import { Breadcrumb } from './Breadcrumb.tsx'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { CHECK, COPY, EYE, EYE_OFF, KEY, PENCIL, PLUS, TRASH } from './icons.tsx'
import { Monogram } from './Monogram.tsx'
import { namesOf } from './names-of.ts'
import { Segments } from './Segments.tsx'
import { SiteForm } from './SiteForm.tsx'
import { useText } from './text.ts'
import { usePassword } from './usePassword.ts'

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

/** Where the password is, seen or not: the row keeps its shape when it shows. */
function Password({ login }: { login: LoginInfo }) {
  const { accounts: words } = useText()
  const { seen, isCopied, error, toggle, copy } = usePassword(login.id)
  return (
    <div className="password">
      <div className="password-box">
        <span className={seen ? 'seen-password' : 'dots'} aria-hidden={!seen}>
          {seen ? seen.password : '••••••••••'}
        </span>
        <button
          className="icon small"
          aria-label={words.passwordOf(login.name)}
          aria-pressed={seen !== null}
          title={seen ? words.hidePassword : words.showPassword}
          onClick={toggle}
        >
          {seen ? EYE_OFF : EYE}
        </button>
        <button
          className="icon small"
          aria-label={words.copyPasswordOf(login.name)}
          title={isCopied ? words.copied : words.copyPassword}
          onClick={copy}
        >
          {isCopied ? CHECK : COPY}
        </button>
      </div>
      {seen?.next && (
        <p>
          <span className="seen-password">{seen.next}</span>
          <small>{words.notConfirmed}</small>
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}

function Account({ login, onEdit }: AccountProps) {
  const { accounts: words, common } = useText()
  return (
    <li className="account">
      <div className="who">
        <p className="account-name">
          <strong className="label">{login.name}</strong>
          {login.hasCode && <span className="chip">2FA</span>}
        </p>
        <p className="label">{login.username || words.noUsername}</p>
      </div>
      {login.kind === 'password' ? (
        <Password login={login} />
      ) : (
        <p className="password">{words.emailCode}</p>
      )}
      <button
        className="secondary compact"
        title={words.openHint}
        onClick={() => void window.browser.run({ type: 'open-login', id: login.id })}
      >
        {common.open}
      </button>
      <button
        className="icon"
        aria-label={words.editNamed(login.name)}
        title={common.edit}
        onClick={onEdit}
      >
        {PENCIL}
      </button>
    </li>
  )
}

/** Kept out of the list, where it would be one slip away from the other buttons. */
function RemoveAccount({ login, onRemoved }: { login: LoginInfo; onRemoved: () => void }) {
  const { accounts: words, common } = useText()
  const [isAsking, setAsking] = useState(false)
  return (
    <>
      <button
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
          {words.removeText(new URL(login.origin).host)}
        </ConfirmDialog>
      )}
    </>
  )
}

function NoAccounts() {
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
  const { accounts: words } = useText()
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
            <p className="label">
              {words.also(domains.map((domain) => new URL(domain).host).join(', '))}
            </p>
          )}
        </div>
        <button
          className="icon"
          aria-label={words.editSite(host)}
          title={words.editSiteHint}
          onClick={onConfigure}
        >
          {PENCIL}
        </button>
        <button
          className="icon"
          aria-label={words.addAnotherFor(host)}
          title={words.addAnother}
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
  const { accounts: words, common, siteForm } = useText()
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
    const saved = logins.find(({ id }) => id === form.id)
    const close = (): void => {
      setChosen(null)
      if (draft) void window.browser.run({ type: 'drop-login-draft' })
    }
    return (
      <>
        <Breadcrumb
          parent={common.accounts}
          path={isNew ? [words.add] : [new URL(form.origin).host, form.name]}
          onBack={close}
        />
        <header>
          <h1>{isNew ? words.add : form.name}</h1>
          <p>{words.addIntro}</p>
        </header>
        <AccountForm
          key={`${form.origin} ${form.name}`}
          start={form}
          sites={sites}
          allowed={saved?.allowed ?? []}
          isAsked={draft !== null}
          onClose={close}
        />
        {saved && <RemoveAccount login={saved} onRemoved={close} />}
      </>
    )
  }
  if (configured) {
    const close = (): void => {
      setConfigured(null)
    }
    return (
      <>
        <Breadcrumb
          parent={common.accounts}
          path={[new URL(configured.origin).host]}
          onBack={close}
        />
        <header>
          <h1>{new URL(configured.origin).host}</h1>
          <p>{words.siteIntro}</p>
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
        <h1>{common.accounts}</h1>
        <p>{words.intro}</p>
        <button
          className="primary"
          onClick={() => {
            setChosen(EMPTY)
          }}
        >
          {words.add}
        </button>
      </header>
      {!isOpen ? (
        <div className="card empty">
          {KEY}
          <h2>{words.locked}</h2>
          <p>{words.lockedHint}</p>
        </div>
      ) : (
        logins.length === 0 && <NoAccounts />
      )}
      {envs.length > 0 && (
        <Segments
          label={siteForm.environment}
          name="env"
          options={['', ...envs].map((name) => ({
            value: name,
            text: name || words.allEnvironments,
          }))}
          value={env}
          onPick={setFilter}
        />
      )}
      {[...groups, ''].map((group) => {
        const members = shown.filter((site) => site.group === group)
        if (members.length === 0) return null
        return (
          <section key={group} className="account-group">
            {groups.length > 0 && <h2>{group || words.noGroup}</h2>}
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
