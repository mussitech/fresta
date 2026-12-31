import { useLayoutEffect } from 'react'
import type { BrowserState, ClockWarning, UpdateState } from '../shared/types.ts'
import { OrbitMark } from './AgentPill.tsx'
import { CLOCK } from './icons.tsx'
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
      className="overlay-surface update-card"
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

function ClockCard({ warning }: { warning: ClockWarning }) {
  const { clock } = useText()
  const isReady = useReady()
  const seconds = Math.round(Math.abs(warning.offsetMs) / 1000)
  const body =
    warning.offsetMs > 0 ? clock.behind(seconds, warning.host) : clock.ahead(seconds, warning.host)
  return (
    <section
      className="overlay-surface update-card clock-card"
      role="status"
      aria-labelledby="clock-warning"
      // It comes by itself, so a click meant for the page must not land on a button.
      inert={!isReady}
    >
      <header>
        <span className="update-mark" aria-hidden="true">
          {CLOCK}
        </span>
        <div>
          <h1 id="clock-warning">{clock.title}</h1>
          <p>{body}</p>
        </div>
      </header>
      <footer>
        <button
          type="button"
          className="secondary"
          onClick={() => void window.browser.run({ type: 'dismiss-clock-warning' })}
        >
          {clock.dismiss}
        </button>
      </footer>
    </section>
  )
}

function fitView(): void {
  const height = document.getElementById('root')?.offsetHeight ?? 0
  void window.browser.run({ type: 'update-size', height })
}

/** Says that a new version can be used, or warns about clock skew, in a view above the page. */
export function UpdateCard({ state }: { state: BrowserState }) {
  useLayoutEffect(fitView)
  useLayoutEffect(() => {
    const root = document.getElementById('root')
    if (!root) return
    const sizes = new ResizeObserver(fitView)
    sizes.observe(root)
    return () => {
      sizes.disconnect()
    }
  }, [])
  const { update, clockWarning } = state
  const hasUpdate = 'isAnnounced' in update && update.isAnnounced
  if (!hasUpdate && !clockWarning) return null
  return (
    <>
      {clockWarning && <ClockCard key={clockWarning.host} warning={clockWarning} />}
      {hasUpdate && <Card key={update.version} state={state} version={update.version} />}
    </>
  )
}
