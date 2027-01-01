import { useState } from 'react'
import { nicknameOf, ownerOf, type LoginAnswer, type SavePrompt } from '../shared/logins.ts'
import { visible } from '../shared/unseen.ts'
import { AccountName } from './AccountName.tsx'
import { SpelledOut } from './SpelledOut.tsx'
import { KEY } from './icons.tsx'
import { messageOf } from './message-of.ts'
import { Monogram } from './Monogram.tsx'
import { useText } from './text.ts'
import { useReady } from './use-ready.ts'

/** What the person typed in the card. */
export interface SaveDraft {
  username: string
  name: string
}

/** Offers to keep the account the person just signed in with, out of reach of any page. */
export function SaveCard({
  prompt,
  draft,
  onDraft,
}: {
  prompt: SavePrompt
  draft: SaveDraft | undefined
  onDraft: (draft: SaveDraft) => void
}) {
  const { accountForm, accounts, ask, common, save } = useText()
  const [username, setUsername] = useState(draft?.username ?? prompt.username)
  const [name, setName] = useState(draft?.name ?? '')
  const [error, setError] = useState('')
  const { host } = new URL(prompt.origin)
  const isNew = prompt.kind === 'save'
  const isCopy = prompt.isCopy === true
  // The account a new password is written over before anything is typed: another prompt may change it.
  const asksOver =
    prompt.kind === 'save' && prompt.hasPassword && !isCopy
      ? ownerOf(prompt.accounts ?? [], prompt.username, '')?.id
      : undefined
  // The button may change its word under the pointer: the second click of a double one is not taken.
  const isReady = useReady(`${String(isCopy)} ${asksOver ?? ''}`)
  const byEmail = isNew && !prompt.hasPassword
  // The saved account whose password saving would change, by the rule of the write.
  const owner =
    prompt.kind === 'save' && prompt.hasPassword && !isCopy
      ? ownerOf(prompt.accounts ?? [], username, name)
      : undefined
  // Only a saved password can be replaced.
  const replaces =
    prompt.kind === 'update' ? !isCopy && prompt.hasSavedPassword : owner?.hasSavedPassword
  const ownerMark = owner?.agentMark ? accounts.agentMarks[owner.agentMark] : ''
  const answer = (given: LoginAnswer): void => {
    if (!isReady) return
    window.browser
      .run({ type: 'answer-login', id: prompt.id, answer: given })
      .catch((failure: unknown) => {
        setError(messageOf(failure))
      })
  }
  return (
    <section
      className="overlay-surface ask-card"
      role="dialog"
      aria-labelledby="ask"
      aria-describedby="why"
    >
      <header>
        <span className="ask-key">{KEY}</span>
        <h1 id="ask">{isNew && !owner ? save.account : save.update}</h1>
      </header>
      <div className="ask-account whole">
        <Monogram host={host} />
        <div>
          <strong className="label">
            {isNew ? <bdi>{host}</bdi> : <AccountName name={prompt.name} />}
          </strong>
          <span className="label">
            {owner ? (
              <>
                {ownerMark && `${ownerMark} · `}
                <AccountName name={owner.name} />
              </>
            ) : isNew ? (
              byEmail ? (
                save.byEmail
              ) : (
                `${common.password} ••••••••`
              )
            ) : (
              <>
                {prompt.username !== '' && (
                  <>
                    <AccountName name={prompt.username} /> ·{' '}
                  </>
                )}
                <bdi>{host}</bdi>
              </>
            )}
          </span>
          {prompt.kind === 'update' && prompt.agentMark && (
            <span className="label">{accounts.agentMarks[prompt.agentMark]}</span>
          )}
        </div>
      </div>
      <form
        className="ask-fields"
        onSubmit={(event) => {
          event.preventDefault()
          answer(isNew ? { type: 'save', username, name, over: owner } : { type: 'now', isCopy })
        }}
      >
        {isNew && (
          <>
            <label>
              {accountForm.username}
              <input
                value={username}
                required={byEmail}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => {
                  setUsername(event.target.value)
                  onDraft({ username: event.target.value, name })
                }}
              />
              {/* As typed in the page, by the person or by an agent before them. */}
              <SpelledOut label={accountForm.username} value={username} />
            </label>
            <label>
              {common.nickname}
              <input
                value={name}
                placeholder={visible(owner?.name ?? nicknameOf(username, prompt.origin))}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => {
                  setName(event.target.value)
                  onDraft({ username, name: event.target.value })
                }}
              />
            </label>
          </>
        )}
        <p id="why">{isNew && prompt.username === '' ? save.noUsername : save.why}</p>
        {prompt.kind === 'save' && !!prompt.saved && (
          <p className="ask-scope">{ask.addSaved(prompt.saved)}</p>
        )}
        {isCopy && <p className="ask-scope">{save.asCopy}</p>}
        {replaces && <p className="ask-scope">{save.replaces}</p>}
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
          <button className="primary ask-save">
            {(isNew && !owner) || isCopy ? save.saveButton : save.updateButton}
          </button>
        </footer>
      </form>
    </section>
  )
}
