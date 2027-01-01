import { version } from '../../../../package.json'
import type { Texts } from '../../../shared/i18n/en.ts'
import { languageFrom } from '../../../shared/i18n/languages.ts'
import type { Settings } from '../../../shared/settings.ts'
import { SUPPORT_EMAIL } from '../../../shared/support.ts'
import type { UpdateState } from '../../../shared/types.ts'
import { MadeBy } from '../../MadeBy.tsx'
import { useText } from '../../text.ts'
import { UpdateButton } from '../../UpdateCard.tsx'
import { save } from '../save.ts'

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

export function AboutScreen({ settings, update }: { settings: Settings; update: UpdateState }) {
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
