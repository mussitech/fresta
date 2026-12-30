import { useState, type ReactNode } from 'react'
import type { AgentApp } from '../shared/types.ts'
import { CHECK, CODE, TERMINAL, WINDOW } from './icons.tsx'
import { useAgentApps } from './useAgentApps.ts'

const ICON: Record<AgentApp['kind'], ReactNode> = {
  terminal: TERMINAL,
  desktop: WINDOW,
  editor: CODE,
}

/** The agent programs on this computer, and which of them can use the browser. */
export function ConnectAgents() {
  const { apps, pending, busy, error, connect } = useAgentApps()
  if (!apps) return null
  const isReady = pending.length === 0
  return (
    <section className="connect">
      <header>
        <div>
          <h2>On this computer</h2>
          <p>
            {apps.length === 0
              ? 'No agent program was found.'
              : isReady
                ? 'Ready to use Fresta. Restart the sessions that were already open.'
                : 'Connect a program once, and its agents can use Fresta from then on.'}
          </p>
        </div>
        {pending.length > 1 && (
          <button
            className="primary"
            disabled={busy !== null}
            onClick={() => void connect(pending)}
          >
            {busy === null ? 'Connect all' : 'Connecting…'}
          </button>
        )}
      </header>
      <ul className="apps">
        {apps.map((app) => (
          <li key={app.id} className={app.connected ? 'app ready' : 'app'}>
            <span className="app-icon">{ICON[app.kind]}</span>
            <span className="label">{app.name}</span>
            {app.connected ? (
              <span className="app-ready">{CHECK} Ready</span>
            ) : (
              <button
                className="secondary compact"
                disabled={busy !== null}
                onClick={() => void connect([app])}
              >
                {busy === app.id ? 'Connecting…' : 'Connect'}
              </button>
            )}
          </li>
        ))}
      </ul>
      {error && <p role="alert">{error}</p>}
    </section>
  )
}

const listOf = new Intl.ListFormat('en', { type: 'conjunction' })

/** On the new tab: one click and every agent on this computer can use the browser. */
export function ConnectAll() {
  const { pending, busy, error, connect } = useAgentApps()
  const [done, setDone] = useState(false)
  if (done && error === '') {
    return <p className="setup">All set. Open a new agent session and ask it to use the browser.</p>
  }
  if (pending.length === 0) return null
  return (
    <section className="setup">
      <button
        className="primary"
        disabled={busy !== null}
        onClick={() =>
          void connect(pending).then(() => {
            setDone(true)
          })
        }
      >
        {busy === null ? 'Connect your agents' : 'Connecting…'}
      </button>
      <p>
        {listOf.format(pending.map((app) => app.name))} will be able to use this browser without
        asking you each time.
      </p>
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
