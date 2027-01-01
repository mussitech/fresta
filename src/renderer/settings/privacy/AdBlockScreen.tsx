import type { Settings } from '../../../shared/settings.ts'
import { SHIELD, TRASH } from '../../icons.tsx'
import { Segments } from '../../Segments.tsx'
import { useText } from '../../text.ts'
import { focusAfterRemoving } from '../focus.ts'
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
                    onClick={(event) => {
                      focusAfterRemoving(event.currentTarget, '.grants li', 'button.remove')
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
    </>
  )
}
