import { useLayoutEffect, useState } from 'react'
import { isLocalHost } from '../shared/address.ts'
import { isAgentPrompt, type AgentPrompt, type LoginAnswer } from '../shared/logins.ts'
import { AskedAccount } from './AskedAccount.tsx'
import { colorOf, titleOf } from './agent-status.ts'
import { FILE, KEY } from './icons.tsx'
import { messageOf } from './message-of.ts'
import { Monogram } from './Monogram.tsx'
import { PermissionCard } from './PermissionCard.tsx'
import { SaveCard } from './SaveCard.tsx'
import { useReady } from './use-ready.ts'
import type { Texts } from '../shared/i18n/en.ts'
import type { BrowserState } from '../shared/types.ts'
import { useText } from './text.ts'

function wordsOf(
  prompt: AgentPrompt,
  agent: string,
  { ask }: Texts,
): { title: string; why: string } {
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

function Card({ prompt, agent }: { prompt: AgentPrompt; agent: string }) {
  const texts = useText()
  const { ask } = texts
  const isReady = useReady()
  const [error, setError] = useState('')
  const { origin } = prompt
  const parsed = URL.canParse(origin) ? new URL(origin) : null
  const host = parsed?.host ?? origin
  const hostname = parsed?.hostname ?? ''
  const protocol = parsed?.protocol ?? ''
  const { title, why } = wordsOf(prompt, agent, texts)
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
      {protocol === 'http:' && !isLocalHost(hostname) && (
        <p className="ask-warning">{ask.notEncrypted}</p>
      )}
      {error && <p role="alert">{error}</p>}
      {prompt.kind === 'add' ? (
        <AskedAccount prompt={prompt} />
      ) : (
        <footer>
          {button(ask.deny, 'no')}
          {prompt.kind === 'use' && button(ask.always, 'always')}
          {(prompt.kind === 'new' || prompt.kind === 'files') && button(ask.alwaysHere, 'always')}
          {button(ask.yes[prompt.kind], 'now', 'primary')}
        </footer>
      )}
    </section>
  )
}

function fitView(): void {
  const height = document.getElementById('root')?.offsetHeight ?? 0
  void window.browser.run({ type: 'ask-size', height })
}

/** What an agent asks about accounts, or a site about this computer, or an offer to save, in a view of its own above the page. */
export function AskCard({ state }: { state: BrowserState }) {
  // Only as tall as the card, so it never covers more of the page.
  useLayoutEffect(fitView)
  useLayoutEffect(() => {
    const root = document.getElementById('root')
    if (!root) return
    // It also grows by itself, when something arrives later or goes wrong. This alone is not
    // enough: nothing is observed in a view that is out of sight, as this one is until it has a size.
    const sizes = new ResizeObserver(fitView)
    sizes.observe(root)
    return () => {
      sizes.disconnect()
    }
  }, [])
  const prompt = state.loginPrompt
  if (!prompt || !isAgentPrompt(prompt)) {
    if (!state.prompt && !prompt) return null
    return (
      <div className="ask">
        {state.prompt ? (
          <PermissionCard key={state.prompt.id} prompt={state.prompt} tabs={state.tabs} />
        ) : (
          prompt && <SaveCard key={prompt.id} prompt={prompt} />
        )}
      </div>
    )
  }
  const agent = state.agents.find((one) => one.id === prompt.agentId)
  return (
    <div className="ask" style={agent && colorOf(agent)}>
      <Card key={prompt.id} prompt={prompt} agent={agent ? titleOf(agent) : prompt.agent} />
    </div>
  )
}
