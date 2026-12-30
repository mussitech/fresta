import { useState } from 'react'
import type { LoginAnswer, SavePrompt } from '../shared/logins.ts'
import { messageOf } from './message-of.ts'
import { useText } from './text.ts'

const hostOf = (origin: string): string => new URL(origin).host

function Question({ prompt }: { prompt: SavePrompt }) {
  const { save } = useText()
  const site = <strong key="site">{hostOf(prompt.origin)}</strong>
  const who = (name: string) => <strong key="who">{name}</strong>
  switch (prompt.kind) {
    case 'update':
      return save.update(who(prompt.name), site)
    case 'save':
      return save.account(prompt.username ? who(prompt.username) : null, site, !prompt.hasPassword)
  }
}

/** Offers to keep an account, in the toolbar, where no page can imitate it. */
export function LoginBar({ prompt }: { prompt: SavePrompt }) {
  const { common, save } = useText()
  const [name, setName] = useState(prompt.kind === 'save' ? prompt.suggestion : '')
  const [error, setError] = useState('')
  const answer = (given: LoginAnswer): void => {
    window.browser
      .run({ type: 'answer-login', id: prompt.id, answer: given })
      .catch((failure: unknown) => {
        setError(messageOf(failure))
      })
  }
  const button = (label: string, given: LoginAnswer, look = 'secondary') => (
    <button
      type="button"
      className={look}
      onClick={() => {
        answer(given)
      }}
    >
      {label}
    </button>
  )
  return (
    <form
      className="address-row login-bar"
      role="alert"
      onSubmit={(event) => {
        event.preventDefault()
        answer({ type: 'save', name })
      }}
    >
      <p className="prompt">{error || <Question prompt={prompt} />}</p>
      {prompt.kind === 'save' && (
        <input
          aria-label={common.nickname}
          value={name}
          spellCheck={false}
          onChange={(event) => {
            setName(event.target.value)
          }}
        />
      )}
      {button(common.notNow, { type: 'no' })}
      {prompt.kind === 'update' && button(save.updateButton, { type: 'now' }, 'primary')}
      {prompt.kind === 'save' && (
        <button className="primary" disabled={name.trim() === ''}>
          {save.saveButton}
        </button>
      )}
    </form>
  )
}
