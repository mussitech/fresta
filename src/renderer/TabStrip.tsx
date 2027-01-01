import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import type { AgentState } from '../shared/agents.ts'
import type { AgentAttentionMode } from '../shared/settings.ts'
import { canReorderTogether, groupTabs, tabZoneOf } from '../shared/tab-order.ts'
import {
  TAB_ROW_HEIGHT,
  type BrowserState,
  type SettingsTab,
  type TabState,
} from '../shared/types.ts'
import { quotedName } from '../shared/unseen.ts'
import { colorOf, statusOf, titleOf } from './agent-status.ts'
import { CLOSE, MASK, PLUS, SLIDERS, VOLUME, VOLUME_OFF } from './icons.tsx'
import {
  computeHorizontalDragFrame,
  createHorizontalDragSnapshot,
  dropCommandOf,
  settledOffsetsOf,
  shouldTearOffTab,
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
  tornOff: boolean
  offset: number | null
  targetIndex: number | null
}

type LocalTearOffOverride =
  | { readonly kind: 'idle' }
  | { readonly kind: 'torn-off'; readonly tabId: number; readonly token: number }
  | { readonly kind: 'redocked'; readonly token: number }

interface DragSession {
  tabId: number
  pointerId: number
  startX: number
  grabOffsetX: number
  grabOffsetY: number
  stripTop: number
  stripBottom: number
  startScrollLeft: number
  snapshotKey: string
  active: boolean
  tornOff: boolean
  lastSentScreenX: number
  lastSentScreenY: number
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
  tornOffId: number | null,
): TabDragPresentation {
  if (tornOffId === tabId) {
    return { dragging: false, sliding: false, tornOff: true, offset: null, targetIndex: null }
  }
  if (drag !== null) {
    if (drag.draggedId === tabId) {
      return {
        dragging: true,
        sliding: false,
        tornOff: false,
        offset: drag.dx,
        targetIndex: drag.toIndex,
      }
    }
    if (drag.zoneIds.has(tabId)) {
      return {
        dragging: false,
        sliding: true,
        tornOff: false,
        offset: drag.neighborOffsets.get(tabId) ?? 0,
        targetIndex: null,
      }
    }
    return { dragging: false, sliding: false, tornOff: false, offset: null, targetIndex: null }
  }
  if (settling !== null) {
    const settled = settling.offsets.get(tabId)
    if (settled !== undefined) {
      return { dragging: false, sliding: false, tornOff: false, offset: settled, targetIndex: null }
    }
  }
  return { dragging: false, sliding: false, tornOff: false, offset: null, targetIndex: null }
}

/** `column` is where it stands in a group; without one it takes its place among its siblings. */
function TabDropIndicator({ index, column }: { index: number; column?: number | 'end' }) {
  return (
    <div
      className={column === 'end' ? 'tab-drop-indicator at-end' : 'tab-drop-indicator'}
      style={typeof column === 'number' ? { gridColumnStart: column } : undefined}
      data-drop-index={index}
      aria-hidden="true"
    />
  )
}

/** The next tab takes the focus; at the end, the one before. */
function focusBeside(inTab: HTMLElement): void {
  const own = inTab.closest('[data-tab-id]')
  const tabs = [...(inTab.closest('nav')?.querySelectorAll('[data-tab-id]') ?? [])]
  const at = tabs.findIndex((tab) => tab === own)
  const beside = tabs[at + 1] ?? tabs[at - 1]
  beside?.querySelector<HTMLElement>('.tab-title')?.focus()
}

function Tab({
  tab,
  active,
  busy,
  waiting = false,
  asked = false,
  arrived = false,
  alertPulse = false,
  entering,
  presentation,
  onTabPointerDown,
  onTabContextMenu,
}: {
  tab: TabState
  active: boolean
  busy: boolean
  waiting?: boolean
  /** An agent's open request came from this tab. */
  asked?: boolean
  /** The person was just brought to it. */
  arrived?: boolean
  alertPulse?: boolean
  entering: boolean
  presentation: TabDragPresentation
  onTabPointerDown: (event: ReactPointerEvent<HTMLDivElement>, tab: TabState) => void
  onTabContextMenu: (event: ReactMouseEvent<HTMLDivElement>, tab: TabState) => void
}) {
  const { common, status, toolbar: words } = useText()
  const { run } = window.browser
  const showAudio = tab.audible || tab.muted
  const named =
    tab.account === null
      ? tab.title
      : words.tabAs(tab.title, quotedName(tab.account, common.account))
  const tooltip = asked ? `${named} · ${status.needsYou}` : named
  const audioLabel = tab.muted ? words.unmuteTab(tab.title) : words.muteTab(tab.title)
  const { dragging, sliding, tornOff, offset, targetIndex } = presentation
  const className = [
    'tab',
    active ? 'active' : '',
    waiting ? 'waiting' : '',
    asked ? 'asked' : '',
    arrived ? 'arrived' : '',
    alertPulse ? 'alert-pulse' : '',
    tab.isPrivate ? 'private' : '',
    tab.pinned ? 'pinned' : '',
    tab.pinned && showAudio ? 'has-audio' : '',
    entering && !dragging && !tornOff ? 'tab-entering' : '',
    dragging ? 'dragging' : '',
    sliding ? 'tab-sliding' : '',
    tornOff ? 'tab-torn-off' : '',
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
      data-torn-off={tornOff ? 'true' : undefined}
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
        aria-label={tab.pinned || asked ? tooltip : undefined}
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
            // Closed from the keyboard, the focus goes to the tab beside it, not to nowhere.
            if (event.detail === 0) focusBeside(event.currentTarget)
            void run({ type: 'close-tab', id: tab.id })
          }}
        >
          {CLOSE}
        </button>
      )}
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

/** How long the tab the person was brought to stays marked. */
const ARRIVED_FOR = 1600

interface Props {
  arrival: BrowserState['arrival']
  tabs: TabState[]
  agents: AgentState[]
  agentAttention: AgentAttentionMode
  activeId: number | null
  settings: SettingsTab | null
  hasOtherProfileWindow: boolean
  tabDropIndex: number | null
  tornOffTabId: number | null
}

/** All the tabs of one agent, side by side. Folded, only the one on screen stays visible. */
function TabGroup({
  agent,
  tabs,
  activeId,
  agentAttention,
  enteringTabIds,
  drag,
  settling,
  tornOffId,
  groupStartIndex,
  tabDropIndex,
  onTabPointerDown,
  onTabContextMenu,
  reveal,
  arrivedId,
}: Pick<Props, 'tabs' | 'activeId' | 'agentAttention' | 'tabDropIndex'> & {
  /** Brings the tab on screen into sight. */
  reveal: () => void
  arrivedId: number | null
  agent: AgentState
  enteringTabIds: ReadonlySet<number>
  drag: DragVisual | null
  settling: SettlingVisual | null
  tornOffId: number | null
  groupStartIndex: number
  onTabPointerDown: (event: ReactPointerEvent<HTMLDivElement>, tab: TabState) => void
  onTabContextMenu: (event: ReactMouseEvent<HTMLDivElement>, tab: TabState) => void
}) {
  const texts = useText()
  const [folded, setFolded] = useState(false)
  const shown = folded ? tabs.filter((tab) => tab.id === activeId) : tabs
  const working = agent.connected && agent.doing !== null
  const isWaiting = agent.connected && (agent.needs !== null || agent.question !== undefined)
  const activeInGroup = tabs.some((tab) => tab.id === activeId)
  const backgroundWaiting = isWaiting && !activeInGroup
  const alertPulse = backgroundWaiting && agentAttention !== 'quiet'
  const askedId = isWaiting ? agent.asked?.id : undefined
  const isAskedFolded =
    tabs.some((tab) => tab.id === askedId) && !shown.some((tab) => tab.id === askedId)
  const groupClass = [
    'tab-group',
    backgroundWaiting ? 'waiting' : '',
    alertPulse ? 'alert-pulse' : '',
    isAskedFolded ? 'holds-asked' : '',
  ]
    .filter(Boolean)
    .join(' ')
  const foldedHasInteriorDrop =
    folded &&
    tabDropIndex !== null &&
    tabDropIndex > groupStartIndex &&
    tabDropIndex < groupStartIndex + tabs.length
  // How many of its tabs take room, for the style sheet.
  const style: CSSProperties & { '--tabs': number } = {
    ...colorOf(agent),
    '--tabs': shown.length,
  }
  return (
    <div
      className={groupClass}
      role="group"
      aria-label={titleOf(agent)}
      data-agent-id={agent.id}
      style={style}
    >
      <button
        type="button"
        className="group-name"
        aria-expanded={!folded}
        title={`${titleOf(agent)}: ${statusOf(agent, tabs.length, texts)}`}
        onClick={() => {
          setFolded(!folded)
          // After it unfolds, the tab on screen comes back into sight, if it is one of these.
          if (folded && activeInGroup) setTimeout(reveal)
        }}
      >
        {(backgroundWaiting || isAskedFolded) && (
          <span className="group-alert-dot" aria-hidden="true" />
        )}
        <span className="label">{titleOf(agent)}</span>
        {folded && <span className="count">{tabs.length}</span>}
      </button>
      {shown.map((tab, offset) => {
        const slotIndex = groupStartIndex + offset
        const isTabActive = tab.id === activeId
        return (
          <Fragment key={tab.id}>
            {!folded && offset > 0 && tabDropIndex === slotIndex && (
              <TabDropIndicator index={tabDropIndex} column={offset + 2} />
            )}
            <Tab
              tab={tab}
              active={isTabActive}
              busy={working}
              // With the asking tab known, its sisters are left as they are.
              waiting={backgroundWaiting && !isTabActive && askedId === undefined}
              asked={tab.id === askedId}
              arrived={tab.id === arrivedId}
              alertPulse={alertPulse && !isTabActive}
              entering={enteringTabIds.has(tab.id)}
              presentation={presentationOfTab(tab.id, drag, settling, tornOffId)}
              onTabPointerDown={onTabPointerDown}
              onTabContextMenu={onTabContextMenu}
            />
          </Fragment>
        )
      })}
      {foldedHasInteriorDrop && <TabDropIndicator index={tabDropIndex} column="end" />}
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

export function TabStrip({
  arrival,
  tabs,
  agents,
  agentAttention,
  activeId,
  settings,
  hasOtherProfileWindow,
  tabDropIndex,
  tornOffTabId,
}: Props) {
  const { toolbar } = useText()
  const navRef = useRef<HTMLElement>(null)
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const hasOtherProfileWindowRef = useRef(hasOtherProfileWindow)
  hasOtherProfileWindowRef.current = hasOtherProfileWindow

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
  const [localTearOff, setLocalTearOff] = useState<LocalTearOffOverride>({ kind: 'idle' })
  const tearOffTokenRef = useRef(0)
  const [settling, setSettling] = useState<SettlingVisual | null>(null)
  const settleTimerRef = useRef(0)
  const sessionRef = useRef<DragSession | null>(null)
  const cancelSessionRef = useRef<((updateState?: boolean) => void) | null>(null)
  const { clearSuppressClick, armSuppressClick, onPointerDownCapture, onClickCapture } =
    useClickSuppress(() => sessionRef.current !== null)
  const effectiveTornOffId =
    localTearOff.kind === 'torn-off'
      ? localTearOff.tabId
      : localTearOff.kind === 'redocked'
        ? null
        : tornOffTabId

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

  useEffect(() => {
    if (tornOffTabId === null) {
      setLocalTearOff((prev) => (prev.kind === 'redocked' ? { kind: 'idle' } : prev))
    }
  }, [tornOffTabId])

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

    const tabRect = event.currentTarget.getBoundingClientRect()
    const navRect = navRef.current?.getBoundingClientRect()
    const session: DragSession = {
      tabId: tab.id,
      pointerId: event.pointerId,
      startX: event.clientX,
      grabOffsetX: Math.max(0, event.clientX - tabRect.left),
      grabOffsetY: Math.max(0, event.clientY - tabRect.top),
      stripTop: navRect?.top ?? 0,
      stripBottom: navRect?.bottom ?? TAB_ROW_HEIGHT,
      startScrollLeft: navRef.current?.scrollLeft ?? 0,
      snapshotKey: '',
      active: false,
      tornOff: false,
      lastSentScreenX: Number.NaN,
      lastSentScreenY: Number.NaN,
      snapshot: null,
      zoneIds: new Set(),
      frame: null,
    }
    sessionRef.current = session

    const captureTarget = navRef.current

    const finish = (
      commit: boolean,
      waitForRelease = false,
      updateState = true,
      releasePoint?: { readonly screenX: number; readonly screenY: number },
    ): void => {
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
        if (current.tornOff) {
          const token = ++tearOffTokenRef.current
          if (updateState) setLocalTearOff({ kind: 'redocked', token })
          const done =
            commit && releasePoint !== undefined
              ? window.browser.run({
                  type: 'tab-drag-end',
                  screenX: releasePoint.screenX,
                  screenY: releasePoint.screenY,
                })
              : window.browser.run({ type: 'tab-drag-cancel' })
          if (updateState) {
            const clearRedocked = (): void => {
              setLocalTearOff((prev) =>
                prev.kind === 'redocked' && prev.token === token ? { kind: 'idle' } : prev,
              )
            }
            void done.then(clearRedocked, clearRedocked)
          } else {
            void done
          }
        } else if (commit && current.snapshot && current.frame) {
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
      if (updateState) {
        setDrag(null)
      }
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

      const liveStripRect = nav.getBoundingClientRect()
      current.stripTop = liveStripRect.top
      current.stripBottom = liveStripRect.bottom
      const canTearOff = liveTabs.length > 1 || hasOtherProfileWindowRef.current
      const wantsTearOff =
        canTearOff &&
        shouldTearOffTab(
          moveEvent.clientY,
          current.stripTop,
          current.stripBottom,
          current.tornOff,
          {
            clientX: moveEvent.clientX,
            viewportWidth: window.innerWidth,
          },
        )

      if (!current.active) {
        const crossedHorizontal = Math.abs(moveEvent.clientX - current.startX) > DRAG_THRESHOLD
        if (!crossedHorizontal && !wantsTearOff) return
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
      } else if (
        !current.tornOff &&
        dragZoneLayoutKey(liveTabs, liveDragged) !== current.snapshotKey
      ) {
        finish(false)
        return
      }

      if (wantsTearOff) {
        const roundedX = Math.round(moveEvent.screenX)
        const roundedY = Math.round(moveEvent.screenY)
        if (!current.tornOff) {
          current.tornOff = true
          current.frame = null
          current.lastSentScreenX = roundedX
          current.lastSentScreenY = roundedY
          const token = ++tearOffTokenRef.current
          setDrag(null)
          setLocalTearOff({ kind: 'torn-off', tabId: current.tabId, token })
          const clearOptimistic = (): void => {
            setLocalTearOff((prev) =>
              prev.kind === 'torn-off' && prev.token === token ? { kind: 'idle' } : prev,
            )
          }
          void window.browser
            .run({
              type: 'tab-drag-start',
              id: current.tabId,
              screenX: moveEvent.screenX,
              screenY: moveEvent.screenY,
              grabOffsetX: current.grabOffsetX,
              grabOffsetY: current.grabOffsetY,
            })
            .then(clearOptimistic, clearOptimistic)
        } else if (roundedX !== current.lastSentScreenX || roundedY !== current.lastSentScreenY) {
          current.lastSentScreenX = roundedX
          current.lastSentScreenY = roundedY
          void window.browser.run({
            type: 'tab-drag-move',
            screenX: moveEvent.screenX,
            screenY: moveEvent.screenY,
          })
        }
        return
      }

      if (current.tornOff) {
        current.tornOff = false
        current.lastSentScreenX = Number.NaN
        current.lastSentScreenY = Number.NaN
        const token = ++tearOffTokenRef.current
        setLocalTearOff({ kind: 'redocked', token })
        const clearRedocked = (): void => {
          setLocalTearOff((prev) =>
            prev.kind === 'redocked' && prev.token === token ? { kind: 'idle' } : prev,
          )
        }
        void window.browser.run({ type: 'tab-drag-cancel' }).then(clearRedocked, clearRedocked)
        if (dragZoneLayoutKey(liveTabs, liveDragged) !== current.snapshotKey) {
          const refreshed = captureTabZoneSnapshot(nav, liveTabs, current.tabId, null)
          if (!refreshed) {
            finish(false)
            return
          }
          const refreshedDragged = refreshed.items[refreshed.fromIndex]
          current.snapshot = refreshed
          current.snapshotKey = dragZoneLayoutKey(liveTabs, liveDragged)
          current.zoneIds = new Set(refreshed.items.map((item) => item.id))
          current.startScrollLeft = nav.scrollLeft
          if (refreshedDragged) current.startX = refreshedDragged.left + current.grabOffsetX
        }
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
      finish(true, false, true, { screenX: upEvent.screenX, screenY: upEvent.screenY })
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
      if (sessionRef.current?.active) keyEvent.preventDefault()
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

  // The tab on screen stays wholly in sight. Reordering other tabs does not move the strip.
  const onScreen = settings?.active ? 'settings' : activeId
  const activeAt = tabs.findIndex((tab) => tab.id === activeId)
  const shownRef = useRef(onScreen)
  const reveal = (): void => {
    if (sessionRef.current?.active) return
    navRef.current
      ?.querySelector('.tab.active')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  const [arrivedId, setArrivedId] = useState<number | null>(null)
  useEffect(() => {
    if (!arrival) return
    setArrivedId(arrival.tabId)
    // It may have been the tab on screen already, out of sight.
    reveal()
    const timer = setTimeout(() => {
      setArrivedId(null)
    }, ARRIVED_FOR)
    return () => {
      clearTimeout(timer)
    }
  }, [arrival?.nth])
  // While the pointer or the keyboard is in the strip, it does not move by itself.
  const inUse = (): boolean => navRef.current?.matches(':hover, :focus-within') === true
  useLayoutEffect(() => {
    const changed = shownRef.current !== onScreen
    shownRef.current = onScreen
    // A tab that opens or closes by itself does not pull the strip away from the person.
    if (changed || !inUse()) reveal()
  }, [onScreen, activeAt, tabs.length])
  // A tab dragged here from another window is placed by the main process, which asks this strip
  // where its tabs are: only the screen knows its sizes and how far it has scrolled.
  const saidRef = useRef('')
  const sayCenters = (): void => {
    const nav = navRef.current
    // A drag within the strip moves its tabs about for a while.
    if (!nav || sessionRef.current?.active) return
    const centers: [number, number][] = []
    for (const tab of tabsRef.current) {
      const element =
        nav.querySelector(`[data-tab-id="${tab.id}"]`) ??
        // Folded away: it counts as being where its group is.
        nav.querySelector(`[data-agent-id="${CSS.escape(tab.agentId ?? '')}"]`)
      if (!element) continue
      const { left, width } = element.getBoundingClientRect()
      centers.push([tab.id, Math.round(left + width / 2)])
    }
    const said = JSON.stringify(centers)
    if (said === saidRef.current) return
    saidRef.current = said
    void window.browser.run({ type: 'tab-strip-layout', centers })
  }
  const dragging = drag !== null
  useLayoutEffect(sayCenters, [tabs, dragging])
  // Watches the strip and what is in it: a group that folds changes only itself.
  const widthRef = useRef(0)
  const viewportRef = useRef(window.innerWidth)
  useLayoutEffect(() => {
    const nav = navRef.current
    if (!nav) return
    const onResize = (): void => {
      nav.toggleAttribute('data-more', nav.scrollWidth > nav.clientWidth)
      sayCenters()
      if (widthRef.current === nav.clientWidth) return
      widthRef.current = nav.clientWidth
      // A window made narrower takes the tab out of sight, also with the pointer on the strip.
      const resized = viewportRef.current !== window.innerWidth
      viewportRef.current = window.innerWidth
      if (resized || !inUse()) reveal()
    }
    const sizes = new ResizeObserver(onResize)
    for (const element of [nav, ...nav.children]) sizes.observe(element)
    const children = new MutationObserver((changes) => {
      for (const { addedNodes, removedNodes } of changes) {
        for (const node of removedNodes) if (node instanceof Element) sizes.unobserve(node)
        for (const node of addedNodes) if (node instanceof Element) sizes.observe(node)
      }
      onResize()
    })
    children.observe(nav, { childList: true })
    return () => {
      sizes.disconnect()
      children.disconnect()
    }
  }, [])

  // By the tab, not by its group: the request stays open on a tab the agent let go of.
  const askedIds = new Set(
    agents.map((agent) =>
      agent.connected && (agent.needs !== null || agent.question !== undefined)
        ? agent.asked?.id
        : undefined,
    ),
  )

  const groupedTabs: { group: [TabState, ...TabState[]]; startIndex: number }[] = []
  let nextSlot = 0
  for (const group of groupTabs(tabs)) {
    groupedTabs.push({ group, startIndex: nextSlot })
    nextSlot += group.length
  }

  return (
    <div
      className="tab-strip"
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
      <nav
        ref={navRef}
        className="tabs"
        aria-label={toolbar.tabs}
        data-tab-drop-index={tabDropIndex ?? undefined}
        onScroll={sayCenters}
        // A mouse wheel only turns up and down: here that goes sideways.
        onWheel={({ currentTarget, deltaX, deltaY }) => {
          if (Math.abs(deltaY) > Math.abs(deltaX)) currentTarget.scrollBy({ left: deltaY })
        }}
      >
        {groupedTabs.map(({ group, startIndex }) => {
          const [tab] = group
          const agent = agents.find((candidate) => candidate.id === tab.agentId)
          if (!agent) {
            return (
              <Fragment key={tab.id}>
                {tabDropIndex === startIndex && <TabDropIndicator index={tabDropIndex} />}
                <Tab
                  tab={tab}
                  active={tab.id === activeId}
                  busy={false}
                  asked={askedIds.has(tab.id)}
                  arrived={tab.id === arrivedId}
                  entering={enteringTabIds.has(tab.id)}
                  presentation={presentationOfTab(tab.id, drag, activeSettling, effectiveTornOffId)}
                  onTabPointerDown={onTabPointerDown}
                  onTabContextMenu={onTabContextMenu}
                />
              </Fragment>
            )
          }
          return (
            <Fragment key={agent.id}>
              {tabDropIndex === startIndex && <TabDropIndicator index={tabDropIndex} />}
              <TabGroup
                agent={agent}
                tabs={group}
                activeId={activeId}
                agentAttention={agentAttention}
                enteringTabIds={enteringTabIds}
                drag={drag}
                settling={activeSettling}
                tornOffId={effectiveTornOffId}
                groupStartIndex={startIndex}
                tabDropIndex={tabDropIndex}
                onTabPointerDown={onTabPointerDown}
                onTabContextMenu={onTabContextMenu}
                reveal={reveal}
                arrivedId={arrivedId}
              />
            </Fragment>
          )
        })}
        {tabDropIndex === tabs.length && <TabDropIndicator index={tabDropIndex} />}
        {settings && <Settings active={settings.active} />}
      </nav>
      <NewTabButton />
    </div>
  )
}
