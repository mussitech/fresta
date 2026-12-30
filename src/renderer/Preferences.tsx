import { useState } from 'react'
import type { Texts } from '../shared/i18n/en.ts'
import { LANGUAGES } from '../shared/i18n/languages.ts'
import { parseSettings, SEARCH_ENGINES, type Settings } from '../shared/settings.ts'
import { MadeBy } from './MadeBy.tsx'
import { version } from '../../package.json'
import { useText } from './text.ts'

export function Browsing({ settings }: { settings: Settings }) {
  const { browsing: words, common, settings: settingsWords } = useText()
  const save = (change: object): void => {
    void window.browser.run({
      type: 'save-settings',
      settings: parseSettings({ ...settings, ...change }),
    })
  }
  return (
    <>
      <header>
        <h1>{settingsWords.browsing}</h1>
        <p>{words.intro}</p>
      </header>
      <section className="card">
        <label className="setting">
          <span>
            {words.language}
            <small>{words.languageHint}</small>
          </span>
          <select
            value={settings.language}
            onChange={(event) => {
              save({ language: event.target.value })
            }}
          >
            <option value="system">{words.systemLanguage}</option>
            {Object.entries(LANGUAGES).map(([id, { name, texts }]) => (
              <option key={id} value={id} lang={texts.locale}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="setting">
          <span>
            {words.searchEngine}
            <small>{words.searchEngineHint}</small>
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
            {words.startWith}
            <small>{words.startWithHint}</small>
          </span>
          <select
            value={settings.startWith}
            onChange={(event) => {
              save({ startWith: event.target.value })
            }}
          >
            <option value="tabs">{words.lastTabs}</option>
            <option value="home">{words.homePage}</option>
          </select>
        </label>
        <label className="setting">
          <span>
            {words.homePage}
            <small>{words.homePageHint}</small>
          </span>
          <input
            defaultValue={settings.homePage}
            placeholder={common.newTab}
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

type ClearStatus = keyof Texts['privacy']['clear']

export function Privacy() {
  const { privacy: words, settings } = useText()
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
        <h1>{settings.privacy}</h1>
        <p>{words.intro}</p>
      </header>
      <section className="card">
        <div className="setting">
          <span>
            {words.data}
            <small>{words.dataHint}</small>
          </span>
          <button
            className={clear === 'confirm' ? 'secondary danger' : 'secondary'}
            disabled={clear === 'clearing'}
            onClick={clearData}
          >
            {words.clear[clear]}
          </button>
        </div>
      </section>
    </>
  )
}

const chromium = /Chrome\/(\d+)/.exec(navigator.userAgent)?.[1]

export function About() {
  const { about: words, common, settings } = useText()
  return (
    <>
      <header>
        <h1>{settings.about}</h1>
        <p>{words.intro}</p>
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
          <span>{words.license}</span>
          <span className="value">{common.openSource}</span>
        </div>
        <div className="setting">
          <span>{words.madeBy}</span>
          <MadeBy />
        </div>
      </section>
    </>
  )
}
