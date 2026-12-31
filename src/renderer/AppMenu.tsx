import { type ReactNode, useEffect, useRef } from 'react'
import { formatZoomPercent, MAX_ZOOM_PERCENT, MIN_ZOOM_PERCENT } from '../shared/menu.ts'
import type { BrowserCommand, BrowserState } from '../shared/types.ts'
import {
  BOOKMARK,
  CLOCK,
  CODE,
  DOWNLOAD,
  FULLSCREEN,
  INFO,
  MASK,
  MINUS,
  PLUS,
  POWER,
  PRINTER,
  REOPEN,
  SEARCH,
  SLIDERS,
} from './icons.tsx'
import { OverlayCard } from './OverlayCard.tsx'
import { IS_MAC } from './system.ts'
import { useText } from './text.ts'
import { useOverlayFit } from './useOverlayFit.ts'

const shortcut = (mac: string, other: string): string => (IS_MAC ? mac : other)

function focusableIn(row: Element): HTMLButtonElement[] {
  if (row instanceof HTMLButtonElement) return row.disabled ? [] : [row]
  return [...row.querySelectorAll('button')].filter((button) => !button.disabled)
}

interface MenuItemProps {
  id: string
  icon: ReactNode
  label: string
  hint?: string
  tone?: 'private'
  disabled?: boolean
  onSelect: () => void
}

function MenuItem({ id, icon, label, hint, tone, disabled, onSelect }: MenuItemProps) {
  return (
    <button
      type="button"
      role="menuitem"
      className={tone ? `menu-item ${tone}` : 'menu-item'}
      data-menu-item={id}
      data-menu-row=""
      title={label}
      disabled={disabled}
      onClick={onSelect}
    >
      <span className="menu-item-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="menu-item-label label">{label}</span>
      {hint !== undefined && (
        <span className="menu-shortcut" aria-hidden="true">
          {hint}
        </span>
      )}
    </button>
  )
}

function MenuPanel({
  hasLivePage,
  zoomPercent,
  isFullScreen,
}: {
  hasLivePage: boolean
  zoomPercent: number
  isFullScreen: boolean
}) {
  const { common, menu, toolbar } = useText()
  const { run } = window.browser
  const cardRef = useRef<HTMLDivElement>(null)
  const zoomLabel = formatZoomPercent(zoomPercent)

  useOverlayFit('menu-size', cardRef)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.altKey || event.ctrlKey || event.metaKey) return
      if (event.key === 'Escape') {
        event.preventDefault()
        void run({ type: 'close-menu' })
        return
      }
      const card = cardRef.current
      if (!card) return
      const rows = [...card.querySelectorAll('[data-menu-row]')]
        .map(focusableIn)
        .filter((buttons) => buttons.length > 0)
      if (rows.length === 0) return
      const active = document.activeElement
      const rowIndex = rows.findIndex((buttons) => buttons.some((button) => button === active))
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const step = event.key === 'ArrowDown' ? 1 : -1
        const nextIndex =
          rowIndex === -1
            ? step > 0
              ? 0
              : rows.length - 1
            : (rowIndex + step + rows.length) % rows.length
        rows[nextIndex]?.[0]?.focus()
        return
      }
      if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault()
        const targetRow = event.key === 'Home' ? rows[0] : rows.at(-1)
        targetRow?.[0]?.focus()
        return
      }
      if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && rowIndex !== -1) {
        const buttons = rows[rowIndex]
        if (!buttons || buttons.length <= 1) return
        event.preventDefault()
        const colIndex = buttons.findIndex((button) => button === active)
        const step = event.key === 'ArrowRight' ? 1 : -1
        const nextCol = colIndex === -1 ? 0 : (colIndex + step + buttons.length) % buttons.length
        buttons[nextCol]?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [run])

  const choose = (command: BrowserCommand): void => {
    const keepsOwnFocus =
      command.type === 'open-settings' || command.type === 'find-open' || command.type === 'quit'
    void run({ type: 'close-menu', restoreFocus: !keepsOwnFocus })
    void run(command)
  }

  return (
    <OverlayCard
      as="div"
      shellClassName="menu-popover"
      surfaceRef={cardRef}
      surfaceClassName="menu-card"
      role="menu"
      aria-label={toolbar.menu}
    >
      <div className="menu-group" role="group">
        <MenuItem
          id="new-tab"
          icon={PLUS}
          label={menu.newTab}
          hint={shortcut('⌘T', 'Ctrl+T')}
          onSelect={() => {
            choose({ type: 'new-tab' })
          }}
        />
        <MenuItem
          id="new-private-tab"
          icon={MASK}
          label={menu.newPrivateTab}
          hint={shortcut('⇧⌘N', 'Ctrl+Shift+N')}
          tone="private"
          onSelect={() => {
            choose({ type: 'new-tab', isPrivate: true })
          }}
        />
        <MenuItem
          id="reopen-tab"
          icon={REOPEN}
          label={menu.reopenTab}
          hint={shortcut('⇧⌘T', 'Ctrl+Shift+T')}
          onSelect={() => {
            choose({ type: 'reopen-tab' })
          }}
        />
      </div>

      <div className="menu-group" role="group">
        <div className="menu-zoom-row" role="group" aria-label={menu.zoom} data-menu-row="">
          <span className="menu-zoom-label label">{menu.zoom}</span>
          <div className="menu-zoom-controls">
            <button
              type="button"
              className="menu-zoom-btn"
              data-menu-item="zoom-out"
              aria-label={menu.zoomOut}
              title={`${menu.zoomOut} (${shortcut('⌘-', 'Ctrl+-')})`}
              disabled={!hasLivePage || zoomPercent <= MIN_ZOOM_PERCENT}
              onClick={() => void run({ type: 'zoom', step: -1 })}
            >
              {MINUS}
            </button>
            <button
              type="button"
              className="menu-zoom-btn menu-zoom-value"
              data-menu-item="zoom-reset"
              aria-label={`${menu.actualSize} (${zoomLabel})`}
              title={`${menu.actualSize} (${shortcut('⌘0', 'Ctrl+0')})`}
              disabled={!hasLivePage}
              onClick={() => void run({ type: 'zoom', step: 0 })}
            >
              {zoomLabel}
            </button>
            <button
              type="button"
              className="menu-zoom-btn"
              data-menu-item="zoom-in"
              aria-label={menu.zoomIn}
              title={`${menu.zoomIn} (${shortcut('⌘+', 'Ctrl++')})`}
              disabled={!hasLivePage || zoomPercent >= MAX_ZOOM_PERCENT}
              onClick={() => void run({ type: 'zoom', step: 1 })}
            >
              {PLUS}
            </button>
          </div>
          <span className="menu-zoom-sep" aria-hidden="true" />
          <button
            type="button"
            className="menu-zoom-btn menu-zoom-fullscreen"
            data-menu-item="full-screen"
            aria-label={menu.fullScreen}
            aria-pressed={isFullScreen}
            title={`${menu.fullScreen} (${shortcut('⌃⌘F', 'F11')})`}
            onClick={() => {
              choose({ type: 'toggle-full-screen' })
            }}
          >
            {FULLSCREEN}
          </button>
          <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
            {hasLivePage ? `${menu.zoom} ${zoomLabel}` : ''}
          </span>
        </div>
      </div>

      <div className="menu-group" role="group">
        <MenuItem
          id="bookmarks"
          icon={BOOKMARK}
          label={common.bookmarks}
          hint={shortcut('⌥⌘B', 'Ctrl+Shift+O')}
          onSelect={() => {
            choose({ type: 'open-settings', section: 'bookmarks' })
          }}
        />
        <MenuItem
          id="history"
          icon={CLOCK}
          label={common.history}
          hint={shortcut('⌘Y', 'Ctrl+H')}
          onSelect={() => {
            choose({ type: 'open-settings', section: 'history' })
          }}
        />
        <MenuItem
          id="downloads"
          icon={DOWNLOAD}
          label={common.downloads}
          hint={shortcut('⌥⌘L', 'Ctrl+J')}
          onSelect={() => {
            choose({ type: 'open-settings', section: 'downloads' })
          }}
        />
      </div>

      <div className="menu-group" role="group">
        <MenuItem
          id="find"
          icon={SEARCH}
          label={menu.find}
          hint={shortcut('⌘F', 'Ctrl+F')}
          disabled={!hasLivePage}
          onSelect={() => {
            choose({ type: 'find-open' })
          }}
        />
        <MenuItem
          id="print"
          icon={PRINTER}
          label={menu.print}
          hint={shortcut('⌘P', 'Ctrl+P')}
          disabled={!hasLivePage}
          onSelect={() => {
            choose({ type: 'print' })
          }}
        />
        <MenuItem
          id="devtools"
          icon={CODE}
          label={menu.devtools}
          hint={shortcut('⌥⌘I', 'Ctrl+Shift+I')}
          disabled={!hasLivePage}
          onSelect={() => {
            choose({ type: 'devtools' })
          }}
        />
      </div>

      <div className="menu-group" role="group">
        <MenuItem
          id="settings"
          icon={SLIDERS}
          label={common.settings}
          hint={shortcut('⌘,', 'Ctrl+,')}
          onSelect={() => {
            choose({ type: 'open-settings' })
          }}
        />
        <MenuItem
          id="about"
          icon={INFO}
          label={menu.about}
          onSelect={() => {
            choose({ type: 'open-settings', section: 'about' })
          }}
        />
        <MenuItem
          id="quit"
          icon={POWER}
          label={IS_MAC ? menu.quit : menu.exit}
          hint={IS_MAC ? '⌘Q' : undefined}
          onSelect={() => {
            choose({ type: 'quit' })
          }}
        />
      </div>
    </OverlayCard>
  )
}

/** Flat browser menu popover anchored below the toolbar on the right edge of the window. */
export function AppMenu({ state }: { state: BrowserState }) {
  if (!state.menuOpen) return null
  const inSettings = state.settingsTab?.active === true
  const activeTab = inSettings ? undefined : state.tabs.find((tab) => tab.id === state.activeId)
  const hasLivePage =
    activeTab !== undefined &&
    activeTab.url !== '' &&
    activeTab.error === null &&
    activeTab.certificateError === null
  return (
    <MenuPanel
      hasLivePage={hasLivePage}
      zoomPercent={activeTab?.zoomPercent ?? 100}
      isFullScreen={state.isFullScreen}
    />
  )
}
