import { useState } from 'react'
import { parseSettings, SEARCH_ENGINES, type Settings } from '../shared/settings.ts'
import { MadeBy } from './MadeBy.tsx'
import { version } from '../../package.json'

const saveOver =
  (settings: Settings) =>
  (change: object): void => {
    void window.browser.run({
      type: 'save-settings',
      settings: parseSettings({ ...settings, ...change }),
    })
  }

/** Whether agents stop to ask; the only way for one that works with nobody around. */
export function AgentAccess({ settings }: { settings: Settings }) {
  const save = saveOver(settings)
  return (
    <section className="card">
      <label className="setting">
        <span>
          Saved accounts
          <small>
            {settings.agentAccounts === 'allow'
              ? 'Any connected agent can sign in with any of them, also with nobody around'
              : 'An agent stops and waits for your OK the first time it uses each one'}
          </small>
        </span>
        <select
          value={settings.agentAccounts}
          onChange={(event) => {
            save({ agentAccounts: event.target.value })
          }}
        >
          <option value="ask">Ask me first</option>
          <option value="allow">Allow without asking</option>
        </select>
      </label>
    </section>
  )
}

export function Browsing({ settings }: { settings: Settings }) {
  const save = saveOver(settings)
  return (
    <>
      <header>
        <h1>Browsing</h1>
        <p>What the browser opens with, and where searches go.</p>
      </header>
      <section className="card">
        <label className="setting">
          <span>
            Search engine
            <small>Used by the address bar and the new tab</small>
          </span>
          <select
            value={settings.searchEngine}
            onChange={(event) => {
              save({ searchEngine: event.target.value })
            }}
          >
            {Object.entries(SEARCH_ENGINES).map(([id, engine]) => (
              <option key={id} value={id}>
                {engine.label}
              </option>
            ))}
          </select>
        </label>
        <label className="setting">
          <span>
            Start with
            <small>Agents’ tabs are never brought back</small>
          </span>
          <select
            value={settings.startWith}
            onChange={(event) => {
              save({ startWith: event.target.value })
            }}
          >
            <option value="tabs">Tabs from last time</option>
            <option value="home">Home page</option>
          </select>
        </label>
        <label className="setting">
          <span>
            Home page
            <small>Opens when there are no tabs to bring back. Empty is a new tab</small>
          </span>
          <input
            defaultValue={settings.homePage}
            placeholder="New tab"
            spellCheck={false}
            onBlur={(event) => {
              save({ homePage: event.target.value })
            }}
          />
        </label>
      </section>
    </>
  )
}

type ClearStatus = 'idle' | 'confirm' | 'clearing' | 'done' | 'failed'

const CLEAR_LABEL: Record<ClearStatus, string> = {
  idle: 'Clear data',
  confirm: 'Sign out everywhere?',
  clearing: 'Clearing…',
  done: 'Cleared',
  failed: 'Failed, try again',
}

export function Privacy() {
  const [clear, setClear] = useState<ClearStatus>('idle')
  const clearData = (): void => {
    if (clear !== 'confirm') {
      setClear('confirm')
      return
    }
    setClear('clearing')
    window.browser.run({ type: 'clear-data' }).then(
      () => {
        setClear('done')
      },
      () => {
        setClear('failed')
      },
    )
  }
  return (
    <>
      <header>
        <h1>Privacy</h1>
        <p>What sites keep on this computer.</p>
      </header>
      <section className="card">
        <div className="setting">
          <span>
            Browsing data
            <small>
              Cookies, cache, history and what sites stored. You will be signed out of every site;
              your saved accounts stay.
            </small>
          </span>
          <button
            className={clear === 'confirm' ? 'secondary danger' : 'secondary'}
            disabled={clear === 'clearing'}
            onClick={clearData}
          >
            {CLEAR_LABEL[clear]}
          </button>
        </div>
      </section>
    </>
  )
}

const chromium = /Chrome\/(\d+)/.exec(navigator.userAgent)?.[1]

export function About() {
  return (
    <>
      <header>
        <h1>About</h1>
        <p>A browser for people and their agents.</p>
      </header>
      <section className="card">
        <div className="setting">
          <span>Fresta</span>
          <span className="value">{version}</span>
        </div>
        <div className="setting">
          <span>Chromium</span>
          <span className="value">{chromium}</span>
        </div>
        <div className="setting">
          <span>License</span>
          <span className="value">Open source, Apache 2.0</span>
        </div>
        <div className="setting">
          <span>Made by</span>
          <MadeBy />
        </div>
      </section>
    </>
  )
}
