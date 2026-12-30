import { useLayoutEffect, useState } from 'react'
import { isAgentPrompt, type AgentPrompt, type LoginAnswer } from '../shared/logins.ts'
import { AskedAccount } from './AskedAccount.tsx'
import { colorOf } from './agent-status.ts'
import { FILE, KEY } from './icons.tsx'
import { messageOf } from './message-of.ts'
import { Monogram } from './Monogram.tsx'
import { PermissionCard } from './PermissionCard.tsx'
import { SaveCard } from './SaveCard.tsx'
import { useReady } from './use-ready.ts'
import type { Texts } from '../shared/i18n/en.ts'
import type { BrowserState } from '../shared/types.ts'
import { useText } from './text.ts'

const isOwnComputer = (host: string): boolean =>
  /^(localhost|127\.[\d.]+|\[::1\]|.*\.localhost)(:\d+)?$/.test(host)

function wordsOf(prompt: AgentPrompt, { ask }: Texts): { title: string; why: string } {
  const { agent } = prompt
  switch (prompt.kind) {
    case 'use':
      return { title: ask.use(agent), why: ask.useWhy(agent) }
    case 'files':
      return { title: ask.files(agent, prompt.paths.length), why: ask.filesWhy }
    case 'add':
      return { title: ask.add(agent), why: ask.addWhy(agent) }
    case 'new':
      return { title: ask.new(agent), why: ask.newWhy(agent) }
    case 'change':
      return { title: ask.change(agent), why: ask.changeWhy(agent) }
  }
}

function Card({ prompt }: { prompt: AgentPrompt }) {
  const texts = useText()
  const { ask } = texts
  const isReady = useReady()
  const [error, setError] = useState('')
  const { origin } = prompt
  const { host, protocol } = new URL(origin)
  const { title, why } = wordsOf(prompt, texts)
  const button = (
    label: string,
    type: Exclude<LoginAnswer['type'], 'save' | 'fill'>,
    look = 'secondary',
  ) => (
    <button
      className={look}
      onClick={() => {
        if (!isReady) return
        window.browser
          .run({ type: 'answer-login', id: prompt.id, answer: { type } })
          .catch((failure: unknown) => {
            setError(messageOf(failure))
          })
      }}
    >
      {label}
    </button>
  )
  return (
    <section className="ask-card" role="alertdialog" aria-labelledby="ask" aria-describedby="why">
      <header>
        <span className="ask-key">{prompt.kind === 'files' ? FILE : KEY}</span>
        <div>
          <h1 id="ask">{title}</h1>
          <p className="label">{'folder' in prompt ? ask.worksIn(prompt.folder) : ask.waiting}</p>
        </div>
      </header>
      <div className="ask-account">
        <Monogram host={host} />
        <div>
          <strong className="label">{prompt.kind === 'files' ? host : prompt.name}</strong>
          {prompt.kind !== 'files' && (
            <span className="label">
              {prompt.kind === 'new' ? `${prompt.username} · ${host}` : host}
            </span>
          )}
        </div>
        {'env' in prompt && prompt.env && <span className="ask-env">{prompt.env}</span>}
      </div>
      {prompt.kind === 'files' && (
        <ul className="ask-files">
          {prompt.paths.map((path) => (
            <li key={path}>{path}</li>
          ))}
        </ul>
      )}
      <p id="why">{why}</p>
      {protocol === 'http:' && !isOwnComputer(host) && (
        <p className="ask-warning">{ask.notEncrypted}</p>
      )}
      {error && <p role="alert">{error}</p>}
      {prompt.kind === 'add' ? (
        <AskedAccount prompt={prompt} />
      ) : (
        <footer>
          {button(ask.deny, 'no')}
          {prompt.kind === 'use' && button(ask.always, 'always')}
          {prompt.kind === 'new' && button(ask.alwaysHere, 'always')}
          {button(ask.yes[prompt.kind], 'now', 'primary')}
        </footer>
      )}
    </section>
  )
}

/** What an agent asks about accounts, or a site about this computer, or an offer to save, in a view of its own above the page. */
export function AskCard({ state }: { state: BrowserState }) {
  // Only as tall as the card, so it never covers more of the page.
  useLayoutEffect(() => {
    const height = document.getElementById('root')?.offsetHeight ?? 0
    void window.browser.run({ type: 'ask-size', height })
  })
  const prompt = state.loginPrompt
  if (!prompt || !isAgentPrompt(prompt)) {
    if (!state.prompt && !prompt) return null
    return (
      <div className="ask">
        {state.prompt ? (
          <PermissionCard key={state.prompt.id} prompt={state.prompt} />
        ) : (
          prompt && <SaveCard key={prompt.id} prompt={prompt} />
        )}
      </div>
    )
  }
  const agent = state.agents.find((one) => one.name === prompt.agent)
  return (
    <div className="ask" style={agent && colorOf(agent)}>
      <Card key={prompt.id} prompt={prompt} />
    </div>
  )
}
