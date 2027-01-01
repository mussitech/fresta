import { useState } from 'react'
import { ShareChoices } from './ShareChoices.tsx'
import type { TabState } from '../shared/types.ts'
import {
  isShare,
  questionOf,
  siteLabel,
  type Permission,
  type PermissionAnswer,
  type PermissionPrompt,
} from '../shared/permissions.ts'
import { BELL, CAMERA, COPY, MICROPHONE, NETWORK, PIN, SCREEN, WINDOW } from './icons.tsx'
import { messageOf } from './message-of.ts'
import { Monogram } from './Monogram.tsx'
import { useText } from './text.ts'
import { useReady } from './use-ready.ts'

const ICONS: Record<Permission, typeof CAMERA> = {
  camera: CAMERA,
  microphone: MICROPHONE,
  geolocation: PIN,
  notifications: BELL,
  'clipboard-read': COPY,
  openExternal: WINDOW,
  'display-capture': SCREEN,
  'local-network': NETWORK,
}

/** What a site asks for, in the same card as what agents ask. */
export function PermissionCard({ prompt, tabs }: { prompt: PermissionPrompt; tabs: TabState[] }) {
  const texts = useText()
  const { ask, permission: words } = texts
  const isReady = useReady()
  const [error, setError] = useState('')
  const { host } = new URL(prompt.origin)
  const [first] = prompt.permissions
  const isSharing = isShare(prompt.permissions)
  const button = (label: string, answer: PermissionAnswer, look = 'secondary') => (
    <button
      className={look}
      onClick={() => {
        if (!isReady) return
        window.browser
          .run({ type: 'answer-permission', id: prompt.id, answer })
          .catch((failure: unknown) => {
            setError(messageOf(failure))
          })
      }}
    >
      {label}
    </button>
  )
  const isNetwork = first === 'local-network'
  const why = [isNetwork && words.reachesWhy, prompt.canChange && words.why]
    .filter(Boolean)
    .join(' ')
  const hasDescription = isSharing || why !== ''
  return (
    <section
      className="overlay-surface ask-card"
      role="alertdialog"
      aria-labelledby="ask"
      aria-describedby={hasDescription ? 'why' : undefined}
    >
      <header>
        <span className="ask-key">{first && ICONS[first]}</span>
        <h1 id="ask">
          {isNetwork
            ? words.reaches(siteLabel(prompt.origin))
            : questionOf(prompt.permissions, texts)}
        </h1>
      </header>
      <div className="ask-account">
        <Monogram host={host} />
        <div>
          <strong className="label">{host}</strong>
          {prompt.app && <span className="label">{prompt.app}</span>}
        </div>
      </div>
      {!isSharing && why !== '' && <p id="why">{why}</p>}
      {isSharing && (
        <ShareChoices id={prompt.id} tabs={tabs} isReady={isReady} onError={setError} />
      )}
      {error && <p role="alert">{error}</p>}
      <footer>
        {button(ask.deny, 'no')}
        {prompt.canKeep && button(ask.alwaysHere, 'always')}
        {!isSharing && button(words.once, 'now', 'primary')}
      </footer>
    </section>
  )
}
