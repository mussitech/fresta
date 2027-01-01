import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { flattenBookmarks, type BookmarkItem } from '../shared/bookmarks.ts'
import { formatZoomPercent, MAX_ZOOM_PERCENT, MIN_ZOOM_PERCENT } from '../shared/menu.ts'
import type { BrowserCommand, BrowserState } from '../shared/types.ts'
import { plainAddress, type Visit } from '../shared/visits.ts'
import { BookmarkIcon } from './BookmarkIcon.tsx'
import {
  BACK,
  BOOKMARK,
  CHECK,
  CLOCK,
  DOWNLOAD,
  FOLDER,
  FULLSCREEN,
  INFO,
  KEY,
  MASK,
  MINUS,
  PLUS,
  POWER,
  PRINTER,
  REOPEN,
  SEARCH,
  SLIDERS,
  WINDOW,
} from './icons.tsx'
import { Monogram } from './Monogram.tsx'
import { IS_MAC } from './system.ts'
import { useText } from './text.ts'
import { TIME } from './time.ts'

const MAX_SUBMENU_ITEMS = 10
const HOVER_OPEN_MS = 100
const HOVER_CLOSE_MS = 180

type SubmenuKind = 'bookmarks' | 'history'
type SubmenuTrigger = 'hover' | 'click' | 'keyboard'

const shortcut = (mac: string, other: string): string => (IS_MAC ? mac : other)

function hostOf(url: string): string {
  try {
    return new URL(url).host || plainAddress(url)
  } catch {
    return plainAddress(url)
  }
}

function parsePx(value: string): number {
  if (!value.endsWith('px')) return 0
  const parsed = parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function measureNaturalHeight(element: HTMLElement): number {
  const style = getComputedStyle(element)
  const borders = parsePx(style.borderTopWidth) + parsePx(style.borderBottomWidth)
  return Math.max(element.offsetHeight, element.scrollHeight + borders)
}

function measureSubmenuNaturalHeight(submenu: HTMLElement, list: HTMLElement | null): number {
  const style = getComputedStyle(submenu)
  const borders = parsePx(style.borderTopWidth) + parsePx(style.borderBottomWidth)
  const padding = parsePx(style.paddingTop) + parsePx(style.paddingBottom)
  let inner = 0
  for (const child of submenu.children) {
    if (!(child instanceof HTMLElement)) continue
    const childStyle = getComputedStyle(child)
    if (childStyle.display === 'none') continue
    const margins = parsePx(childStyle.marginTop) + parsePx(childStyle.marginBottom)
    if (child === list) {
      const listBorders = parsePx(childStyle.borderTopWidth) + parsePx(childStyle.borderBottomWidth)
      inner += Math.max(child.scrollHeight + listBorders, child.offsetHeight) + margins
    } else {
      inner += child.offsetHeight + margins
    }
  }
  return Math.max(submenu.offsetHeight, borders + padding + inner)
}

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
  checked?: boolean
  disabled?: boolean
  hasSubmenu?: boolean
  expanded?: boolean
  buttonRef?: RefObject<HTMLButtonElement | null>
  onHover?: () => void
  onLeave?: () => void
  onSelect: () => void
}

function MenuItem({
  id,
  icon,
  label,
  hint,
  tone,
  checked,
  disabled,
  hasSubmenu,
  expanded,
  buttonRef,
  onHover,
  onLeave,
  onSelect,
}: MenuItemProps) {
  return (
    <button
      ref={buttonRef}
      type="button"
      role={checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
      aria-checked={checked}
      aria-haspopup={hasSubmenu ? 'menu' : undefined}
      aria-expanded={hasSubmenu ? expanded === true : undefined}
      className={tone ? `menu-item ${tone}` : 'menu-item'}
      data-menu-item={id}
      data-menu-row=""
      title={label}
      disabled={disabled}
      onMouseEnter={onHover}
      onMouseLeave={onLeave}
      onClick={onSelect}
    >
      <span className="menu-item-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="menu-item-label label">{label}</span>
      {checked === true && (
        <span className="menu-check" aria-hidden="true">
          {CHECK}
        </span>
      )}
      {hasSubmenu ? (
        <span className="menu-chevron" aria-hidden="true">
          {BACK}
        </span>
      ) : (
        hint !== undefined && (
          <span className="menu-shortcut" aria-hidden="true">
            {hint}
          </span>
        )
      )}
    </button>
  )
}

function MenuPanel({
  hasLivePage,
  zoomPercent,
  isFullScreen,
  showBookmarksBar,
  bookmarkItems,
  historyVersion,
}: {
  hasLivePage: boolean
  zoomPercent: number
  isFullScreen: boolean
  showBookmarksBar: boolean
  bookmarkItems: BookmarkItem[]
  historyVersion: number
}) {
  const { bookmarks, common, menu, toolbar } = useText()
  const { run } = window.browser
  const shellRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const submenuWrapRef = useRef<HTMLDivElement>(null)
  const submenuRef = useRef<HTMLElement>(null)
  const submenuListRef = useRef<HTMLDivElement>(null)
  const bookmarksRowRef = useRef<HTMLButtonElement>(null)
  const historyRowRef = useRef<HTMLButtonElement>(null)

  const [openSubmenu, setOpenSubmenu] = useState<SubmenuKind | null>(null)
  const [visits, setVisits] = useState<Visit[] | null>(null)

  const openSubmenuRef = useRef<SubmenuKind | null>(null)
  openSubmenuRef.current = openSubmenu
  const openedByRef = useRef<SubmenuTrigger | null>(null)
  const focusSubmenuFirstRef = useRef(false)
  const openTimerRef = useRef<number | null>(null)
  const closeTimerRef = useRef<number | null>(null)
  const lastSentHeightRef = useRef<number | null>(null)

  const zoomLabel = formatZoomPercent(zoomPercent)
  const recentBookmarks = useMemo(
    () => flattenBookmarks(bookmarkItems).slice(-MAX_SUBMENU_ITEMS).reverse(),
    [bookmarkItems],
  )
  const recentVisits = useMemo(
    () => (visits === null ? null : visits.slice(0, MAX_SUBMENU_ITEMS)),
    [visits],
  )

  const cancelHoverOpen = useCallback((): void => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current)
      openTimerRef.current = null
    }
  }, [])

  const clearTimers = useCallback((): void => {
    cancelHoverOpen()
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [cancelHoverOpen])

  useEffect(() => clearTimers, [clearTimers])

  useEffect(() => {
    let isCurrent = true
    void window.browser
      .history('', 'all')
      .catch((): Visit[] => [])
      .then((list) => {
        if (isCurrent) setVisits(list)
      })
    return () => {
      isCurrent = false
    }
  }, [historyVersion])

  const alignSubmenu = useCallback((kind: SubmenuKind | null): number => {
    const card = cardRef.current
    const wrap = submenuWrapRef.current
    const submenu = submenuRef.current
    if (kind === null || !card || !wrap || !submenu) return 0
    const submenuHeight = measureSubmenuNaturalHeight(submenu, submenuListRef.current)
    const trigger = kind === 'bookmarks' ? bookmarksRowRef.current : historyRowRef.current
    const rawTop = trigger
      ? trigger.offsetParent === card
        ? trigger.offsetTop + card.clientTop - card.scrollTop - 6
        : trigger.getBoundingClientRect().top - card.getBoundingClientRect().top - 6
      : 0
    const idealTop = Math.max(0, Math.round(rawTop))
    const visibleCardHeight = card.clientHeight > 0 ? card.offsetHeight : measureNaturalHeight(card)
    const maxTop = Math.max(0, Math.floor(visibleCardHeight - submenuHeight))
    const nextTop = `${Math.min(idealTop, maxTop)}px`
    if (wrap.style.getPropertyValue('--submenu-top') !== nextTop) {
      wrap.style.setProperty('--submenu-top', nextTop)
    }
    return submenuHeight
  }, [])

  const fitMenu = useCallback((): void => {
    const shell = shellRef.current
    const card = cardRef.current
    if (!shell || !card) return
    const shellStyle = getComputedStyle(shell)
    const shellPadY = parsePx(shellStyle.paddingTop) + parsePx(shellStyle.paddingBottom)
    const cardHeight = measureNaturalHeight(card)
    const submenuHeight = alignSubmenu(openSubmenuRef.current)
    const desiredHeight = Math.ceil(shellPadY + Math.max(cardHeight, submenuHeight))
    if (lastSentHeightRef.current === desiredHeight) return
    lastSentHeightRef.current = desiredHeight
    void run({ type: 'menu-size', height: desiredHeight })
  }, [alignSubmenu, run])

  useLayoutEffect(
    () => () => {
      lastSentHeightRef.current = null
      void run({ type: 'menu-size', height: 0 })
    },
    [run],
  )

  useLayoutEffect(() => {
    fitMenu()
    const observer = new ResizeObserver(() => {
      fitMenu()
    })
    const shell = shellRef.current
    const card = cardRef.current
    const submenu = submenuRef.current
    const list = submenuListRef.current
    if (shell) observer.observe(shell)
    if (card) observer.observe(card)
    if (submenu) observer.observe(submenu)
    if (list) observer.observe(list)
    return () => {
      observer.disconnect()
    }
  }, [fitMenu, openSubmenu, recentBookmarks, recentVisits])

  useEffect(() => {
    if (openSubmenu === null || !focusSubmenuFirstRef.current) return
    focusSubmenuFirstRef.current = false
    const first = submenuRef.current?.querySelector<HTMLButtonElement>('[data-submenu-row]')
    first?.focus()
  }, [openSubmenu])

  const hoverSubmenuTrigger = useCallback(
    (kind: SubmenuKind): void => {
      clearTimers()
      if (openSubmenuRef.current === kind) return
      openTimerRef.current = window.setTimeout(() => {
        openTimerRef.current = null
        openedByRef.current = 'hover'
        setOpenSubmenu(kind)
      }, HOVER_OPEN_MS)
    },
    [clearTimers],
  )

  const hoverOtherRow = useCallback((): void => {
    cancelHoverOpen()
    if (openSubmenuRef.current === null || closeTimerRef.current !== null) return
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null
      openedByRef.current = null
      setOpenSubmenu(null)
    }, HOVER_CLOSE_MS)
  }, [cancelHoverOpen])

  const toggleSubmenuByClick = useCallback(
    (kind: SubmenuKind): void => {
      clearTimers()
      if (openSubmenuRef.current === kind) {
        if (openedByRef.current === 'hover') {
          openedByRef.current = 'click'
          return
        }
        openedByRef.current = null
        setOpenSubmenu(null)
        return
      }
      openedByRef.current = 'click'
      setOpenSubmenu(kind)
    },
    [clearTimers],
  )

  const closeSubmenuToParent = useCallback((): void => {
    clearTimers()
    const parentKind = openSubmenuRef.current
    openedByRef.current = null
    setOpenSubmenu(null)
    if (parentKind === 'bookmarks') bookmarksRowRef.current?.focus()
    else if (parentKind === 'history') historyRowRef.current?.focus()
  }, [clearTimers])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.altKey || event.ctrlKey || event.metaKey) return
      const active = document.activeElement
      const submenu = submenuRef.current

      if (event.key === 'Escape') {
        event.preventDefault()
        if (openSubmenuRef.current !== null) {
          closeSubmenuToParent()
          return
        }
        void run({ type: 'close-menu' })
        return
      }

      if (submenu !== null && active instanceof Node && submenu.contains(active)) {
        const items = [...submenu.querySelectorAll<HTMLButtonElement>('[data-submenu-row]')].filter(
          (button) => !button.disabled,
        )
        const itemIndex = items.findIndex((button) => button === active)
        if (event.key === 'ArrowRight') {
          event.preventDefault()
          closeSubmenuToParent()
          return
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          if (items.length === 0) return
          event.preventDefault()
          const step = event.key === 'ArrowDown' ? 1 : -1
          const nextIndex =
            itemIndex === -1
              ? step > 0
                ? 0
                : items.length - 1
              : (itemIndex + step + items.length) % items.length
          items[nextIndex]?.focus()
          return
        }
        if (event.key === 'Home' || event.key === 'End') {
          if (items.length === 0) return
          event.preventDefault()
          ;(event.key === 'Home' ? items[0] : items.at(-1))?.focus()
        }
        return
      }

      const card = cardRef.current
      if (!card) return
      const rows = [...card.querySelectorAll('[data-menu-row]')]
        .map(focusableIn)
        .filter((buttons) => buttons.length > 0)
      if (rows.length === 0) return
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
        const nextButton = rows[nextIndex]?.[0]
        nextButton?.focus()
        if (
          openSubmenuRef.current !== null &&
          nextButton?.getAttribute('data-menu-item') !== openSubmenuRef.current
        ) {
          clearTimers()
          openedByRef.current = null
          setOpenSubmenu(null)
        }
        return
      }

      if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault()
        const targetRow = event.key === 'Home' ? rows[0] : rows.at(-1)
        const nextButton = targetRow?.[0]
        nextButton?.focus()
        if (
          openSubmenuRef.current !== null &&
          nextButton?.getAttribute('data-menu-item') !== openSubmenuRef.current
        ) {
          clearTimers()
          openedByRef.current = null
          setOpenSubmenu(null)
        }
        return
      }

      if (event.key === 'ArrowLeft' && active instanceof HTMLButtonElement) {
        const itemId = active.getAttribute('data-menu-item')
        if (itemId === 'bookmarks' || itemId === 'history') {
          event.preventDefault()
          clearTimers()
          openedByRef.current = 'keyboard'
          if (openSubmenuRef.current === itemId) {
            const first = submenuRef.current?.querySelector<HTMLButtonElement>('[data-submenu-row]')
            first?.focus()
          } else {
            focusSubmenuFirstRef.current = true
            setOpenSubmenu(itemId)
          }
          return
        }
      }

      if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && rowIndex !== -1) {
        const buttons = rows[rowIndex]
        if (!buttons || buttons.length <= 1) {
          if (event.key === 'ArrowRight' && openSubmenuRef.current !== null) {
            event.preventDefault()
            clearTimers()
            openedByRef.current = null
            setOpenSubmenu(null)
          }
          return
        }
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
  }, [clearTimers, closeSubmenuToParent, run])

  const choose = (command: BrowserCommand): void => {
    const keepsOwnFocus =
      command.type === 'open-settings' ||
      command.type === 'find-open' ||
      command.type === 'new-window' ||
      command.type === 'quit'
    void run({ type: 'close-menu', restoreFocus: !keepsOwnFocus })
    void run(command)
  }

  const openLink = (url: string, inNewTab: boolean): void => {
    choose(inNewTab ? { type: 'new-tab', url } : { type: 'navigate', input: url })
  }

  return (
    <div
      ref={shellRef}
      className="overlay-shell menu-popover"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          void run({ type: 'close-menu' })
        }
      }}
    >
      {openSubmenu !== null && (
        <div ref={submenuWrapRef} className="menu-submenu-wrap" onMouseEnter={clearTimers}>
          <section
            ref={submenuRef}
            className="overlay-surface menu-submenu"
            role="menu"
            aria-label={openSubmenu === 'bookmarks' ? common.bookmarks : common.history}
            data-menu-submenu={openSubmenu}
          >
            <div ref={submenuListRef} className="menu-submenu-list">
              {openSubmenu === 'bookmarks' ? (
                recentBookmarks.length === 0 ? (
                  <p className="menu-submenu-empty">{menu.noBookmarks}</p>
                ) : (
                  recentBookmarks.map((bookmark) => {
                    const label = bookmark.title || plainAddress(bookmark.url)
                    return (
                      <button
                        key={bookmark.url}
                        type="button"
                        role="menuitem"
                        className="menu-item menu-submenu-item"
                        data-submenu-item="bookmark"
                        data-submenu-row=""
                        title={`${label}\n${bookmark.url}`}
                        onMouseDown={(event) => {
                          if (event.button === 1) event.preventDefault()
                        }}
                        onAuxClick={(event) => {
                          if (event.button !== 1) return
                          event.preventDefault()
                          openLink(bookmark.url, true)
                        }}
                        onClick={(event) => {
                          openLink(bookmark.url, event.metaKey || event.ctrlKey)
                        }}
                      >
                        <BookmarkIcon bookmark={bookmark} />
                        <span className="menu-item-label label">{label}</span>
                      </button>
                    )
                  })
                )
              ) : recentVisits === null ? null : recentVisits.length === 0 ? (
                <p className="menu-submenu-empty">{menu.noHistory}</p>
              ) : (
                recentVisits.map((visit) => {
                  const label = visit.title || plainAddress(visit.url)
                  return (
                    <button
                      key={visit.id}
                      type="button"
                      role="menuitem"
                      className="menu-item menu-submenu-item"
                      data-submenu-item="history"
                      data-submenu-row=""
                      title={`${label}\n${visit.url}`}
                      onMouseDown={(event) => {
                        if (event.button === 1) event.preventDefault()
                      }}
                      onAuxClick={(event) => {
                        if (event.button !== 1) return
                        event.preventDefault()
                        openLink(visit.url, true)
                      }}
                      onClick={(event) => {
                        openLink(visit.url, event.metaKey || event.ctrlKey)
                      }}
                    >
                      <Monogram host={hostOf(visit.url)} />
                      <span className="menu-item-label label">{label}</span>
                      <span className="menu-shortcut menu-submenu-meta" aria-hidden="true">
                        {TIME.format(visit.at)}
                      </span>
                    </button>
                  )
                })
              )}
            </div>
            <div className="menu-divider" role="separator" />
            {openSubmenu === 'bookmarks' ? (
              <button
                type="button"
                role="menuitem"
                className="menu-item menu-submenu-all"
                data-submenu-item="view-all-bookmarks"
                data-submenu-row=""
                title={menu.viewAllBookmarks}
                onClick={() => {
                  choose({ type: 'open-settings', section: 'library/bookmarks' })
                }}
              >
                <span className="menu-item-icon" aria-hidden="true">
                  {BOOKMARK}
                </span>
                <span className="menu-item-label label">{menu.viewAllBookmarks}</span>
                <span className="menu-shortcut" aria-hidden="true">
                  {shortcut('⌥⌘B', 'Ctrl+Shift+O')}
                </span>
              </button>
            ) : (
              <button
                type="button"
                role="menuitem"
                className="menu-item menu-submenu-all"
                data-submenu-item="view-all-history"
                data-submenu-row=""
                title={menu.viewAllHistory}
                onClick={() => {
                  choose({ type: 'open-settings', section: 'library/history' })
                }}
              >
                <span className="menu-item-icon" aria-hidden="true">
                  {CLOCK}
                </span>
                <span className="menu-item-label label">{menu.viewAllHistory}</span>
                <span className="menu-shortcut" aria-hidden="true">
                  {shortcut('⌘Y', 'Ctrl+H')}
                </span>
              </button>
            )}
          </section>
        </div>
      )}

      <div
        ref={cardRef}
        className="overlay-surface menu-card"
        role="menu"
        aria-label={toolbar.menu}
        onMouseLeave={cancelHoverOpen}
        onScroll={() => {
          alignSubmenu(openSubmenuRef.current)
        }}
      >
        <div className="menu-group" role="group">
          <MenuItem
            id="new-tab"
            icon={PLUS}
            label={menu.newTab}
            hint={shortcut('⌘T', 'Ctrl+T')}
            onHover={hoverOtherRow}
            onSelect={() => {
              choose({ type: 'new-tab' })
            }}
          />
          <MenuItem
            id="new-window"
            icon={WINDOW}
            label={menu.newWindow}
            hint={shortcut('⌘N', 'Ctrl+N')}
            onHover={hoverOtherRow}
            onSelect={() => {
              choose({ type: 'new-window' })
            }}
          />
          <MenuItem
            id="new-private-tab"
            icon={MASK}
            label={menu.newPrivateTab}
            hint={shortcut('⇧⌘N', 'Ctrl+Shift+N')}
            tone="private"
            onHover={hoverOtherRow}
            onSelect={() => {
              choose({ type: 'new-tab', isPrivate: true })
            }}
          />
          <MenuItem
            id="reopen-tab"
            icon={REOPEN}
            label={menu.reopenTab}
            hint={shortcut('⇧⌘T', 'Ctrl+Shift+T')}
            onHover={hoverOtherRow}
            onSelect={() => {
              choose({ type: 'reopen-tab' })
            }}
          />
        </div>

        <div className="menu-group" role="group">
          <MenuItem
            id="accounts"
            icon={KEY}
            label={menu.accountsAndPasswords}
            onHover={hoverOtherRow}
            onSelect={() => {
              choose({ type: 'open-settings', section: 'accounts' })
            }}
          />
          <MenuItem
            id="bookmarks"
            icon={BOOKMARK}
            label={common.bookmarks}
            hasSubmenu
            expanded={openSubmenu === 'bookmarks'}
            buttonRef={bookmarksRowRef}
            onHover={() => {
              hoverSubmenuTrigger('bookmarks')
            }}
            onLeave={cancelHoverOpen}
            onSelect={() => {
              toggleSubmenuByClick('bookmarks')
            }}
          />
          <MenuItem
            id="bookmarks-bar"
            icon={FOLDER}
            label={bookmarks.barLabel}
            hint={shortcut('⇧⌘B', 'Ctrl+Shift+B')}
            checked={showBookmarksBar}
            onHover={hoverOtherRow}
            onSelect={() => {
              choose({ type: 'set-bookmarks-bar', show: !showBookmarksBar })
            }}
          />
          <MenuItem
            id="history"
            icon={CLOCK}
            label={common.history}
            hasSubmenu
            expanded={openSubmenu === 'history'}
            buttonRef={historyRowRef}
            onHover={() => {
              hoverSubmenuTrigger('history')
            }}
            onLeave={cancelHoverOpen}
            onSelect={() => {
              toggleSubmenuByClick('history')
            }}
          />
          <MenuItem
            id="downloads"
            icon={DOWNLOAD}
            label={common.downloads}
            hint={shortcut('⌥⌘L', 'Ctrl+J')}
            onHover={hoverOtherRow}
            onSelect={() => {
              choose({ type: 'open-settings', section: 'library/downloads' })
            }}
          />
        </div>

        <div className="menu-group" role="group">
          <div
            className="menu-zoom-row"
            role="group"
            aria-label={menu.zoom}
            data-menu-row=""
            onMouseEnter={hoverOtherRow}
          >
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
          <MenuItem
            id="find"
            icon={SEARCH}
            label={menu.find}
            hint={shortcut('⌘F', 'Ctrl+F')}
            disabled={!hasLivePage}
            onHover={hoverOtherRow}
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
            onHover={hoverOtherRow}
            onSelect={() => {
              choose({ type: 'print' })
            }}
          />
        </div>

        <div className="menu-group" role="group">
          <MenuItem
            id="settings"
            icon={SLIDERS}
            label={common.settings}
            hint={shortcut('⌘,', 'Ctrl+,')}
            onHover={hoverOtherRow}
            onSelect={() => {
              choose({ type: 'open-settings' })
            }}
          />
          <MenuItem
            id="about"
            icon={INFO}
            label={menu.about}
            onHover={hoverOtherRow}
            onSelect={() => {
              choose({ type: 'open-settings', section: 'about' })
            }}
          />
          <MenuItem
            id="quit"
            icon={POWER}
            label={menu.quit}
            {...(IS_MAC && { hint: '⌘Q' })}
            onHover={hoverOtherRow}
            onSelect={() => {
              choose({ type: 'quit' })
            }}
          />
        </div>
      </div>
    </div>
  )
}

/** Browser menu popover anchored below the toolbar on the right edge of the window. */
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
      showBookmarksBar={state.settings.showBookmarksBar}
      bookmarkItems={state.bookmarkItems}
      historyVersion={state.historyVersion}
    />
  )
}
