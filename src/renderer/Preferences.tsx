import { useState } from 'react'
import { SUPPORT_EMAIL } from '../shared/support.ts'
import type { Texts } from '../shared/i18n/en.ts'
import { languageFrom, LANGUAGES } from '../shared/i18n/languages.ts'
import { parseSettings, SEARCH_ENGINES, type Settings } from '../shared/settings.ts'
import type { SiteRule } from '../shared/permissions.ts'
import { SHIELD, TRASH } from './icons.tsx'
import { Segments } from './Segments.tsx'
import { SitePermissions } from './settings/privacy/SitePermissionsScreen.tsx'
import { MadeBy } from './MadeBy.tsx'
import { version } from '../../package.json'
import { UpdateButton } from './UpdateCard.tsx'
import type { UpdateState } from '../shared/types.ts'
import { useText } from './text.ts'

const save = (settings: Settings, change: object): void => {
  void window.browser.run({
    type: 'save-settings',
    settings: parseSettings({ ...settings, ...change }),
  })
}

export function Browsing({ settings }: { settings: Settings }) {
  const { browsing: words, common, settings: settingsWords } = useText()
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
              save(settings, { language: event.target.value })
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
              save(settings, { searchEngine: event.target.value })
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
              save(settings, { startWith: event.target.value })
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
              save(settings, { homePage: event.target.value })
            }}
          />
        </label>
        <div className="setting" data-bookmarks-bar-setting="">
          <span>
            {words.bookmarksBar}
            <small>{words.bookmarksBarHint}</small>
          </span>
          <Segments<'on' | 'off'>
            label={words.bookmarksBar}
            name="bookmarks-bar"
            options={[
              { value: 'on', text: words.bookmarksBarOn },
              { value: 'off', text: words.bookmarksBarOff },
            ]}
            value={settings.showBookmarksBar ? 'on' : 'off'}
            onPick={(value) => {
              void window.browser.run({ type: 'set-bookmarks-bar', show: value === 'on' })
            }}
          />
        </div>
        <div className="setting">
          <span>
            {words.askWhereToSave}
            <small>{words.askWhereToSaveHint}</small>
          </span>
          <Segments<'off' | 'on'>
            label={words.askWhereToSave}
            name="ask-where-to-save"
            options={[
              { value: 'off', text: words.askWhereToSaveOff },
              { value: 'on', text: words.askWhereToSaveOn },
            ]}
            value={settings.askWhereToSave ? 'on' : 'off'}
            onPick={(value) => {
              void window.browser.run({ type: 'set-ask-where-to-save', ask: value === 'on' })
            }}
          />
        </div>
      </section>
    </>
  )
}

type ClearStatus = keyof Texts['privacy']['clear']

export function Privacy({ rules, settings }: { rules: SiteRule[]; settings: Settings }) {
  const { privacy: words, settings: settingsWords } = useText()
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
        <h1>{settingsWords.privacy}</h1>
        <p>{words.intro}</p>
      </header>
      <section className="card" data-adblock-settings="">
        <div className="setting">
          <span className="app-icon">{SHIELD}</span>
          <span>
            {words.adBlock}
            <small>{words.adBlockHint}</small>
          </span>
          <Segments<'on' | 'off'>
            label={words.adBlock}
            name="ad-block"
            options={[
              { value: 'on', text: words.adBlockOn },
              { value: 'off', text: words.adBlockOff },
            ]}
            value={settings.adBlock ? 'on' : 'off'}
            onPick={(value) => {
              save(settings, { adBlock: value === 'on' })
            }}
          />
        </div>
        {settings.adBlockAllow.length > 0 && (
          <>
            <div className="setting">
              <span>
                {words.adBlockAllow}
                <small>{words.adBlockAllowHint}</small>
              </span>
            </div>
            <ul className="grants site-rules" aria-label={words.adBlockAllow}>
              {settings.adBlockAllow.map((host) => (
                <li key={host}>
                  <span className="grant">
                    <strong className="label">{host}</strong>
                    <small className="label">{words.adBlockSitePaused}</small>
                  </span>
                  <button
                    type="button"
                    className="icon remove"
                    aria-label={words.adBlockRemove(host)}
                    title={words.adBlockRemove(host)}
                    onClick={() => {
                      void window.browser.run({ type: 'remove-ad-block-allow', host })
                    }}
                  >
                    {TRASH}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      <SitePermissions rules={rules} />
      <section className="card">
        <div className="setting quiet-link">
          <span>
            <small>{words.agentsLink}</small>
          </span>
          <button
            type="button"
            className="secondary compact"
            onClick={() => void window.browser.run({ type: 'open-settings', section: 'agents' })}
          >
            {words.openAgents}
          </button>
        </div>
      </section>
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

function statusOf(update: UpdateState, { about, update: words }: Texts): string {
  switch (update.step) {
    case 'downloading':
      return about.downloading(update.version)
    case 'ready':
      return words.ready(update.version)
    case 'by-hand':
      return words.byHand(update.version)
    default:
      return about.state[update.step]
  }
}

const DOCS_HOST = 'docs.mussi.tech'

const docsUrlFor = (locale: string): string =>
  languageFrom(locale) === 'pt'
    ? `https://${DOCS_HOST}/pt/fresta/`
    : `https://${DOCS_HOST}/en/fresta/`

export function About({ settings, update }: { settings: Settings; update: UpdateState }) {
  const texts = useText()
  const { about: words, common, newTab } = texts
  const docsUrl = docsUrlFor(texts.locale)
  const openDocs = newTab.openSite(DOCS_HOST)
  return (
    <>
      <header>
        <h1>{texts.settings.about}</h1>
        <p>{words.intro}</p>
      </header>
      <section className="card">
        <div className="setting">
          <span>Fresta</span>
          <span className="value">{version}</span>
        </div>
        <div className="setting">
          <span>
            {words.updates}
            <small role="status">{statusOf(update, texts)}</small>
          </span>
          <UpdateButton update={update} />
        </div>
        {update.step !== 'off' && (
          <label className="setting">
            <span>
              {words.checkBy}
              <small>{words.checkByHint}</small>
            </span>
            <select
              value={settings.updates}
              onChange={(event) => {
                save(settings, { updates: event.target.value })
              }}
            >
              <option value="auto">{words.auto}</option>
              <option value="manual">{words.manual}</option>
            </select>
          </label>
        )}
        <div className="setting">
          <span>Chromium</span>
          <span className="value">{chromium}</span>
        </div>
        <div className="setting">
          <span>{words.support}</span>
          <button
            className="secondary compact"
            onClick={() => void window.browser.run({ type: 'write-to-support' })}
          >
            {SUPPORT_EMAIL}
          </button>
        </div>
        <div className="setting">
          <span>{words.documentation}</span>
          <button
            type="button"
            className="secondary compact"
            aria-label={openDocs}
            title={openDocs}
            onClick={() => void window.browser.run({ type: 'navigate', input: docsUrl })}
          >
            {DOCS_HOST}
          </button>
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
