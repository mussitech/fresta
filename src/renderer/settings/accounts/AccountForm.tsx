import { useState } from 'react'
import {
  siteOf,
  conflictsOf,
  type AccountField,
  type AgentPermission,
  type LoginForm,
  type LoginInfo,
  type ShownAccount,
  type SiteInfo,
} from '../../../shared/logins.ts'
import type { AgentAccounts } from '../../../shared/settings.ts'
import { ORBIT } from '../../icons.tsx'
import { messageOf } from '../../message-of.ts'
import { Monogram } from '../../Monogram.tsx'
import { agentOf } from '../agents/PermissionsScreen.tsx'
import { SecretInput } from '../../SecretInput.tsx'
import { detailsOf, SiteFields, textOf, type SiteText } from './SiteFields.tsx'
import { useText } from '../../text.ts'

interface Props {
  start: LoginForm
  sites: SiteInfo[]
  /** What lets agents use it without asking. */
  permissions: AgentPermission[]
  /** What Settings, Agents lets every agent do with accounts. */
  level: AgentAccounts
  /** The account being edited, as it is now: another window or an agent may change it. */
  saved: LoginInfo | undefined
  /** Whether an agent is waiting for this account. */
  isAsked: boolean
  onClose: () => void
}

interface AccessProps {
  permissions: AgentPermission[]
  level: AgentAccounts
  isByAgent: boolean
}

/** Who gets in without asking. It only shows: permissions live in Settings, Agents. */
function Access({ permissions, level, isByAgent }: AccessProps) {
  const { accountForm, agents, locale } = useText()
  const words = accountForm.access
  const { record, may } = agents
  const dateOf = (at: number): string =>
    new Date(at).toLocaleDateString(locale, { dateStyle: 'medium' })
  // Creating on a site covers signing in only to what agents created.
  const covering = permissions
    .filter(({ action }) => action === 'sign-in' || isByAgent)
    .toSorted((one, other) => Number(one.action === 'create') - Number(other.action === 'create'))
  const site = covering.find(({ agent }) => agent === null)
  const own = new Map(
    covering.flatMap(({ agent, at }) => (agent === null ? [] : [[agent, at] as const])),
  )
  const isNobody = level === 'ask' && !site && own.size === 0
  return (
    <>
      <div className="wide form-part access-head">
        <div>
          <h2>{words.title}</h2>
          <small>{isNobody ? words.none : words.change}</small>
        </div>
        <button
          type="button"
          className="secondary compact"
          onClick={() =>
            void window.browser.run({
              type: 'open-settings',
              // Where what the card shows is changed: a permission given, or the general choice.
              section: site || own.size > 0 ? 'agents/permissions' : 'agents/accounts',
            })
          }
        >
          {words.open}
        </button>
      </div>
      {!isNobody && (
        <ul className="wide grants">
          {level !== 'ask' && (
            <li className="who-row">
              <span className="permission-icon">{ORBIT}</span>
              <span className="grant">
                <strong>{record.allAgents}</strong>
                <small>{may.account[level].name}</small>
              </span>
              <span className="chip">{words.general}</span>
            </li>
          )}
          {site && (
            <li className="who-row">
              <span className="permission-icon">{ORBIT}</span>
              <span className="grant">
                <strong>{record.allAgents}</strong>
                <small>{site.at === null ? record.undated : words.since(dateOf(site.at))}</small>
              </span>
              <span className="chip">{words.site}</span>
            </li>
          )}
          {[...own].map(([agent, at]) => {
            const { name, folder } = agentOf(agent)
            return (
              <li key={agent} className="who-row">
                <Monogram host={name} />
                <span className="grant">
                  <strong>{name}</strong>
                  <small>
                    {folder} · {at === null ? record.undated : dateOf(at)}
                  </small>
                </span>
                <span className="chip">{words.account}</span>
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}

/** What the person typed in a field, and the account as it was shown when they began. */
interface Edit {
  value: string
  was: ShownAccount
}

interface Edits {
  fields: ReadonlyMap<AccountField, Edit>
  /** The site whose details were typed over. */
  site: string | undefined
}

interface ChangedProps {
  fields: AccountField[]
  now: ShownAccount
  onKeep: () => void
  onUse: () => void
}

/** What was changed elsewhere and here too: both are kept until the person chooses. */
function Changed({ fields, now, onKeep, onUse }: ChangedProps) {
  const { accountForm: words, common, siteForm } = useText()
  const { changed } = words
  const names: Record<AccountField, string> = {
    name: common.nickname,
    username: words.username,
    kind: words.howItSignsIn,
    password: common.password,
    code: words.codeKey,
    group: siteForm.group,
    env: siteForm.environment,
    domains: siteForm.domains,
  }
  const valueOf = (field: AccountField): string | null => {
    if (field === 'password' || field === 'code') return null
    if (field === 'kind') return now.kind === 'password' ? common.password : words.byEmail
    return String(now[field])
  }
  return (
    <div className="wide changed-elsewhere" role="alert">
      <strong>{changed.title}</strong>
      <ul>
        {fields.map((field) => {
          const value = valueOf(field)
          return (
            <li key={field}>
              {names[field]}
              {value !== null && <span>{value === '' ? changed.empty : changed.now(value)}</span>}
            </li>
          )
        })}
      </ul>
      <small>{changed.hint}</small>
      <div>
        <button type="button" className="secondary compact" onClick={onUse}>
          {changed.use}
        </button>
        <button type="button" className="secondary compact" onClick={onKeep}>
          {changed.keep}
        </button>
      </div>
    </div>
  )
}

/** Adds an account, or edits the one whose id is in `start`. */
export function AccountForm(props: Props) {
  const { start, sites, permissions, saved, level, isAsked, onClose } = props
  const { accountForm: words, common } = useText()
  const [address, setAddress] = useState(start.origin)
  const [edits, setEdits] = useState<Edits>({ fields: new Map(), site: undefined })
  const origin = siteOf(address) ?? ''
  const known = sites.find((site) => site.origin === origin || site.domains.includes(origin))
  const [allowAgent, setAllowAgent] = useState(false)
  const [error, setError] = useState('')
  const isEdit = start.id !== undefined
  const kept = isEdit ? words.keepSaved : ''
  // A field left alone shows the account as it is now.
  const now: ShownAccount = {
    name: saved?.name ?? start.name,
    username: saved?.username ?? start.username,
    kind: saved?.kind ?? start.kind,
    password: saved?.revisions?.password ?? 0,
    code: saved?.revisions?.code ?? 0,
    group: known?.group ?? '',
    env: known?.env ?? '',
    domains: known?.domains ?? [],
  }
  // What was typed is for one site: with the address of another, that one's details show instead.
  const isThisSite = edits.site === known?.origin
  const typed = (field: AccountField): string | undefined => edits.fields.get(field)?.value
  const typedOfSite = (field: 'group' | 'env' | 'domains'): string | undefined =>
    isThisSite ? typed(field) : undefined
  const siteText: SiteText = {
    group: typedOfSite('group') ?? now.group,
    env: typedOfSite('env') ?? now.env,
    domains: typedOfSite('domains') ?? textOf(now).domains,
  }
  const isSiteTyped = (['group', 'env', 'domains'] as const).some(
    (field) => typedOfSite(field) !== undefined,
  )
  const shown: ShownAccount = { ...now }
  for (const [field, { was }] of edits.fields) Object.assign(shown, { [field]: was[field] })
  const kind = typed('kind')
  const form: LoginForm = {
    ...(start.id !== undefined && { id: start.id }),
    origin: address,
    name: typed('name') ?? now.name,
    username: typed('username') ?? now.username,
    kind: kind === 'password' || kind === 'email' ? kind : now.kind,
    password: typed('password') ?? '',
    code: typed('code') ?? '',
    ...(isSiteTyped && { site: detailsOf(siteText) }),
    ...(isEdit && { shown }),
  }
  const conflicts = saved ? conflictsOf(form, shown, now) : []
  const type = (field: AccountField, value: string, site?: string): void => {
    setEdits((before) => {
      const fields = new Map(before.fields)
      const was = fields.get(field)?.was ?? now
      // Back to what it showed is no change.
      const isBack =
        field === 'password' || field === 'code'
          ? value === ''
          : value === (field === 'domains' ? textOf(was).domains : was[field])
      if (isBack) fields.delete(field)
      else fields.set(field, { value, was })
      return { fields, site: site ?? before.site }
    })
  }
  const field = (key: 'name' | 'username' | 'password' | 'code') => ({
    value: form[key],
    spellCheck: false,
    autoComplete: 'off',
    onChange: (event: { target: { value: string } }) => {
      type(key, event.target.value)
    },
  })
  return (
    <form
      className="card account-form"
      onSubmit={(event) => {
        event.preventDefault()
        if (conflicts.length > 0) return
        setError('')
        window.browser
          .run({ type: 'save-login', form, allowAgent: isAsked && allowAgent })
          .then(onClose, (failure: unknown) => {
            setError(messageOf(failure))
          })
      }}
    >
      <label>
        {common.site}
        <input
          value={address}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => {
            setAddress(event.target.value)
          }}
          placeholder="dev.example.com"
          disabled={isEdit}
          autoFocus={start.origin === ''}
        />
      </label>
      <label>
        {common.nickname}
        <input
          {...field('name')}
          placeholder="admin"
          autoFocus={start.origin !== '' && start.name === ''}
        />
        <small>{words.nicknameHint}</small>
      </label>
      <fieldset className="wide">
        <legend>{words.howItSignsIn}</legend>
        <div className="segments">
          {(['password', 'email'] as const).map((kind) => (
            <label key={kind}>
              <input
                type="radio"
                name="kind"
                checked={form.kind === kind}
                onChange={() => {
                  type('kind', kind)
                }}
              />
              {kind === 'password' ? common.password : words.byEmail}
            </label>
          ))}
        </div>
      </fieldset>
      <label className={form.kind === 'email' ? 'wide' : ''}>
        <span>
          {words.username} {form.kind === 'password' && <em>{words.usernameHint}</em>}
        </span>
        <input
          {...field('username')}
          autoFocus={!isEdit && start.name !== '' && start.username === ''}
        />
      </label>
      {form.kind === 'password' && (
        <label>
          {common.password}
          <SecretInput
            {...field('password')}
            placeholder={kept}
            autoFocus={isEdit || start.username !== ''}
          />
        </label>
      )}
      <label className="wide">
        <span>
          {words.codeKey} <em>{words.optional}</em>
        </span>
        <input {...field('code')} type="password" placeholder={kept} />
        <small>{words.codeKeyHint}</small>
      </label>
      <div className="wide form-part">
        <h2>{common.site}</h2>
        <small>{words.siteHint}</small>
      </div>
      <SiteFields
        value={siteText}
        sites={sites}
        onChange={(text) => {
          for (const key of ['group', 'env', 'domains'] as const) {
            if (text[key] !== siteText[key]) type(key, text[key], known?.origin)
          }
        }}
      />
      {start.id !== undefined && (
        <Access permissions={permissions} level={level} isByAgent={saved?.byAgent === true} />
      )}
      {isAsked && (
        <label className="check wide">
          <input
            type="checkbox"
            checked={allowAgent}
            onChange={(event) => {
              setAllowAgent(event.target.checked)
            }}
          />
          {words.allowAgents}
        </label>
      )}
      {conflicts.length > 0 && (
        <Changed
          fields={conflicts}
          now={now}
          onKeep={() => {
            setEdits((before) => {
              const fields = new Map(before.fields)
              for (const name of conflicts) {
                const edit = fields.get(name)
                if (edit) fields.set(name, { ...edit, was: now })
              }
              return { ...before, fields }
            })
          }}
          onUse={() => {
            setEdits((before) => {
              const fields = new Map(before.fields)
              for (const name of conflicts) fields.delete(name)
              return { ...before, fields }
            })
          }}
        />
      )}
      <div className="actions wide">
        {error && <p role="alert">{error}</p>}
        <button type="button" className="secondary" onClick={onClose}>
          {common.cancel}
        </button>
        <button className="primary" disabled={conflicts.length > 0}>
          {words.save}
        </button>
      </div>
    </form>
  )
}
