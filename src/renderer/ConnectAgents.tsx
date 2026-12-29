import { useState } from 'react'
import { useAgentApps } from './useAgentApps.ts'

export function ConnectAgents() {
  const { apps, pending, busy, error, connect } = useAgentApps()
  if (!apps) return null
  return (
    <section className="connect">
      <p>
        {apps.length > 0
          ? 'Connecting adds the browser and a short skill to the agent, and lets it use the browser without asking you each time. New sessions will know how to use it.'
          : 'No agent program was found on this computer.'}
      </p>
      {pending.length > 1 && (
        <button className="primary" disabled={busy !== null} onClick={() => void connect(pending)}>
          {busy === null ? 'Connect all' : 'Connecting…'}
        </button>
      )}
      {apps.map((app) => (
        <div key={app.id} className="row">
          <span>{app.name}</span>
          {app.connected ? (
            <span className="connected">Connected</span>
          ) : (
            <button
              className="secondary compact"
              disabled={busy !== null}
              onClick={() => void connect([app])}
            >
              {busy === app.id ? 'Connecting…' : 'Connect'}
            </button>
          )}
        </div>
      ))}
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
