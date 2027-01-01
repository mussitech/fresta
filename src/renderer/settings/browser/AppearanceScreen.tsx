import { LANGUAGES } from '../../../shared/i18n/languages.ts'
import type { Settings } from '../../../shared/settings.ts'
import { Segments } from '../../Segments.tsx'
import { useText } from '../../text.ts'
import { save } from '../save.ts'

export function AppearanceScreen({ settings }: { settings: Settings }) {
  const { browsing: words, settings: titles } = useText()
  return (
    <>
      <header>
        <h1>{titles.appearance}</h1>
        <p>{words.appearanceIntro}</p>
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
      </section>
    </>
  )
}
