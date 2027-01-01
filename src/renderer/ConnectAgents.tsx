import { useState, type ReactNode } from 'react'
import type { AgentApp } from '../shared/types.ts'
import { CHECK, CODE, TERMINAL, WINDOW } from './icons.tsx'
import { focusAfterRemoving } from './settings/focus.ts'
import { useAgentApps } from './useAgentApps.ts'
import { useText } from './text.ts'

const ICON: Record<AgentApp['kind'], ReactNode> = {
  terminal: TERMINAL,
  desktop: WINDOW,
  editor: CODE,
}

/** The agent programs on this computer, and which of them can use the browser. */
export function ConnectAgents() {
  const { connect: words } = useText()
  const { apps, pending, busy, error, connect } = useAgentApps()
  if (!apps) return null
  const isReady = pending.length === 0
  return (
    <section className="connect">
      <header>
        <div>
          <h2>{words.title}</h2>
          <p>{apps.length === 0 ? words.none : isReady ? words.ready : words.explain}</p>
        </div>
        {pending.length > 1 && (
          <button
            className="primary"
            disabled={busy !== null}
            onClick={(event) => {
              focusAfterRemoving(event.currentTarget, 'li.app', 'button')
              void connect(pending)
            }}
          >
            {busy === null ? words.all : words.busy}
          </button>
        )}
      </header>
      <ul className="apps">
        {apps.map((app) => (
          <li key={app.id} className={app.connected ? 'app ready' : 'app'}>
            <span className="app-icon">{ICON[app.kind]}</span>
            <span className="label">{app.name}</span>
            {app.connected ? (
              <span className="app-ready">
                {CHECK} {words.isReady}
              </span>
            ) : (
              <button
                className="secondary compact"
                disabled={busy !== null}
                onClick={(event) => {
                  focusAfterRemoving(event.currentTarget, 'li.app', 'button')
                  void connect([app])
                }}
              >
                {busy === app.id ? words.busy : words.one}
              </button>
            )}
          </li>
        ))}
      </ul>
      {error && <p role="alert">{error}</p>}
    </section>
  )
}

/** On the new tab: one click and every agent on this computer can use the browser. */
export function ConnectAll() {
  const { connect: words, locale } = useText()
  const { pending, busy, error, connect } = useAgentApps()
  const [done, setDone] = useState(false)
  if (done && error === '') {
    return <p className="setup">{words.allSet}</p>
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
        {busy === null ? words.yours : words.busy}
      </button>
      <p>
        {words.willBeAble(
          new Intl.ListFormat(locale, { type: 'conjunction' }).format(
            pending.map((app) => app.name),
          ),
        )}
      </p>
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
