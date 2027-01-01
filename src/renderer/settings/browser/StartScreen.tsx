import { SEARCH_ENGINES, type Settings } from '../../../shared/settings.ts'
import { useText } from '../../text.ts'
import { save } from '../save.ts'

export function StartScreen({ settings }: { settings: Settings }) {
  const { browsing: words, common, settings: titles } = useText()
  return (
    <>
      <header>
        <h1>{titles.start}</h1>
        <p>{words.intro}</p>
      </header>
      <section className="card">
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
      </section>
    </>
  )
}
