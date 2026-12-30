import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import type { AgentState } from '../shared/agents.ts'
import {
  canReorderTogether,
  groupTabs,
  reorderTabIds,
  type DropPosition,
} from '../shared/tab-order.ts'
import type { SettingsTab, TabState } from '../shared/types.ts'
import { colorOf, statusOf, titleOf } from './agent-status.ts'
import { CLOSE, MASK, PLUS, SLIDERS, VOLUME, VOLUME_OFF } from './icons.tsx'
import { Initials } from './Monogram.tsx'
import { SiteIcon } from './SiteIcon.tsx'
import { useText } from './text.ts'

/** Horizontal pointer travel (px) before a tab press enters drag-to-reorder mode. */
const DRAG_THRESHOLD = 5
/** Fallback delay (ms) to clear post-drag click suppression if no click follows pointer release. */
const CLICK_SUPPRESS_MS = 400

interface DragVisual {
  draggedId: number
  targetId: number | null
  position: DropPosition | null
}

interface DragSession {
  tabId: number
  pointerId: number
  startX: number
  active: boolean
  targetId: number | null
  position: DropPosition | null
}

function computeDropTarget(
  nav: HTMLElement,
  tabs: readonly TabState[],
  draggedId: number,
  clientX: number,
): { targetId: number; position: DropPosition } | null {
  const draggedTab = tabs.find((tab) => tab.id === draggedId)
  if (!draggedTab) return null
  const tabsById = new Map(tabs.map((tab) => [tab.id, tab]))
  const order = tabs.map((tab) => tab.id)

  const validDrop = (
    targetId: number,
    position: DropPosition,
  ): { targetId: number; position: DropPosition } | null => {
    if (targetId === draggedId) return null
    const next = reorderTabIds(order, tabsById, draggedId, targetId, position)
    const changed = next.some((id, index) => id !== order[index])
    return changed ? { targetId, position } : null
  }

  interface TabBox {
    tab: TabState
    rect: DOMRect
    sameZone: boolean
  }

  const boxes: TabBox[] = []
  for (const node of nav.querySelectorAll<HTMLElement>('[data-tab-id]')) {
    const id = Number(node.dataset['tabId'])
    const tab = tabsById.get(id)
    if (!tab) continue
    boxes.push({
      tab,
      rect: node.getBoundingClientRect(),
      sameZone: canReorderTogether(draggedTab, tab),
    })
  }
  boxes.sort((a, b) => a.rect.left - b.rect.left)

  const hovered = boxes.find(({ rect }) => clientX >= rect.left && clientX <= rect.right)
  if (hovered) {
    if (!hovered.sameZone || hovered.tab.id === draggedId) return null
    const mid = hovered.rect.left + hovered.rect.width / 2
    return validDrop(hovered.tab.id, clientX < mid ? 'before' : 'after')
  }

  const sameZoneBoxes = boxes.filter((box) => box.sameZone)
  const first = sameZoneBoxes[0]
  const last = sameZoneBoxes.at(-1)
  if (!first || !last || sameZoneBoxes.length < 2) return null

  if (clientX < first.rect.left) {
    const blockedByOtherZone = boxes.some(
      (box) => !box.sameZone && box.rect.left < first.rect.left && clientX <= box.rect.right,
    )
    return blockedByOtherZone ? null : validDrop(first.tab.id, 'before')
  }

  if (clientX > last.rect.right) {
    const blockedByOtherZone = boxes.some(
      (box) => !box.sameZone && box.rect.right > last.rect.right && clientX >= box.rect.left,
    )
    return blockedByOtherZone ? null : validDrop(last.tab.id, 'after')
  }

  let leftBox: TabBox | undefined
  let rightBox: TabBox | undefined
  for (const box of sameZoneBoxes) {
    if (box.rect.right < clientX) leftBox = box
    else if (box.rect.left > clientX && rightBox === undefined) rightBox = box
  }
  if (rightBox) {
    const beforeRight = validDrop(rightBox.tab.id, 'before')
    if (beforeRight) return beforeRight
  }
  if (leftBox) return validDrop(leftBox.tab.id, 'after')
  return null
}

function Tab({
  tab,
  active,
  busy,
  dragging,
  dropPosition,
  onTabPointerDown,
  onTabContextMenu,
}: {
  tab: TabState
  active: boolean
  busy: boolean
  dragging: boolean
  dropPosition: DropPosition | null
  onTabPointerDown: (event: ReactPointerEvent<HTMLDivElement>, tab: TabState) => void
  onTabContextMenu: (event: ReactMouseEvent<HTMLDivElement>, tab: TabState) => void
}) {
  const { toolbar: words } = useText()
  const { run } = window.browser
  const showAudio = tab.audible || tab.muted
  const tooltip = tab.account === null ? tab.title : words.tabAs(tab.title, tab.account)
  const audioLabel = tab.muted ? words.unmuteTab(tab.title) : words.muteTab(tab.title)
  const className = [
    'tab',
    active ? 'active' : '',
    tab.isPrivate ? 'private' : '',
    tab.pinned ? 'pinned' : '',
    tab.pinned && showAudio ? 'has-audio' : '',
    dragging ? 'dragging' : '',
    dropPosition === 'before' ? 'drop-before' : '',
    dropPosition === 'after' ? 'drop-after' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div
      className={className}
      data-tab-id={tab.id}
      data-pinned={tab.pinned ? 'true' : undefined}
      onContextMenu={(event) => {
        onTabContextMenu(event, tab)
      }}
      onPointerDown={(event) => {
        onTabPointerDown(event, tab)
      }}
    >
      <button
        type="button"
        className="tab-title"
        aria-current={active ? 'page' : undefined}
        aria-label={tab.pinned ? tooltip : undefined}
        title={tooltip}
        onClick={() => void run({ type: 'select-tab', id: tab.id })}
      >
        {tab.isPrivate && tab.icon === 0 && !tab.loading ? (
          MASK
        ) : tab.account === null ? (
          <SiteIcon tab={tab} busy={tab.loading || busy} />
        ) : (
          <Initials account={tab.account} live={tab.loading || busy} />
        )}
        {!tab.pinned && <span className="label">{tab.title}</span>}
      </button>
      {showAudio && (
        <button
          type="button"
          className={`icon small audio-button${tab.muted ? ' muted' : ''}`}
          aria-label={audioLabel}
          aria-pressed={tab.muted}
          title={audioLabel}
          onPointerDown={(event) => {
            event.stopPropagation()
          }}
          onClick={(event) => {
            event.stopPropagation()
            void run({ type: 'mute-tab', id: tab.id })
          }}
        >
          {tab.muted ? VOLUME_OFF : VOLUME}
        </button>
      )}
      {!tab.pinned && (
        <button
          type="button"
          className="icon small tab-close"
          aria-label={words.closeTab(tab.title)}
          onPointerDown={(event) => {
            event.stopPropagation()
          }}
          onClick={(event) => {
            event.stopPropagation()
            void run({ type: 'close-tab', id: tab.id })
          }}
        >
          {CLOSE}
        </button>
      )}
    </div>
  )
}

/** The browser's own tab: an icon instead of a dot tells it from any page. */
function Settings({ active }: { active: boolean }) {
  const { common, toolbar: words } = useText()
  const { run } = window.browser
  return (
    <div className={active ? 'tab own active' : 'tab own'}>
      <button
        type="button"
        className="tab-title"
        aria-current={active ? 'page' : undefined}
        title={common.settings}
        onClick={() => void run({ type: 'open-settings' })}
      >
        {SLIDERS}
        <span className="label">{common.settings}</span>
      </button>
      <button
        type="button"
        className="icon small tab-close"
        aria-label={words.closeTab(common.settings)}
        onClick={() => void run({ type: 'close-settings' })}
      >
        {CLOSE}
      </button>
    </div>
  )
}

interface Props {
  tabs: TabState[]
  agents: AgentState[]
  activeId: number | null
  settings: SettingsTab | null
}

/** All the tabs of one agent, side by side. Folded, only the one on screen stays visible. */
function TabGroup({
  agent,
  tabs,
  activeId,
  drag,
  onTabPointerDown,
  onTabContextMenu,
}: Omit<Props, 'agents' | 'settings'> & {
  agent: AgentState
  drag: DragVisual | null
  onTabPointerDown: (event: ReactPointerEvent<HTMLDivElement>, tab: TabState) => void
  onTabContextMenu: (event: ReactMouseEvent<HTMLDivElement>, tab: TabState) => void
}) {
  const texts = useText()
  const [folded, setFolded] = useState(false)
  const shown = folded ? tabs.filter((tab) => tab.id === activeId) : tabs
  const working = agent.connected && agent.doing !== null
  return (
    <div className="tab-group" role="group" aria-label={titleOf(agent)} style={colorOf(agent)}>
      <button
        type="button"
        className="group-name"
        aria-expanded={!folded}
        title={`${titleOf(agent)}: ${statusOf(agent, tabs.length, texts)}`}
        onClick={() => {
          setFolded(!folded)
        }}
      >
        <span className="label">{titleOf(agent)}</span>
        {folded && <span className="count">{tabs.length}</span>}
      </button>
      {shown.map((tab) => (
        <Tab
          key={tab.id}
          tab={tab}
          active={tab.id === activeId}
          busy={working}
          dragging={drag?.draggedId === tab.id}
          dropPosition={drag?.targetId === tab.id ? drag.position : null}
          onTabPointerDown={onTabPointerDown}
          onTabContextMenu={onTabContextMenu}
        />
      ))}
    </div>
  )
}

/** How long the button is held before it offers the other kind of tab. */
const HOLD = 450

function NewTabButton() {
  const { common, toolbar } = useText()
  const { run } = window.browser
  const timer = useRef(0)
  const held = useRef(false)
  const offer = (button: HTMLElement): void => {
    window.clearTimeout(timer.current)
    const { left, bottom } = button.getBoundingClientRect()
    void run({ type: 'open-tab-menu', x: left, y: bottom + 6 })
  }
  const letGo = (): void => {
    window.clearTimeout(timer.current)
  }
  return (
    <button
      type="button"
      className="icon"
      aria-label={common.newTab}
      aria-haspopup="menu"
      title={toolbar.newTabHint}
      onPointerDown={({ button, currentTarget }) => {
        held.current = false
        if (button !== 0) return
        timer.current = window.setTimeout(() => {
          held.current = true
          offer(currentTarget)
        }, HOLD)
      }}
      onPointerUp={letGo}
      onPointerLeave={letGo}
      onContextMenu={({ currentTarget }) => {
        offer(currentTarget)
      }}
      onClick={({ detail }) => {
        // Letting go after holding is not a click; the keyboard (detail 0) never holds.
        if (detail === 0 || !held.current) void run({ type: 'new-tab' })
      }}
    >
      {PLUS}
    </button>
  )
}

export function TabStrip({ tabs, agents, activeId, settings }: Props) {
  const { toolbar } = useText()
  const navRef = useRef<HTMLElement>(null)
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs

  const [drag, setDrag] = useState<DragVisual | null>(null)
  const sessionRef = useRef<DragSession | null>(null)
  const suppressClickRef = useRef(false)
  const suppressCleanupRef = useRef<(() => void) | null>(null)
  const cancelSessionRef = useRef<((updateState?: boolean) => void) | null>(null)

  const clearSuppressClick = (): void => {
    suppressCleanupRef.current?.()
    suppressCleanupRef.current = null
    suppressClickRef.current = false
  }

  const armSuppressClick = (waitForPointerId: number | null): void => {
    clearSuppressClick()
    suppressClickRef.current = true
    let timer = 0
    const scheduleReset = (): void => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        clearSuppressClick()
      }, CLICK_SUPPRESS_MS)
    }
    if (waitForPointerId === null) {
      scheduleReset()
      suppressCleanupRef.current = () => {
        window.clearTimeout(timer)
      }
      return
    }
    const onRelease = (releaseEvent: PointerEvent): void => {
      if (releaseEvent.pointerId !== waitForPointerId) return
      window.removeEventListener('pointerup', onRelease)
      window.removeEventListener('pointercancel', onRelease)
      scheduleReset()
    }
    window.addEventListener('pointerup', onRelease)
    window.addEventListener('pointercancel', onRelease)
    suppressCleanupRef.current = () => {
      window.removeEventListener('pointerup', onRelease)
      window.removeEventListener('pointercancel', onRelease)
      window.clearTimeout(timer)
    }
  }

  useEffect(
    () => () => {
      cancelSessionRef.current?.(false)
      clearSuppressClick()
    },
    [],
  )

  const onTabContextMenu = (event: ReactMouseEvent<HTMLDivElement>, tab: TabState): void => {
    event.preventDefault()
    cancelSessionRef.current?.()
    let x = event.clientX
    let y = event.clientY
    if (x === 0 && y === 0) {
      const rect = event.currentTarget.getBoundingClientRect()
      x = rect.left + rect.width / 2
      y = rect.bottom
    }
    void window.browser.run({
      type: 'open-tab-context-menu',
      id: tab.id,
      x,
      y,
    })
  }

  const onTabPointerDown = (event: ReactPointerEvent<HTMLDivElement>, tab: TabState): void => {
    if (event.button !== 0) return
    if (event.target instanceof Element && event.target.closest('.tab-close, .audio-button')) {
      return
    }
    cancelSessionRef.current?.()
    clearSuppressClick()

    const session: DragSession = {
      tabId: tab.id,
      pointerId: event.pointerId,
      startX: event.clientX,
      active: false,
      targetId: null,
      position: null,
    }
    sessionRef.current = session

    const finish = (commit: boolean, waitForRelease = false, updateState = true): void => {
      removeListeners()
      const current = sessionRef.current
      sessionRef.current = null
      if (!current) return
      const nav = navRef.current
      if (nav && current.active) {
        try {
          if (nav.hasPointerCapture(current.pointerId)) {
            nav.releasePointerCapture(current.pointerId)
          }
        } catch {
          // Synthetic pointers do not hold capture.
        }
      }
      if (current.active) {
        if (updateState) {
          armSuppressClick(waitForRelease ? current.pointerId : null)
        }
        if (commit && current.targetId !== null && current.position !== null) {
          void window.browser.run({
            type: 'move-tab',
            id: current.tabId,
            targetId: current.targetId,
            position: current.position,
          })
        }
      }
      if (updateState) setDrag(null)
    }

    const onPointerMove = (moveEvent: PointerEvent): void => {
      const current = sessionRef.current
      if (!current || moveEvent.pointerId !== current.pointerId) return
      if ((moveEvent.buttons & 1) === 0) {
        finish(false)
        return
      }
      const liveTabs = tabsRef.current
      if (!liveTabs.some((candidate) => candidate.id === current.tabId)) {
        finish(false)
        return
      }
      if (!current.active) {
        if (Math.abs(moveEvent.clientX - current.startX) <= DRAG_THRESHOLD) return
        current.active = true
        try {
          navRef.current?.setPointerCapture(current.pointerId)
        } catch {
          // Synthetic pointers cannot be captured; window listeners still track them.
        }
      }
      const nav = navRef.current
      if (!nav) return
      const drop = computeDropTarget(nav, liveTabs, current.tabId, moveEvent.clientX)
      const nextTargetId = drop?.targetId ?? null
      const nextPosition = drop?.position ?? null
      if (current.targetId !== nextTargetId || current.position !== nextPosition) {
        current.targetId = nextTargetId
        current.position = nextPosition
      }
      setDrag((prev) =>
        prev?.draggedId === current.tabId &&
        prev.targetId === nextTargetId &&
        prev.position === nextPosition
          ? prev
          : { draggedId: current.tabId, targetId: nextTargetId, position: nextPosition },
      )
    }

    const onPointerUp = (upEvent: PointerEvent): void => {
      if (sessionRef.current?.pointerId !== upEvent.pointerId) return
      finish(true)
    }

    const onPointerCancel = (cancelEvent: PointerEvent): void => {
      if (sessionRef.current?.pointerId !== cancelEvent.pointerId) return
      finish(false)
    }

    const onKeyDown = (keyEvent: KeyboardEvent): void => {
      if (keyEvent.key !== 'Escape') return
      finish(false, true)
    }

    const onBlur = (): void => {
      finish(false)
    }

    const removeListeners = (): void => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onBlur)
      cancelSessionRef.current = null
    }

    cancelSessionRef.current = (updateState = true) => {
      finish(false, false, updateState)
    }
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onBlur)
  }

  return (
    <nav
      ref={navRef}
      className="tabs"
      aria-label={toolbar.tabs}
      onPointerDownCapture={(event) => {
        if (event.button === 0 && sessionRef.current === null) clearSuppressClick()
      }}
      onClickCapture={(event) => {
        if (!suppressClickRef.current || event.detail === 0) return
        clearSuppressClick()
        event.stopPropagation()
        event.preventDefault()
      }}
      onClick={(event) => {
        // A mouse click leaves no focus behind; the keyboard (detail 0) keeps it.
        if (event.detail > 0 && document.activeElement instanceof HTMLElement)
          document.activeElement.blur()
      }}
    >
      {groupTabs(tabs).map((group) => {
        const [tab] = group
        const agent = agents.find((candidate) => candidate.id === tab.agentId)
        if (!agent) {
          return (
            <Tab
              key={tab.id}
              tab={tab}
              active={tab.id === activeId}
              busy={false}
              dragging={drag?.draggedId === tab.id}
              dropPosition={drag?.targetId === tab.id ? drag.position : null}
              onTabPointerDown={onTabPointerDown}
              onTabContextMenu={onTabContextMenu}
            />
          )
        }
        return (
          <TabGroup
            key={agent.id}
            agent={agent}
            tabs={group}
            activeId={activeId}
            drag={drag}
            onTabPointerDown={onTabPointerDown}
            onTabContextMenu={onTabContextMenu}
          />
        )
      })}
      {settings && <Settings active={settings.active} />}
      <NewTabButton />
    </nav>
  )
}
