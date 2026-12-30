import { useEffect, useState } from 'react'
import type { ShareChoice, ShareSource } from '../shared/permissions.ts'
import type { TabState } from '../shared/types.ts'
import { messageOf } from './message-of.ts'
import { Segments } from './Segments.tsx'
import { SiteIcon } from './SiteIcon.tsx'
import { useText } from './text.ts'

const KINDS = ['tab', 'window', 'screen'] as const
type Kind = (typeof KINDS)[number]

/** What a site may be shown: a click on it is the answer. */
export function ShareChoices({
  id,
  tabs,
  isReady,
  onError,
}: {
  id: number
  tabs: TabState[]
  isReady: boolean
  onError: (message: string) => void
}) {
  const words = useText().permission.share
  const [kind, setKind] = useState<Kind>('tab')
  /** Undefined while looking; null when the system has to be asked first. */
  const [sources, setSources] = useState<ShareSource[] | null>()
  useEffect(() => {
    window.browser.shareSources().then(setSources, (failure: unknown) => {
      onError(messageOf(failure))
    })
  }, [onError])
  const share = (choice: ShareChoice) => () => {
    if (!isReady) return
    window.browser.run({ type: 'share', id, choice }).catch((failure: unknown) => {
      onError(messageOf(failure))
    })
  }
  return (
    <>
      <p id="why">{words.why}</p>
      <Segments
        label={words.what}
        name="share-kind"
        options={KINDS.map((value) => ({ value, text: words.kinds[value] }))}
        value={kind}
        onPick={setKind}
      />
      <div className="share">
        {kind === 'tab' && (
          <ul>
            {tabs
              .filter(({ url }) => url !== '')
              .map((tab) => (
                <li key={tab.id}>
                  <button onClick={share({ type: 'tab', tab: tab.id })}>
                    <SiteIcon tab={tab} busy={false} />
                    <span className="label">{tab.title || tab.url}</span>
                  </button>
                </li>
              ))}
          </ul>
        )}
        {kind !== 'tab' && sources === undefined && <p>{words.looking}</p>}
        {kind !== 'tab' && sources === null && (
          <div className="share-system">
            <p>{words.system}</p>
            <button className="primary" onClick={share({ type: 'system' })}>
              {words.choose}
            </button>
          </div>
        )}
        {kind !== 'tab' && sources && (
          <ul className="sources">
            {sources
              .filter((source) => source.id.startsWith(kind))
              .map(({ id: source, name, picture }) => (
                <li key={source}>
                  <button title={name} onClick={share({ type: 'source', id: source, name })}>
                    <img src={picture} alt="" />
                    <span className="label">{name}</span>
                  </button>
                </li>
              ))}
          </ul>
        )}
      </div>
    </>
  )
}
