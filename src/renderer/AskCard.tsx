import { useEffect, useLayoutEffect, useState } from 'react'
import { isAgentPrompt, type AgentPrompt, type LoginAnswer } from '../shared/logins.ts'
import type { BrowserState } from '../shared/types.ts'
import { colorOf } from './agent-status.ts'
import { FILE, KEY } from './icons.tsx'
import { messageOf } from './message-of.ts'
import { Monogram } from './Monogram.tsx'
import { useReady } from './use-ready.ts'

const YES = { use: 'Allow this session', files: 'Send', add: 'Add account' }
const isOwnComputer = (host: string): boolean =>
  /^(localhost|127\.[\d.]+|\[::1\]|.*\.localhost)(:\d+)?$/.test(host)

function wordsOf(prompt: AgentPrompt): { title: string; why: string } {
  const { agent } = prompt
  switch (prompt.kind) {
    case 'use':
      return {
        title: `Let ${agent} sign in?`,
        why: `The browser types the password; ${agent} never sees it. Once signed in, it can act as this account.`,
      }
    case 'files':
      return {
        title: prompt.paths.length === 1 ? `Let ${agent} send a file?` : `Let ${agent} send files?`,
        why: 'The site will have a copy. Allow it only if you expected this.',
      }
    case 'add':
      return {
        title: `${agent} needs an account`,
        why: `You fill it in here, inside the browser. ${agent} never sees the password.`,
      }
  }
}

function Card({ prompt }: { prompt: AgentPrompt }) {
  const isReady = useReady()
  const [error, setError] = useState('')
  const { origin } = prompt
  const { host, protocol } = new URL(origin)
  const { title, why } = wordsOf(prompt)
  const button = (
    label: string,
    type: Exclude<LoginAnswer['type'], 'save'>,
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
          <p className="label">
            {prompt.kind === 'use'
              ? `It works in ${prompt.folder}`
              : 'It is waiting for your answer'}
          </p>
        </div>
      </header>
      <div className="ask-account">
        <Monogram host={host} />
        <div>
          <strong className="label">{prompt.kind === 'files' ? host : prompt.name}</strong>
          {prompt.kind !== 'files' && <span className="label">{host}</span>}
        </div>
        {prompt.kind === 'use' && prompt.env && <span className="ask-env">{prompt.env}</span>}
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
        <p className="ask-warning">
          This site is not encrypted: others on the network can read it.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <footer>
        {button(prompt.kind === 'add' ? 'Not now' : "Don't allow", 'no')}
        {prompt.kind === 'use' && button('Always allow', 'always')}
        {button(YES[prompt.kind], 'now', 'primary')}
      </footer>
    </section>
  )
}

/** What an agent asks about accounts, in a view of its own above the page. */
export function AskCard() {
  const [state, setState] = useState<BrowserState | null>(null)
  useEffect(() => {
    const unsubscribe = window.browser.onState(setState)
    void window.browser.getState().then(setState)
    return unsubscribe
  }, [])
  // Only as tall as the card, so it never covers more of the page.
  useLayoutEffect(() => {
    const height = document.getElementById('root')?.offsetHeight ?? 0
    void window.browser.run({ type: 'ask-size', height })
  })
  const prompt = state?.loginPrompt
  if (!prompt || !isAgentPrompt(prompt)) return null
  const agent = state.agents.find((one) => one.name === prompt.agent)
  return (
    <div className="ask" style={agent && colorOf(agent)}>
      <Card key={prompt.id} prompt={prompt} />
    </div>
  )
}
