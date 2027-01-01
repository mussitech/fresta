import { useEffect, useRef, useState } from 'react'
import {
  accountDisplayOf,
  ENVIRONMENTS,
  filterSiteAccounts,
  type LoginForm,
  type LoginInfo,
  type SiteInfo,
  permissionsToUse,
  type AgentPermission,
} from '../../../shared/logins.ts'
import type { AgentAccounts } from '../../../shared/settings.ts'
import type { ImportPasswordsResult } from '../../../shared/types.ts'
import { AccountForm } from './AccountForm.tsx'
import { focusAfter, onScreen } from '../focus.ts'
import { Breadcrumb } from '../Breadcrumb.tsx'
import { ConfirmDialog } from '../../ConfirmDialog.tsx'
import {
  CHECK,
  CLOSE,
  COPY,
  EYE,
  EYE_OFF,
  INFO,
  KEY,
  MAIL,
  PENCIL,
  PLUS,
  SEARCH,
  SLIDERS,
  TRASH,
  UPLOAD,
  WARN,
} from '../../icons.tsx'
import { Monogram } from '../../Monogram.tsx'
import { namesOf } from '../../names-of.ts'
import { SearchField } from '../../SearchField.tsx'
import { Segments } from '../../Segments.tsx'
import { SetAsidePasswords } from './SetAsidePasswords.tsx'
import { SiteForm } from './SiteForm.tsx'
import { useText } from '../../text.ts'
import { usePassword } from '../../usePassword.ts'

const UNGROUPED = '\0ungrouped'

function hostOf(origin: string): string {
  return URL.canParse(origin) ? new URL(origin).host : origin
}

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
  host: string
  onEdit: () => void
}

/** Where the password is, seen or not: the row keeps its shape when it shows. */
function Password({ login, label }: { login: LoginInfo; label: string }) {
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

function Account({ login, host, onEdit }: AccountProps) {
  const { accounts: words, common } = useText()
  const { primary, secondary } = accountDisplayOf(login, host)
  const hasPrimary = primary !== ''
  const label = primary || login.name || host
  return (
    <li className="account">
      <div className="who">
        <p className="account-name">
          <strong className={hasPrimary ? 'label' : 'label account-muted'}>
            {hasPrimary ? primary : words.noUsername}
          </strong>
          {login.hasCode && <span className="chip badge-2fa">2FA</span>}
          {login.isRefused && <span className="chip">{words.refused}</span>}
        </p>
        {secondary !== null && <p className="label account-sub">{secondary || words.noUsername}</p>}
      </div>
      {login.kind === 'password' ? (
        <Password login={login} label={label} />
      ) : (
        <div className="password">
          <div className="credential-pill">
            <span className="credential-pill-icon" aria-hidden="true">
              {MAIL}
            </span>
            <span className="label">{words.emailCode}</span>
          </div>
        </div>
      )}
      <div className="account-actions">
        <button
          type="button"
          className="secondary compact"
          title={words.openHint}
          onClick={() => void window.browser.run({ type: 'open-login', id: login.id })}
        >
          {common.open}
        </button>
        <button
          type="button"
          className="icon small account-edit"
          data-opens={login.id}
          aria-label={words.editNamed(label)}
          title={common.edit}
          onClick={onEdit}
        >
          {PENCIL}
        </button>
      </div>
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
        type="button"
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
          {words.removeText(hostOf(login.origin))}
        </ConfirmDialog>
      )}
    </>
  )
}

interface ImportNoticeProps {
  result: ImportPasswordsResult
  onDismiss: () => void
}

/** Inline feedback after a CSV import, reminding the person to delete the plaintext file. */
function ImportNotice({ result, onDismiss }: ImportNoticeProps) {
  const { accounts: words, common } = useText()
  const isError = result.error !== undefined
  const isEmpty = !isError && result.added === 0 && result.skipped === 0 && result.failed === 0
  const tone = isError ? 'error' : !isEmpty && result.added > 0 ? 'success' : 'neutral'
  const icon = isError ? WARN : !isEmpty && result.added > 0 ? CHECK : INFO
  const summary =
    result.error !== undefined
      ? words.importError(result.error)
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

interface NoAccountsProps {
  isImporting: boolean
  onImport: () => void
}

function NoAccounts({ isImporting, onImport }: NoAccountsProps) {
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

interface SiteProps {
  site: SiteInfo
  accounts: LoginInfo[]
  onEdit: (form: LoginForm) => void
  onConfigure: () => void
}

function Site({ site, accounts, onEdit, onConfigure }: SiteProps) {
  const { accounts: words } = useText()
  const { origin, env, domains } = site
  const host = hostOf(origin)
  return (
    <section className="card site-card">
      <div className="site">
        <Monogram host={host} />
        <div className="site-meta">
          <h2>
            <span className="label">{host}</span>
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
            aria-label={words.editSite(host)}
            title={words.editSiteHint}
            onClick={onConfigure}
          >
            {SLIDERS}
          </button>
          <button
            type="button"
            className="icon small site-action"
            data-opens={`add ${origin}`}
            aria-label={words.addAnotherFor(host)}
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
  permissions: AgentPermission[]
  level: AgentAccounts
  sites: SiteInfo[]
  /** An account an agent asked for. */
  draft: LoginForm | null
}

export function Accounts({ isOpen, logins, sites, draft, permissions, level }: Props) {
  const { accounts: words, common, siteForm } = useText()
  const [chosen, setChosen] = useState<LoginForm | null>(null)
  const [configured, setConfigured] = useState<SiteInfo | null>(null)
  const [query, setQuery] = useState('')
  const [selectedGroup, setSelectedGroup] = useState('')
  const [filter, setFilter] = useState('')
  const [isImporting, setImporting] = useState(false)
  const [importResult, setImportResult] = useState<ImportPasswordsResult | null>(null)
  const isMounted = useRef(true)
  const isImportingRef = useRef(false)
  /** What opened the account or the site now on the screen, to go back to. */
  const opener = useRef('')
  const leave = (): void => {
    const crumb = onScreen('.breadcrumb')
    const from = opener.current
    if (crumb) focusAfter(crumb, () => onScreen(`[data-opens="${CSS.escape(from)}"]`))
  }
  useEffect(() => {
    isMounted.current = true
    return () => {
      isMounted.current = false
    }
  }, [])
  const importCsv = (): void => {
    if (isImportingRef.current) return
    isImportingRef.current = true
    setImporting(true)
    void window.browser.importPasswords().then(
      (result) => {
        isImportingRef.current = false
        if (!isMounted.current) return
        setImporting(false)
        if (result !== null) setImportResult(result)
      },
      () => {
        isImportingRef.current = false
        if (!isMounted.current) return
        setImporting(false)
        setImportResult({ added: 0, skipped: 0, failed: 0, error: 'unreadable' })
      },
    )
  }
  const accounts = Map.groupBy(logins, (login) => login.origin)
  const allSites = [...accounts.keys()].map(
    (origin) =>
      sites.find((site) => site.origin === origin) ?? { origin, group: '', env: '', domains: [] },
  )
  const groups = namesOf(allSites.map(({ group }) => group))
  const hasUngrouped = allSites.some((site) => site.group === '')
  const envs = namesOf(
    allSites.map(({ env }) => env),
    ENVIRONMENTS,
  )
  // Chosen filters fall back cleanly if their group or environment was removed.
  const env = envs.includes(filter) ? filter : ''
  const activeGroup =
    selectedGroup === UNGROUPED
      ? groups.length > 0 && hasUngrouped
        ? UNGROUPED
        : ''
      : groups.includes(selectedGroup)
        ? selectedGroup
        : ''
  useEffect(() => {
    if (selectedGroup !== activeGroup) setSelectedGroup(activeGroup)
    if (filter !== env) setFilter(env)
  }, [selectedGroup, activeGroup, filter, env])
  const form = draft ?? chosen
  if (form) {
    const isNew = form.id === undefined
    const saved = logins.find(({ id }) => id === form.id)
    const close = (): void => {
      leave()
      setChosen(null)
      if (draft) void window.browser.run({ type: 'drop-login-draft' })
    }
    return (
      <>
        <Breadcrumb
          parent={common.accounts}
          path={isNew ? [words.add] : [hostOf(form.origin), saved?.name ?? form.name]}
          onBack={close}
        />
        <header>
          <h1>{isNew ? words.add : (saved?.name ?? form.name)}</h1>
          <p>{words.addIntro}</p>
        </header>
        <AccountForm
          key={`${form.origin} ${form.name}`}
          start={form}
          sites={sites}
          permissions={saved ? permissionsToUse(permissions, saved) : []}
          saved={saved}
          level={level}
          isAsked={draft !== null}
          onClose={close}
        />
        {saved && <SetAsidePasswords key={saved.id} login={saved} />}
        {saved && <RemoveAccount login={saved} onRemoved={close} />}
      </>
    )
  }
  if (configured) {
    const configuredHost = hostOf(configured.origin)
    const close = (): void => {
      leave()
      setConfigured(null)
    }
    return (
      <>
        <Breadcrumb parent={common.accounts} path={[configuredHost]} onBack={close} />
        <header>
          <h1>{configuredHost}</h1>
          <p>{words.siteIntro}</p>
        </header>
        <SiteForm start={configured} sites={sites} onClose={close} />
      </>
    )
  }
  const matchedEntries = allSites
    .filter((site) => env === '' || site.env === env)
    .sort((one, other) => envs.indexOf(one.env) - envs.indexOf(other.env))
    .map((site) => ({
      site,
      accounts: filterSiteAccounts(site, accounts.get(site.origin) ?? [], query),
    }))
    .filter((entry) => entry.accounts.length > 0)
  const countByGroup = new Map<string, number>()
  let totalMatched = 0
  for (const entry of matchedEntries) {
    const count = entry.accounts.length
    totalMatched += count
    countByGroup.set(entry.site.group, (countByGroup.get(entry.site.group) ?? 0) + count)
  }
  const groupTargets =
    groups.length === 0
      ? ['']
      : activeGroup === ''
        ? [...groups, '']
        : [activeGroup === UNGROUPED ? '' : activeGroup]
  const visibleSections = groupTargets
    .map((group) => ({
      group,
      entries: matchedEntries.filter((entry) => entry.site.group === group),
    }))
    .filter((section) => section.entries.length > 0)
  return (
    <>
      <header className="accounts-header">
        <h1>{common.accounts}</h1>
        <p>{words.intro}</p>
        <div className="header-actions">
          <button
            type="button"
            className="secondary import-button"
            disabled={isImporting}
            onClick={importCsv}
          >
            {UPLOAD}
            <span>{isImporting ? words.importing : words.importCsv}</span>
          </button>
          <button
            type="button"
            className="primary"
            data-opens="add"
            onClick={() => {
              opener.current = 'add'
              setChosen(EMPTY)
            }}
          >
            {words.add}
          </button>
        </div>
      </header>
      {importResult !== null && (
        <ImportNotice
          result={importResult}
          onDismiss={() => {
            setImportResult(null)
          }}
        />
      )}
      {!isOpen ? (
        <div className="card empty">
          {KEY}
          <h2>{words.locked}</h2>
          <p>{words.lockedHint}</p>
        </div>
      ) : (
        logins.length === 0 && <NoAccounts isImporting={isImporting} onImport={importCsv} />
      )}
      {isOpen && logins.length > 0 && (
        <div className="accounts-toolbar">
          <div className="accounts-filter">
            <SearchField
              value={query}
              label={words.search}
              placeholder={words.search}
              onChange={setQuery}
            />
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
          </div>
          {groups.length > 0 && (
            <div className="accounts-groups" role="group" aria-label={siteForm.group}>
              <button
                type="button"
                className="group-chip"
                aria-pressed={activeGroup === ''}
                onClick={() => {
                  setSelectedGroup('')
                }}
              >
                <span>{words.allGroups}</span>{' '}
                <span className="group-chip-count">{totalMatched}</span>
              </button>
              {groups.map((group) => {
                const count = countByGroup.get(group) ?? 0
                return (
                  <button
                    key={group}
                    type="button"
                    className="group-chip"
                    data-empty={count === 0 ? 'true' : undefined}
                    aria-pressed={activeGroup === group}
                    onClick={() => {
                      setSelectedGroup(activeGroup === group ? '' : group)
                    }}
                  >
                    <span className="label">{group}</span>{' '}
                    <span className="group-chip-count">{count}</span>
                  </button>
                )
              })}
              {hasUngrouped && (
                <button
                  type="button"
                  className="group-chip"
                  data-empty={(countByGroup.get('') ?? 0) === 0 ? 'true' : undefined}
                  aria-pressed={activeGroup === UNGROUPED}
                  onClick={() => {
                    setSelectedGroup(activeGroup === UNGROUPED ? '' : UNGROUPED)
                  }}
                >
                  <span>{words.otherGroup}</span>{' '}
                  <span className="group-chip-count">{countByGroup.get('') ?? 0}</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {isOpen && logins.length > 0 && visibleSections.length === 0 && (
        <div className="card empty">
          {SEARCH}
          <h2>{words.notFound}</h2>
          <p>{words.notFoundHint}</p>
        </div>
      )}
      {visibleSections.map(({ group, entries }) => (
        <section key={group || 'ungrouped'} className="account-group">
          {groups.length > 0 && activeGroup === '' && <h2>{group || words.otherGroup}</h2>}
          {entries.map(({ site, accounts: siteAccounts }) => (
            <Site
              key={site.origin}
              site={site}
              accounts={siteAccounts}
              onEdit={(chosenForm) => {
                opener.current = chosenForm.id ?? `add ${site.origin}`
                setChosen(chosenForm)
              }}
              onConfigure={() => {
                opener.current = `site ${site.origin}`
                setConfigured(site)
              }}
            />
          ))}
        </section>
      ))}
    </>
  )
}
