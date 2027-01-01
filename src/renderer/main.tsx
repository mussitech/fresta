import { type ReactNode, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { LANGUAGES } from '../shared/i18n/languages.ts'
import type { BrowserState } from '../shared/types.ts'
import { App } from './App.tsx'
import { AppMenu } from './AppMenu.tsx'
import { AskCard } from './AskCard.tsx'
import { BookmarkEditorCard } from './BookmarkEditorCard.tsx'
import { BookmarksFolderCard } from './BookmarksFolderCard.tsx'
import { DownloadsPopover } from './DownloadsPopover.tsx'
import { FillList } from './FillList.tsx'
import { FindBar } from './FindBar.tsx'
import { Hud } from './Hud.tsx'
import { ProfilesPopover } from './ProfilesPopover.tsx'
import { SecurityCard } from './SecurityCard.tsx'
import { Suggestions } from './Suggestions.tsx'
import { TabGhost } from './TabGhost.tsx'
import { UpdateCard } from './UpdateCard.tsx'
import { TextContext } from './text.ts'
import { useBrowserState } from './useBrowserState.ts'
import { IS_MAC } from './system.ts'
import './style.css'
import './settings/menu.css'

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root')
/** The views drawn over the page show the same app, each only its own part. */
const OVER_PAGE: Record<string, (props: { state: BrowserState }) => ReactNode> = {
  '#ask': AskCard,
  '#bookmark-editor': BookmarkEditorCard,
  '#bookmarks-folder': BookmarksFolderCard,
  '#downloads': DownloadsPopover,
  '#fill': FillList,
  '#find': FindBar,
  '#hud': Hud,
  '#menu': AppMenu,
  '#profiles': ProfilesPopover,
  '#security': SecurityCard,
  '#suggestions': Suggestions,
  '#update': UpdateCard,
}
const isTabGhost = location.hash === '#tab-ghost'
const Screen = OVER_PAGE[location.hash] ?? App
document.documentElement.classList.toggle('over-page', isTabGhost || Screen !== App)
document.documentElement.classList.toggle('tab-ghost-window', isTabGhost)
document.documentElement.classList.toggle('mac', IS_MAC)
document.documentElement.classList.toggle('hud', !isTabGhost && Screen === Hud)

function Root() {
  const state = useBrowserState()
  const texts = state && LANGUAGES[state.language].texts
  const locale = texts?.locale
  const dismissSiblingMenu = Screen !== App && Screen !== AppMenu && state?.menuOpen === true
  const dismissSiblingProfiles =
    Screen !== App && Screen !== ProfilesPopover && state?.profilesOpen === true
  useLayoutEffect(() => {
    if (locale) document.documentElement.lang = locale
  }, [locale])
  useLayoutEffect(() => {
    if (!dismissSiblingMenu) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.altKey || event.ctrlKey || event.metaKey) return
      event.preventDefault()
      event.stopPropagation()
      void window.browser.run({ type: 'close-menu', restoreFocus: false })
    }
    const onPointerDown = (): void => {
      void window.browser.run({ type: 'close-menu', restoreFocus: false })
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [dismissSiblingMenu])
  useLayoutEffect(() => {
    if (!dismissSiblingProfiles) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.altKey || event.ctrlKey || event.metaKey) return
      event.preventDefault()
      event.stopPropagation()
      void window.browser.run({ type: 'close-profiles', restoreFocus: false })
    }
    const onPointerDown = (): void => {
      void window.browser.run({ type: 'close-profiles', restoreFocus: false })
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [dismissSiblingProfiles])
  if (!texts) return null
  return (
    <TextContext value={texts}>
      <Screen state={state} />
    </TextContext>
  )
}
createRoot(root).render(isTabGhost ? <TabGhost /> : <Root />)
