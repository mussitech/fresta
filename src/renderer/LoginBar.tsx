import { useState } from 'react'
import type { LoginAnswer, SavePrompt } from '../shared/logins.ts'
import { messageOf } from './message-of.ts'

const hostOf = (origin: string): string => new URL(origin).host

function Question({ prompt }: { prompt: SavePrompt }) {
  const site = <strong>{hostOf(prompt.origin)}</strong>
  switch (prompt.kind) {
    case 'update':
      return (
        <>
          Save the new password of <strong>{prompt.name}</strong> for {site}?
        </>
      )
    case 'save':
      return (
        <>
          Save {prompt.username ? <strong>{prompt.username}</strong> : 'the password'} for {site}
          {prompt.hasPassword ? '' : ' (signs in by email)'}? Agents will know it by this nickname:
        </>
      )
  }
}

/** Offers to keep an account, in the toolbar, where no page can imitate it. */
export function LoginBar({ prompt }: { prompt: SavePrompt }) {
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
          aria-label="Nickname"
          value={name}
          spellCheck={false}
          onChange={(event) => {
            setName(event.target.value)
          }}
        />
      )}
      {button('Not now', { type: 'no' })}
      {prompt.kind === 'update' && button('Update', { type: 'now' }, 'primary')}
      {prompt.kind === 'save' && (
        <button className="primary" disabled={name.trim() === ''}>
          Save
        </button>
      )}
    </form>
  )
}
