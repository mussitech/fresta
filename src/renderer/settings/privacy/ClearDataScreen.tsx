import { useState } from 'react'
import type { Texts } from '../../../shared/i18n/en.ts'
import { useText } from '../../text.ts'

type ClearStatus = keyof Texts['privacy']['clear']

/** Clearing takes two presses of the same button. */
export function ClearDataScreen() {
  const { privacy: words, settings: titles } = useText()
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
        <h1>{titles.clearData}</h1>
        <p>{words.clearIntro}</p>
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
