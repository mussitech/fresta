import { useState } from 'react'
import { siteOf, type AgentPermission, type LoginForm, type SiteInfo } from '../shared/logins.ts'
import type { AgentAccounts } from '../shared/settings.ts'
import { ORBIT } from './icons.tsx'
import { messageOf } from './message-of.ts'
import { Monogram } from './Monogram.tsx'
import { agentOf } from './PermissionRecord.tsx'
import { SecretInput } from './SecretInput.tsx'
import { detailsOf, SiteFields, textOf, type SiteText } from './SiteFields.tsx'
import { useText } from './text.ts'

interface Props {
  start: LoginForm
  sites: SiteInfo[]
  /** What lets agents use it without asking. */
  permissions: AgentPermission[]
  /** What Settings, Agents lets every agent do with accounts. */
  level: AgentAccounts
  /** An agent created the account being edited. */
  isByAgent: boolean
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
          onClick={() => void window.browser.run({ type: 'open-settings', section: 'agents' })}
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

/** Adds an account, or edits the one whose id is in `start`. */
export function AccountForm(props: Props) {
  const { start, sites, permissions, isByAgent, level, isAsked, onClose } = props
  const { accountForm: words, common } = useText()
  const [form, setForm] = useState(start)
  const origin = siteOf(form.origin) ?? ''
  const known = sites.find((site) => site.origin === origin || site.domains.includes(origin))
  // What was typed is for one site: with the address of another, that one's details show instead.
  const [typed, setTyped] = useState<{ site: string | undefined; text: SiteText } | null>(null)
  const siteText = typed && typed.site === known?.origin ? typed.text : null
  const [allowAgent, setAllowAgent] = useState(false)
  const [error, setError] = useState('')
  const isEdit = start.id !== undefined
  const kept = isEdit ? words.keepSaved : ''
  const field = (key: 'origin' | 'name' | 'username' | 'password' | 'code') => ({
    value: form[key],
    spellCheck: false,
    autoComplete: 'off',
    onChange: (event: { target: { value: string } }) => {
      setForm({ ...form, [key]: event.target.value })
    },
  })
  return (
    <form
      className="card account-form"
      onSubmit={(event) => {
        event.preventDefault()
        window.browser
          .run({
            type: 'save-login',
            form: siteText ? { ...form, site: detailsOf(siteText) } : form,
            allowAgent: isAsked && allowAgent,
          })
          .then(onClose, (failure: unknown) => {
            setError(messageOf(failure))
          })
      }}
    >
      <label>
        {common.site}
        <input
          {...field('origin')}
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
                  setForm({ ...form, kind })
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
        value={siteText ?? textOf(known)}
        sites={sites}
        onChange={(text) => {
          setTyped({ site: known?.origin, text })
        }}
      />
      {start.id !== undefined && (
        <Access permissions={permissions} level={level} isByAgent={isByAgent} />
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
      <div className="actions wide">
        {error && <p role="alert">{error}</p>}
        <button type="button" className="secondary" onClick={onClose}>
          {common.cancel}
        </button>
        <button className="primary">{words.save}</button>
      </div>
    </form>
  )
}
