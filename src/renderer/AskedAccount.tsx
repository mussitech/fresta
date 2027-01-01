import { useState } from 'react'
import type { AgentPrompt } from '../shared/logins.ts'
import { messageOf } from './message-of.ts'
import { SecretInput } from './SecretInput.tsx'
import { SpelledOut } from './SpelledOut.tsx'
import { useText } from './text.ts'
import { useReady } from './use-ready.ts'

type Prompt = Extract<AgentPrompt, { kind: 'add' }>

/** The account an agent asked for, saved right on the card. */
export function AskedAccount({ prompt }: { prompt: Prompt }) {
  const { accountForm: words, ask, common } = useText()
  const isReady = useReady()
  const [username, setUsername] = useState(prompt.username)
  const [password, setPassword] = useState('')
  const [allowAgents, setAllowAgents] = useState(false)
  const [error, setError] = useState('')
  const [name, setName] = useState(prompt.name)
  // Asked only once the agent's nickname did not get in: what was typed stays, under another.
  const isNameAsked = error !== '' && prompt.isNameTaken === true
  const answer = (given: { type: 'no' | 'now' } | { type: 'fill' }): void => {
    if (!isReady) return
    window.browser
      .run({
        type: 'answer-login',
        id: prompt.id,
        answer:
          given.type === 'fill'
            ? { type: 'fill', username, password, allowAgents, ...(isNameAsked && { name }) }
            : given,
      })
      .catch((failure: unknown) => {
        setError(messageOf(failure))
      })
  }
  return (
    <form
      className="ask-fields"
      onSubmit={(event) => {
        event.preventDefault()
        if (password !== '') answer({ type: 'fill' })
      }}
    >
      <input
        aria-label={words.username}
        placeholder={words.username}
        value={username}
        spellCheck={false}
        autoComplete="off"
        autoFocus={prompt.username === ''}
        onChange={(event) => {
          setUsername(event.target.value)
        }}
      />
      <SpelledOut label={words.username} value={username} />
      <SecretInput
        aria-label={common.password}
        placeholder={common.password}
        value={password}
        spellCheck={false}
        autoComplete="off"
        autoFocus={prompt.username !== ''}
        onChange={(event) => {
          setPassword(event.target.value)
        }}
      />
      {isNameAsked && (
        <label>
          {common.nickname}
          <input
            value={name}
            spellCheck={false}
            autoComplete="off"
            autoFocus
            onChange={(event) => {
              setName(event.target.value)
            }}
          />
          <SpelledOut label={common.nickname} value={name} />
        </label>
      )}
      <label className="check">
        <input
          type="checkbox"
          checked={allowAgents}
          onChange={(event) => {
            setAllowAgents(event.target.checked)
          }}
        />
        {words.allowAgents}
      </label>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            answer({ type: 'no' })
          }}
        >
          {common.notNow}
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            answer({ type: 'now' })
          }}
        >
          {ask.moreOptions}
        </button>
        <button className="primary" disabled={password === ''}>
          {ask.yes.add}
        </button>
      </footer>
    </form>
  )
}
