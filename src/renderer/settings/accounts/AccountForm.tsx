import { useEffect, useRef, useState } from 'react'
import {
  othersOnHost,
  siteOf,
  signInAccessOf,
  type AccessScreen,
  conflictsOf,
  editedSignIn,
  typedInto,
  type AccountField,
  type AgentPermission,
  type Edits as FieldEdits,
  type LoginForm,
  type LoginInfo,
  type ShownAccount,
  type SiteInfo,
} from '../../../shared/logins.ts'
import type { AgentAccounts } from '../../../shared/settings.ts'
import { quotedName } from '../../../shared/unseen.ts'
import { AccountName } from '../../AccountName.tsx'
import { FileName } from '../../FileName.tsx'
import { ORBIT } from '../../icons.tsx'
import { isolated } from '../../isolated.tsx'
import { messageOf } from '../../message-of.ts'
import { Monogram } from '../../Monogram.tsx'
import { SecretInput } from '../../SecretInput.tsx'
import { SpelledOut } from '../../SpelledOut.tsx'
import { detailsOf, SiteFields, textOf, type SiteText } from './SiteFields.tsx'
import { useText } from '../../text.ts'
import { useMounted } from '../../useMounted.ts'
import { useSettingsTitles } from '../titles.ts'

interface Props {
  start: LoginForm
  sites: SiteInfo[]
  /** Every saved account, for what an asked one is told of its site. */
  logins: LoginInfo[]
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
  login: Pick<LoginInfo, 'id' | 'origin' | 'byAgent'>
}

/** Who gets in without asking. It only shows: permissions live in Settings, Agents. */
function Access({ permissions, level, login }: AccessProps) {
  const { accountForm, agents, locale } = useText()
  const words = accountForm.access
  const titles = useSettingsTitles()
  const { record, may } = agents
  const dateOf = (at: number): string =>
    new Date(at).toLocaleDateString(locale, { dateStyle: 'medium' })
  const { isChosen, grants, screens } = signInAccessOf(permissions, login, level)
  // With nothing that allows, the general choice is where to start.
  const places: AccessScreen[] = screens.length > 0 ? screens : ['agents/accounts']
  const [first = '', second] = places.map((place) => titles.screens[place])
  const change = second === undefined ? words.change(first) : words.changeBoth(first, second)
  return (
    <>
      <div className="wide form-part access-head">
        <div>
          <h2>{words.title}</h2>
          <small>{screens.length === 0 ? words.none : change}</small>
        </div>
        <div className="access-places">
          {places.map((place) => (
            <button
              key={place}
              type="button"
              className="secondary compact"
              onClick={() => void window.browser.run({ type: 'open-settings', section: place })}
            >
              {words.open(titles.screens[place])}
            </button>
          ))}
        </div>
      </div>
      {screens.length > 0 && (
        <ul className="wide grants">
          {isChosen && (
            <li className="who-row">
              <span className="permission-icon">{ORBIT}</span>
              <span className="grant">
                <strong>{record.allAgents}</strong>
                <small>{may.account[level].name}</small>
              </span>
              <span className="chip">{words.general}</span>
            </li>
          )}
          {grants.map(({ id, action, agent, at }) => (
            <li key={id} className="who-row">
              {agent ? (
                <Monogram host={agent.name} />
              ) : (
                <span className="permission-icon">{ORBIT}</span>
              )}
              <span className="grant">
                <strong>{agent ? <bdi>{agent.name}</bdi> : record.allAgents}</strong>
                {agent ? (
                  <small>
                    <FileName name={agent.folder} /> · {at === null ? record.undated : dateOf(at)}
                  </small>
                ) : (
                  <small>
                    {action === 'create' && `${record.create} · `}
                    {at === null ? record.undated : words.since(dateOf(at))}
                  </small>
                )}
              </span>
              <span className="chip">{agent ? words.account : words.site}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

interface Edits {
  fields: FieldEdits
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
    // Only read here: the fields below keep what was typed, as it was typed.
    return quotedName(String(now[field]), '')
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
              {value !== null && (
                <span>
                  {value === ''
                    ? changed.empty
                    : isolated(changed.now(value), [value], (name) => <AccountName name={name} />)}
                </span>
              )}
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
  const { start, sites, logins, permissions, saved, level, isAsked, onClose } = props
  const { accountForm: words, ask, common } = useText()
  const [address, setAddress] = useState(start.origin)
  const [edits, setEdits] = useState<Edits>({ fields: new Map(), site: undefined })
  const origin = siteOf(address) ?? ''
  const known = sites.find((site) => site.origin === origin || site.domains.includes(origin))
  const [allowAgent, setAllowAgent] = useState(false)
  const [error, setError] = useState('')
  // What the person is saving comes back as the saved account: that is not a change elsewhere.
  const [isSaving, setSaving] = useState(false)
  const save = useRef<HTMLButtonElement>(null)
  const isMounted = useMounted()
  /** A choice was made in the box of what changed elsewhere, which goes away with it. */
  const isResolved = useRef(false)
  const isEdit = start.id !== undefined
  // Asked for by an agent: as its card did, the form says what the site typed here already has.
  // Counted among those there when it opened: the one it saves is not another.
  const [before] = useState(logins)
  const isCounted = isAsked && !isEdit
  const others = isCounted
    ? othersOnHost({ id: '', origin: known?.origin ?? origin }, before).length
    : 0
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
  const { kind, password, shown } = editedSignIn(edits.fields, now)
  const form: LoginForm = {
    ...(start.id !== undefined && { id: start.id }),
    origin: address,
    name: typed('name') ?? now.name,
    username: typed('username') ?? now.username,
    kind,
    password,
    code: typed('code') ?? '',
    ...(isSiteTyped && { site: detailsOf(siteText) }),
    ...(isEdit && { shown }),
  }
  const conflicts = saved && !isSaving ? conflictsOf(form, shown, now) : []
  useEffect(() => {
    if (!isResolved.current || conflicts.length > 0) return
    isResolved.current = false
    save.current?.focus()
  })
  /** The edits behind a conflict: how it signs in and the password go together. */
  const behind = (names: AccountField[]): AccountField[] =>
    names.includes('kind') || names.includes('password') ? [...names, 'kind', 'password'] : names
  const type = (field: AccountField, value: string, site?: string): void => {
    const shows = (account: ShownAccount): string =>
      field === 'domains' ? textOf(account).domains : String(account[field])
    setEdits((before) => ({
      fields: typedInto(before.fields, field, value, now, shows),
      site: site ?? before.site,
    }))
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
        if (conflicts.length > 0 || isSaving) return
        setError('')
        setSaving(true)
        window.browser.run({ type: 'save-login', form, allowAgent: isAsked && allowAgent }).then(
          () => {
            // Left meanwhile: what is on the screen now may be another account, half typed.
            if (isMounted.current) onClose()
          },
          (failure: unknown) => {
            setSaving(false)
            setError(messageOf(failure))
          },
        )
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
        {/* Its line stays while the address is typed, so that nothing below moves. */}
        {isCounted && <small>{others > 0 ? ask.addSaved(others) : '\u00a0'}</small>}
      </label>
      <label>
        {common.nickname}
        <input
          {...field('name')}
          placeholder="admin"
          autoFocus={start.origin !== '' && start.name === ''}
        />
        <small>{words.nicknameHint}</small>
        <SpelledOut label={common.nickname} value={form.name} />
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
        <SpelledOut label={words.username} value={form.username} />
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
      {saved && <Access permissions={permissions} level={level} login={saved} />}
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
            isResolved.current = true
            setEdits((before) => {
              const fields = new Map(before.fields)
              for (const name of behind(conflicts)) {
                const edit = fields.get(name)
                if (edit) fields.set(name, { ...edit, was: now })
              }
              return { ...before, fields }
            })
          }}
          onUse={() => {
            isResolved.current = true
            setEdits((before) => {
              const fields = new Map(before.fields)
              for (const name of behind(conflicts)) fields.delete(name)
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
        <button ref={save} className="primary" disabled={conflicts.length > 0 || isSaving}>
          {words.save}
        </button>
      </div>
    </form>
  )
}
