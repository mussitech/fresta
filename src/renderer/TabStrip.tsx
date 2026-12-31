import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import type { AgentState } from '../shared/agents.ts'
import { canReorderTogether, groupTabs, tabZoneOf } from '../shared/tab-order.ts'
import type { SettingsTab, TabState } from '../shared/types.ts'
import { colorOf, statusOf, titleOf } from './agent-status.ts'
import { CLOSE, MASK, PLUS, SLIDERS, VOLUME, VOLUME_OFF } from './icons.tsx'
import {
  computeHorizontalDragFrame,
  createHorizontalDragSnapshot,
  dropCommandOf,
  settledOffsetsOf,
  type HorizontalDragFrame,
  type HorizontalDragSnapshot,
} from './live-drag.ts'
import { Initials } from './Monogram.tsx'
import { SiteIcon } from './SiteIcon.tsx'
import { useText } from './text.ts'
import { useClickSuppress } from './useClickSuppress.ts'

/** Horizontal pointer travel (px) before a tab press enters drag-to-reorder mode. */
const DRAG_THRESHOLD = 5
/** Fallback horizontal gap (px) matching `.tabs` / `.tab-group` when only one tab is in a zone. */
const TAB_GAP = 4
/** Upper bound (ms) to hold settled post-drop transforms while waiting for main-process reorder state. */
const SETTLE_TIMEOUT_MS = 160
/** Duration (ms) to keep `.tab-entering` on newly added tabs while `--motion-fast` fade-in runs. */
const TAB_ENTER_DURATION_MS = 180

interface DragVisual {
  draggedId: number
  dx: number
  toIndex: number
  zoneIds: ReadonlySet<number>
  neighborOffsets: ReadonlyMap<number, number>
}

interface SettlingVisual {
  beforeOrderKey: string
  offsets: ReadonlyMap<number, number>
}

interface TabDragPresentation {
  dragging: boolean
  sliding: boolean
  offset: number | null
  targetIndex: number | null
}

interface DragSession {
  tabId: number
  pointerId: number
  startX: number
  startScrollLeft: number
  snapshotKey: string
  active: boolean
  snapshot: HorizontalDragSnapshot<number> | null
  zoneIds: ReadonlySet<number>
  frame: HorizontalDragFrame<number> | null
}

function tabsStructureKey(tabs: readonly TabState[]): string {
  return tabs.map((tab) => `${tab.id}:${tab.pinned ? 1 : 0}:${tab.agentId ?? ''}`).join('|')
}

/**
 * Identity key for tabs whose layout affects `dragged`'s horizontal zone:
 * pinned drags only depend on pinned tabs; agent drags depend on pinned + same agent group;
 * normal drags depend on all tabs. Prevents unrelated zone updates from cancelling an active drag.
 */
function dragZoneLayoutKey(tabs: readonly TabState[], dragged: TabState): string {
  const draggedZone = tabZoneOf(dragged)
  return tabs
    .filter((candidate) => {
      const zone = tabZoneOf(candidate)
      if (draggedZone === 'pinned') return zone === 'pinned'
      if (draggedZone === 'agent') {
        return zone === 'pinned' || (zone === 'agent' && candidate.agentId === dragged.agentId)
      }
      return true
    })
    .map(
      (candidate) =>
        `${candidate.id}:${candidate.pinned ? 1 : 0}:${candidate.audible || candidate.muted ? 1 : 0}:${candidate.agentId ?? ''}`,
    )
    .join('|')
}

function captureTabZoneSnapshot(
  nav: HTMLElement,
  tabs: readonly TabState[],
  draggedId: number,
  appliedOffsets: ReadonlyMap<number, number> | null,
): HorizontalDragSnapshot<number> | null {
  const draggedTab = tabs.find((tab) => tab.id === draggedId)
  if (!draggedTab) return null
  const tabsById = new Map(tabs.map((tab) => [tab.id, tab]))
  const rawBoxes: { id: number; left: number; right: number; width: number }[] = []
  for (const node of nav.querySelectorAll<HTMLElement>('[data-tab-id]')) {
    const id = Number(node.dataset['tabId'])
    const candidate = tabsById.get(id)
    if (!candidate || !canReorderTogether(draggedTab, candidate)) continue
    const rect = node.getBoundingClientRect()
    const offset = appliedOffsets?.get(id) ?? 0
    rawBoxes.push({ id, left: rect.left - offset, right: rect.right - offset, width: rect.width })
  }
  return createHorizontalDragSnapshot(rawBoxes, draggedId, TAB_GAP)
}

function presentationOfTab(
  tabId: number,
  drag: DragVisual | null,
  settling: SettlingVisual | null,
): TabDragPresentation {
  if (drag !== null) {
    if (drag.draggedId === tabId) {
      return { dragging: true, sliding: false, offset: drag.dx, targetIndex: drag.toIndex }
    }
    if (drag.zoneIds.has(tabId)) {
      return {
        dragging: false,
        sliding: true,
        offset: drag.neighborOffsets.get(tabId) ?? 0,
        targetIndex: null,
      }
    }
    return { dragging: false, sliding: false, offset: null, targetIndex: null }
  }
  if (settling !== null) {
    const settled = settling.offsets.get(tabId)
    if (settled !== undefined) {
      return { dragging: false, sliding: false, offset: settled, targetIndex: null }
    }
  }
  return { dragging: false, sliding: false, offset: null, targetIndex: null }
}

function Tab({
  tab,
  active,
  busy,
  entering,
  presentation,
  onTabPointerDown,
  onTabContextMenu,
}: {
  tab: TabState
  active: boolean
  busy: boolean
  entering: boolean
  presentation: TabDragPresentation
  onTabPointerDown: (event: ReactPointerEvent<HTMLDivElement>, tab: TabState) => void
  onTabContextMenu: (event: ReactMouseEvent<HTMLDivElement>, tab: TabState) => void
}) {
  const { toolbar: words } = useText()
  const { run } = window.browser
  const showAudio = tab.audible || tab.muted
  const tooltip = tab.account === null ? tab.title : words.tabAs(tab.title, tab.account)
  const audioLabel = tab.muted ? words.unmuteTab(tab.title) : words.muteTab(tab.title)
  const { dragging, sliding, offset, targetIndex } = presentation
  const className = [
    'tab',
    active ? 'active' : '',
    tab.isPrivate ? 'private' : '',
    tab.pinned ? 'pinned' : '',
    tab.pinned && showAudio ? 'has-audio' : '',
    entering && !dragging ? 'tab-entering' : '',
    dragging ? 'dragging' : '',
    sliding ? 'tab-sliding' : '',
  ]
    .filter(Boolean)
    .join(' ')
  const style: CSSProperties | undefined =
    offset !== null ? { transform: `translateX(${offset}px)` } : undefined

  return (
    <div
      className={className}
      style={style}
      data-tab-id={tab.id}
      data-pinned={tab.pinned ? 'true' : undefined}
      data-drag-target-index={dragging && targetIndex !== null ? targetIndex : undefined}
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
  enteringTabIds,
  drag,
  settling,
  onTabPointerDown,
  onTabContextMenu,
}: Omit<Props, 'agents' | 'settings'> & {
  agent: AgentState
  enteringTabIds: ReadonlySet<number>
  drag: DragVisual | null
  settling: SettlingVisual | null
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
          entering={enteringTabIds.has(tab.id)}
          presentation={presentationOfTab(tab.id, drag, settling)}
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

  const structureKey = tabsStructureKey(tabs)
  const seenTabIdsRef = useRef<Set<number> | null>(null)
  if (seenTabIdsRef.current === null) {
    seenTabIdsRef.current = new Set(tabs.map((tab) => tab.id))
  }
  const [enteringIds, setEnteringIds] = useState<ReadonlySet<number>>(() => new Set())
  const enterTimersRef = useRef<Map<number, number>>(new Map())
  const seenTabIds = seenTabIdsRef.current
  const newlyAddedIds = tabs.filter((tab) => !seenTabIds.has(tab.id)).map((tab) => tab.id)
  const enteringTabIds =
    newlyAddedIds.length === 0 ? enteringIds : new Set([...enteringIds, ...newlyAddedIds])

  const [drag, setDrag] = useState<DragVisual | null>(null)
  const [settling, setSettling] = useState<SettlingVisual | null>(null)
  const settleTimerRef = useRef(0)
  const sessionRef = useRef<DragSession | null>(null)
  const cancelSessionRef = useRef<((updateState?: boolean) => void) | null>(null)
  const { clearSuppressClick, armSuppressClick, onPointerDownCapture, onClickCapture } =
    useClickSuppress(() => sessionRef.current !== null)

  const activeSettling =
    settling !== null && settling.beforeOrderKey === structureKey ? settling : null
  const appliedOffsetsRef = useRef<ReadonlyMap<number, number> | null>(null)

  useLayoutEffect(() => {
    if (drag !== null) {
      const map = new Map(drag.neighborOffsets)
      map.set(drag.draggedId, drag.dx)
      appliedOffsetsRef.current = map
    } else {
      appliedOffsetsRef.current = activeSettling?.offsets ?? null
    }
  }, [drag, activeSettling])

  const clearSettling = (): void => {
    window.clearTimeout(settleTimerRef.current)
    settleTimerRef.current = 0
    setSettling(null)
  }

  useEffect(() => {
    const currentIds = new Set(tabs.map((tab) => tab.id))
    const seen = seenTabIdsRef.current
    if (!seen) return
    const added: number[] = []
    for (const id of currentIds) {
      if (!seen.has(id)) {
        seen.add(id)
        added.push(id)
      }
    }
    for (const id of [...seen]) {
      if (!currentIds.has(id)) seen.delete(id)
    }
    for (const [id, timer] of enterTimersRef.current) {
      if (!currentIds.has(id)) {
        window.clearTimeout(timer)
        enterTimersRef.current.delete(id)
      }
    }
    if (added.length === 0) {
      setEnteringIds((prev) => {
        if (prev.size === 0) return prev
        let removed = false
        for (const id of prev) {
          if (!currentIds.has(id)) {
            removed = true
            break
          }
        }
        if (!removed) return prev
        const next = new Set<number>()
        for (const id of prev) {
          if (currentIds.has(id)) next.add(id)
        }
        return next
      })
      return
    }
    setEnteringIds((prev) => {
      const next = new Set(prev)
      for (const id of added) next.add(id)
      return next
    })
    for (const id of added) {
      const existing = enterTimersRef.current.get(id)
      if (existing !== undefined) window.clearTimeout(existing)
      const timer = window.setTimeout(() => {
        enterTimersRef.current.delete(id)
        setEnteringIds((prev) => {
          if (!prev.has(id)) return prev
          const next = new Set(prev)
          next.delete(id)
          return next
        })
      }, TAB_ENTER_DURATION_MS)
      enterTimersRef.current.set(id, timer)
    }
  }, [tabs])

  useEffect(() => {
    if (settling !== null && settling.beforeOrderKey !== structureKey) {
      window.clearTimeout(settleTimerRef.current)
      settleTimerRef.current = 0
      setSettling(null)
    }
  }, [settling, structureKey])

  useEffect(
    () => () => {
      cancelSessionRef.current?.(false)
      window.clearTimeout(settleTimerRef.current)
      for (const timer of enterTimersRef.current.values()) {
        window.clearTimeout(timer)
      }
      enterTimersRef.current.clear()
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
    clearSettling()
    clearSuppressClick()

    const session: DragSession = {
      tabId: tab.id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startScrollLeft: navRef.current?.scrollLeft ?? 0,
      snapshotKey: '',
      active: false,
      snapshot: null,
      zoneIds: new Set(),
      frame: null,
    }
    sessionRef.current = session

    const captureTarget = navRef.current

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
        if (commit && current.snapshot && current.frame) {
          const liveTabs = tabsRef.current
          const liveDragged = liveTabs.find((candidate) => candidate.id === current.tabId)
          const layoutStillValid =
            liveDragged !== undefined &&
            dragZoneLayoutKey(liveTabs, liveDragged) === current.snapshotKey
          const drop = layoutStillValid ? dropCommandOf(current.snapshot, current.frame) : null
          if (drop !== null) {
            if (updateState) {
              window.clearTimeout(settleTimerRef.current)
              setSettling({
                beforeOrderKey: tabsStructureKey(tabsRef.current),
                offsets: settledOffsetsOf(current.snapshot, current.frame.toIndex),
              })
              settleTimerRef.current = window.setTimeout(() => {
                settleTimerRef.current = 0
                setSettling(null)
              }, SETTLE_TIMEOUT_MS)
            }
            void window.browser.run({
              type: 'move-tab',
              id: current.tabId,
              targetId: drop.targetId,
              position: drop.position,
            })
          }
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
      const liveDragged = liveTabs.find((candidate) => candidate.id === current.tabId)
      if (!liveDragged) {
        finish(false)
        return
      }
      const nav = navRef.current
      if (!nav) return
      if (!current.active) {
        if (Math.abs(moveEvent.clientX - current.startX) <= DRAG_THRESHOLD) return
        const snapshot = captureTabZoneSnapshot(
          nav,
          liveTabs,
          current.tabId,
          appliedOffsetsRef.current,
        )
        if (!snapshot) {
          finish(false)
          return
        }
        current.active = true
        current.startScrollLeft = nav.scrollLeft
        current.snapshot = snapshot
        current.snapshotKey = dragZoneLayoutKey(liveTabs, liveDragged)
        current.zoneIds = new Set(snapshot.items.map((item) => item.id))
        try {
          nav.setPointerCapture(current.pointerId)
        } catch {
          // Synthetic pointers cannot be captured; window listeners still track them.
        }
      } else if (dragZoneLayoutKey(liveTabs, liveDragged) !== current.snapshotKey) {
        finish(false)
        return
      }
      const snapshot = current.snapshot
      if (!snapshot) return
      const rawDx = moveEvent.clientX - current.startX + (nav.scrollLeft - current.startScrollLeft)
      const frame = computeHorizontalDragFrame(snapshot, rawDx)
      current.frame = frame
      const zoneIds = current.zoneIds
      setDrag((prev) =>
        prev?.draggedId === frame.draggedId &&
        prev.dx === frame.dx &&
        prev.toIndex === frame.toIndex
          ? prev
          : {
              draggedId: frame.draggedId,
              dx: frame.dx,
              toIndex: frame.toIndex,
              zoneIds,
              neighborOffsets: frame.neighborOffsets,
            },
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

    const onLostPointerCapture = (lostEvent: PointerEvent): void => {
      if (sessionRef.current?.pointerId !== lostEvent.pointerId || !sessionRef.current.active) {
        return
      }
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
      captureTarget?.removeEventListener('lostpointercapture', onLostPointerCapture)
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
    captureTarget?.addEventListener('lostpointercapture', onLostPointerCapture)
  }

  return (
    <nav
      ref={navRef}
      className="tabs"
      aria-label={toolbar.tabs}
      onPointerDownCapture={onPointerDownCapture}
      onClickCapture={onClickCapture}
      onContextMenu={() => {
        cancelSessionRef.current?.()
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
              entering={enteringTabIds.has(tab.id)}
              presentation={presentationOfTab(tab.id, drag, activeSettling)}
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
            enteringTabIds={enteringTabIds}
            drag={drag}
            settling={activeSettling}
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
