import { useState } from 'react'
import { siteOf, type LoginForm, type SiteInfo } from '../shared/logins.ts'
import { CLOSE } from './icons.tsx'
import { messageOf } from './message-of.ts'
import { Monogram } from './Monogram.tsx'
import { detailsOf, SiteFields, textOf, type SiteText } from './SiteFields.tsx'
import { useText } from './text.ts'

interface Props {
  start: LoginForm
  sites: SiteInfo[]
  /** The agents that use it without asking. */
  allowed: string[]
  /** Whether an agent is waiting for this account. */
  isAsked: boolean
  onClose: () => void
}

/** Takes effect at once: it does not wait for the form to be saved. */
function Grants({ id, allowed }: { id: string; allowed: string[] }) {
  const { accountForm: words } = useText()
  if (allowed.length === 0) return null
  return (
    <ul className="wide grants">
      {allowed.map((agent) => {
        const [name = agent, ...project] = agent.split(' in ')
        return (
          <li key={agent}>
            <Monogram host={name} />
            <span className="grant">
              <strong className="label">{name}</strong>
              <small className="label">{project.join(' in ')}</small>
            </span>
            <button
              type="button"
              className="icon remove"
              aria-label={words.revoke(name)}
              title={words.revokeHint}
              onClick={() => void window.browser.run({ type: 'revoke-login', id, agent })}
            >
              {CLOSE}
            </button>
          </li>
        )
      })}
    </ul>
  )
}

/** Adds an account, or edits the one whose id is in `start`. */
export function AccountForm({ start, sites, allowed, isAsked, onClose }: Props) {
  const { accountForm: words, common } = useText()
  const [form, setForm] = useState(start)
  const origin = siteOf(form.origin) ?? ''
  const known = sites.find((site) => site.origin === origin || site.domains.includes(origin))
  // What was typed is for one site: with the address of another, that one's details show instead.
  const [typed, setTyped] = useState<{ site: string | undefined; text: SiteText } | null>(null)
  const siteText = typed && typed.site === known?.origin ? typed.text : null
  const [allowAgent, setAllowAgent] = useState(true)
  const [isShown, setShown] = useState(false)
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
          <span className="secret">
            <input
              {...field('password')}
              type={isShown ? 'text' : 'password'}
              placeholder={kept}
              autoFocus={isEdit || start.username !== ''}
            />
            <button
              type="button"
              onClick={() => {
                setShown(!isShown)
              }}
            >
              {isShown ? words.hide : words.show}
            </button>
          </span>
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
        <>
          <div className="wide form-part">
            <h2>{words.agentAccess}</h2>
            <small>{allowed.length > 0 ? words.someAllowed : words.noneAllowed}</small>
          </div>
          <Grants id={start.id} allowed={allowed} />
        </>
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
          {words.allowAsker}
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
