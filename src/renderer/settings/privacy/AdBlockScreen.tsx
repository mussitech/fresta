import type { Settings } from '../../../shared/settings.ts'
import { SHIELD } from '../../icons.tsx'
import { Segments } from '../../Segments.tsx'
import { useText } from '../../text.ts'
import { save } from '../save.ts'

export function AdBlockScreen({ settings }: { settings: Settings }) {
  const { privacy: words, settings: titles } = useText()
  return (
    <>
      <header>
        <h1>{titles.adBlocking}</h1>
        <p>{words.adBlockHint}</p>
      </header>
      <section className="card" data-adblock-settings="">
        <div className="setting">
          <span className="app-icon">{SHIELD}</span>
          <span>{words.adBlock}</span>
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
          <div className="setting quiet-link">
            <span>
              <small>{words.adBlockListed(settings.adBlockAllow.length)}</small>
            </span>
            <button
              type="button"
              className="secondary compact"
              onClick={() =>
                void window.browser.run({
                  type: 'open-settings',
                  section: 'privacy/site-permissions',
                })
              }
            >
              {words.openSites}
            </button>
          </div>
        )}
      </section>
    </>
  )
}
