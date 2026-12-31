import { useEffect, useLayoutEffect, useState, type CSSProperties } from 'react'
import { LANGUAGES } from '../shared/i18n/languages.ts'
import type { TabGhostState } from '../shared/types.ts'
import { MASK, WINDOW } from './icons.tsx'
import { Initials } from './Monogram.tsx'

/**
 * Translucent floating preview shown inside the non-focusable `#tab-ghost` window while a tab
 * is torn off from its strip. Receives read-only state pushed from main; never invokes UI IPC.
 */
export function TabGhost() {
  const [ghost, setGhost] = useState<TabGhostState | null>(null)
  const [failedIcon, setFailedIcon] = useState('')

  useEffect(() => window.browser.onTabGhost(setGhost), [])

  const texts = ghost ? LANGUAGES[ghost.language].texts : null
  const locale = texts?.locale
  useLayoutEffect(() => {
    if (locale) document.documentElement.lang = locale
  }, [locale])

  if (!ghost || !texts) return null

  const showImage =
    ghost.account === null && ghost.icon.startsWith('data:image/') && ghost.icon !== failedIcon
  const title = ghost.title.trim() || texts.common.newTab
  const pillClass = [
    'tab-ghost-pill',
    ghost.isPrivate ? 'private' : '',
    ghost.docking ? 'docking' : '',
  ]
    .filter(Boolean)
    .join(' ')
  const pillStyle: CSSProperties | undefined =
    !ghost.docking && ghost.agentColor !== null
      ? { borderColor: `color-mix(in srgb, ${ghost.agentColor} 58%, #ffffff26)` }
      : undefined

  return (
    <div className="tab-ghost-shell" aria-hidden="true">
      <div
        className={pillClass}
        style={pillStyle}
        data-docking={ghost.docking ? 'true' : undefined}
      >
        {ghost.isPrivate && !showImage ? (
          MASK
        ) : ghost.account !== null ? (
          <Initials account={ghost.account} />
        ) : showImage ? (
          <span className="site-icon">
            <img
              src={ghost.icon}
              alt=""
              onError={() => {
                setFailedIcon(ghost.icon)
              }}
            />
          </span>
        ) : (
          <span className="dot" />
        )}
        <span className="label">{title}</span>
      </div>
      {!ghost.docking && ghost.canCreateWindow && (
        <div className="tab-ghost-hint">
          {WINDOW}
          <span>{texts.menu.newWindow}</span>
        </div>
      )}
    </div>
  )
}
