import { useLayoutEffect } from 'react'
import type { BrowserState, UpdateState } from '../shared/types.ts'
import { OrbitMark } from './AgentPill.tsx'
import { useText } from './text.ts'
import { useReady } from './use-ready.ts'

/** What can be done about a new version, or a way to look for one. */
export function UpdateButton({ update }: { update: UpdateState }) {
  const { about, update: words } = useText()
  switch (update.step) {
    case 'off':
      return null
    case 'ready':
      return (
        <button
          className="primary"
          onClick={() => void window.browser.run({ type: 'install-update' })}
        >
          {words.restart}
        </button>
      )
    case 'by-hand':
      return (
        <button
          className="primary"
          onClick={() => void window.browser.run({ type: 'open-release' })}
        >
          {words.download}
        </button>
      )
    default:
      return (
        <button
          className="secondary"
          disabled={update.step === 'checking' || update.step === 'downloading'}
          onClick={() => void window.browser.run({ type: 'check-updates' })}
        >
          {about.check}
        </button>
      )
  }
}

function Card({ state, version }: { state: BrowserState; version: string }) {
  const { update: words } = useText()
  const isReady = useReady()
  const { update, settings } = state
  const isByHand = update.step === 'by-hand'
  const working = state.agents.filter((agent) => agent.connected && agent.doing !== null).length
  const hint = (): string => {
    if (isByHand) return words.byHandHint
    if (working > 0) return words.agentsStop(working)
    return settings.startWith === 'tabs' ? words.tabsBack : words.restartHint
  }
  return (
    <section
      className="update-card"
      role="status"
      aria-labelledby="update"
      // It comes by itself, so a click meant for the page must not land on a button.
      inert={!isReady}
    >
      <header>
        <span className="update-mark">
          <OrbitMark agents={[]} live={false} />
        </span>
        <div>
          <h1 id="update">{isByHand ? words.byHand(version) : words.ready(version)}</h1>
          <p>{hint()}</p>
        </div>
      </header>
      <footer>
        {!isByHand && (
          <button
            className="update-news"
            onClick={() => void window.browser.run({ type: 'open-release' })}
          >
            {words.news}
          </button>
        )}
        <button
          className="secondary"
          onClick={() => void window.browser.run({ type: 'put-away-update' })}
        >
          {words.later}
        </button>
        <UpdateButton update={update} />
      </footer>
    </section>
  )
}

/** Says that a new version can be used, in a view of its own above the page. */
export function UpdateCard({ state }: { state: BrowserState }) {
  useLayoutEffect(() => {
    const height = document.getElementById('root')?.offsetHeight ?? 0
    void window.browser.run({ type: 'update-size', height })
  })
  const { update } = state
  if (!('isAnnounced' in update) || !update.isAnnounced) return null
  return <Card key={update.version} state={state} version={update.version} />
}
