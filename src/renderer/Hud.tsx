import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import type { AgentState } from '../shared/agents.ts'
import {
  HUD_COMPACT_SIZE,
  HUD_DRAG_THRESHOLD,
  HUD_WIDTH,
  hudLine,
  type HudLine,
} from '../shared/hud.ts'
import type { AgentAttentionMode } from '../shared/settings.ts'
import type { BrowserState, TabState } from '../shared/types.ts'
import { colorOf, statusOf, titleOf } from './agent-status.ts'
import { MINUS } from './icons.tsx'
import { useText } from './text.ts'

const MAX_CARDS = 3
const CLICK_SUPPRESS_MS = 400

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/** Keeps the view exactly as large as its content, so it never covers more of the page. */
function fitView(): void {
  const root = document.getElementById('root')
  const height = root?.offsetHeight ?? 0
  const compact = document.documentElement.classList.contains('compact-hud')
  const width = compact && height > 0 ? HUD_COMPACT_SIZE : HUD_WIDTH
  void window.browser.run({ type: 'hud-size', height, width })
}

interface DragSession {
  pointerId: number
  target: HTMLElement
  startScreenX: number
  startScreenY: number
  lastScreenX: number
  lastScreenY: number
  moved: boolean
  pendingDx: number
  pendingDy: number
  rafId: number | null
}

/**
 * Tracks HUD dragging using screen-space deltas batched via requestAnimationFrame,
 * so moving the Electron overlay underneath the cursor never oscillates coordinates.
 */
function useHudDrag(activeKey: string) {
  const [dragging, setDragging] = useState(false)
  const sessionRef = useRef<DragSession | null>(null)
  const justDraggedRef = useRef(false)
  const suppressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const detachRef = useRef<(() => void) | null>(null)

  const clearSuppress = (): void => {
    if (suppressTimerRef.current !== null) {
      clearTimeout(suppressTimerRef.current)
      suppressTimerRef.current = null
    }
    justDraggedRef.current = false
  }

  const armSuppress = (): void => {
    clearSuppress()
    justDraggedRef.current = true
    suppressTimerRef.current = setTimeout(() => {
      suppressTimerRef.current = null
      justDraggedRef.current = false
    }, CLICK_SUPPRESS_MS)
  }

  const release = (session: DragSession): void => {
    if (session.rafId !== null) {
      cancelAnimationFrame(session.rafId)
      session.rafId = null
    }
    try {
      if (session.target.hasPointerCapture(session.pointerId)) {
        session.target.releasePointerCapture(session.pointerId)
      }
    } catch {
      // Synthetic pointer events in tests may not register pointer capture.
    }
    detachRef.current?.()
    detachRef.current = null
    sessionRef.current = null
    setDragging(false)
  }

  const cancelActive = (): void => {
    const session = sessionRef.current
    if (!session) return
    const wasMoved = session.moved
    release(session)
    if (wasMoved) {
      armSuppress()
      void window.browser.run({ type: 'hud-drag-cancel', instant: prefersReducedMotion() })
    }
  }

  useEffect(() => {
    return () => {
      const session = sessionRef.current
      if (session) {
        const wasMoved = session.moved
        release(session)
        if (wasMoved) {
          void window.browser.run({ type: 'hud-drag-cancel', instant: prefersReducedMotion() })
        }
      }
      clearSuppress()
    }
  }, [activeKey])

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>): void => {
    if (event.button !== 0) return
    clearSuppress()
    if (event.target instanceof Element && event.target.closest('.hud-action')) return
    if (sessionRef.current) cancelActive()

    const session: DragSession = {
      pointerId: event.pointerId,
      target: event.currentTarget,
      startScreenX: event.screenX,
      startScreenY: event.screenY,
      lastScreenX: event.screenX,
      lastScreenY: event.screenY,
      moved: false,
      pendingDx: 0,
      pendingDy: 0,
      rafId: null,
    }
    sessionRef.current = session

    const flush = (): void => {
      session.rafId = null
      const dx = session.pendingDx
      const dy = session.pendingDy
      session.pendingDx = 0
      session.pendingDy = 0
      if (dx !== 0 || dy !== 0) {
        void window.browser.run({ type: 'hud-drag', dx, dy })
      }
    }

    const scheduleFlush = (): void => {
      if (session.rafId === null) {
        session.rafId = requestAnimationFrame(flush)
      }
    }

    const onMove = (moveEvent: PointerEvent): void => {
      if (sessionRef.current !== session || moveEvent.pointerId !== session.pointerId) return
      if ((moveEvent.buttons & 1) === 0) {
        cancelActive()
        return
      }
      if (!session.moved) {
        const totalDx = moveEvent.screenX - session.startScreenX
        const totalDy = moveEvent.screenY - session.startScreenY
        if (Math.hypot(totalDx, totalDy) <= HUD_DRAG_THRESHOLD) return
        session.moved = true
        setDragging(true)
        try {
          session.target.setPointerCapture(session.pointerId)
        } catch {
          // Synthetic pointer events in tests may not register pointer capture.
        }
      }
      const dx = Math.round(moveEvent.screenX - session.lastScreenX)
      const dy = Math.round(moveEvent.screenY - session.lastScreenY)
      if (dx === 0 && dy === 0) return
      session.lastScreenX += dx
      session.lastScreenY += dy
      session.pendingDx += dx
      session.pendingDy += dy
      scheduleFlush()
    }

    const onUp = (upEvent: PointerEvent): void => {
      if (sessionRef.current !== session || upEvent.pointerId !== session.pointerId) return
      const wasMoved = session.moved
      const extraDx = wasMoved ? Math.round(upEvent.screenX - session.lastScreenX) : 0
      const extraDy = wasMoved ? Math.round(upEvent.screenY - session.lastScreenY) : 0
      const finalDx = session.pendingDx + extraDx
      const finalDy = session.pendingDy + extraDy
      release(session)
      if (wasMoved) {
        armSuppress()
        if (finalDx !== 0 || finalDy !== 0) {
          void window.browser.run({ type: 'hud-drag', dx: finalDx, dy: finalDy })
        }
        void window.browser.run({ type: 'hud-drop', instant: prefersReducedMotion() })
      }
    }

    const onCancel = (cancelEvent: PointerEvent): void => {
      if (sessionRef.current !== session || cancelEvent.pointerId !== session.pointerId) return
      cancelActive()
    }

    const onBlur = (): void => {
      if (sessionRef.current !== session) return
      cancelActive()
    }

    const onKeyDown = (keyEvent: KeyboardEvent): void => {
      if (keyEvent.key !== 'Escape' || sessionRef.current !== session) return
      if (session.moved) keyEvent.preventDefault()
      cancelActive()
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('blur', onBlur)
    window.addEventListener('keydown', onKeyDown)
    detachRef.current = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('keydown', onKeyDown)
    }
  }

  const onLostPointerCapture = (event: ReactPointerEvent<HTMLElement>): void => {
    const session = sessionRef.current
    if (!session || session.pointerId !== event.pointerId || !session.moved) return
    cancelActive()
  }

  const onClickCapture = (event: ReactMouseEvent<HTMLElement>): void => {
    if (!justDraggedRef.current) return
    clearSuppress()
    event.preventDefault()
    event.stopPropagation()
  }

  return {
    dragging,
    dragProps: {
      onPointerDown,
      onLostPointerCapture,
      onClickCapture,
    },
  }
}

/** The line under the name, drawn again when its time ends. */
function useHudLine(agent: AgentState, status: string): HudLine | null {
  const [, setEnded] = useState(0)
  const line = hudLine(agent, status, Date.now())
  const until = line !== null && 'until' in line ? line.until : null
  useEffect(() => {
    if (until === null) return
    const timer = setTimeout(() => {
      setEnded(until)
    }, until - Date.now())
    return () => {
      clearTimeout(timer)
    }
  }, [until])
  return line
}

/** When the line changes, slides to its height instead of jumping. */
function useSmoothHeight(line: HudLine | null) {
  const key = line === null ? '' : `${line.kind} ${'id' in line ? line.id : ''}`
  const ref = useRef<HTMLDivElement>(null)
  const last = useRef<number | null>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    for (const animation of element.getAnimations()) animation.cancel()
    const height = element.offsetHeight
    const from = last.current
    last.current = height
    if (from !== null && from !== height && !prefersReducedMotion()) {
      element.animate([{ height: `${from}px` }, { height: `${height}px` }], {
        duration: 200,
        easing: 'ease-out',
      })
    }
    fitView()
  }, [key])
  return ref
}

interface CardProps {
  agent: AgentState
  tab: TabState | undefined
  watching: boolean
  showCollapse: boolean
  agentAttention: AgentAttentionMode
}

const isWaitingAgent = (agent: AgentState): boolean =>
  agent.connected && (agent.needs !== null || agent.waitingPrompt === true)

function Card({ agent, tab, watching, showCollapse, agentAttention }: CardProps) {
  const texts = useText()
  const { common, hud: words } = texts
  const { run } = window.browser
  const line = useHudLine(agent, statusOf(agent, tab ? 1 : 0, texts))
  const body = useSmoothHeight(line)
  const isWaiting = isWaitingAgent(agent)
  const isPaused = agent.paused && !isWaiting
  const isLive = (agent.doing !== null || isWaiting) && agent.connected && !isPaused
  const alertPulse = isWaiting && agentAttention !== 'quiet'
  const cardClass = [
    'hud-card',
    isWaiting ? 'waiting' : isPaused ? 'paused' : '',
    alertPulse ? 'alert-pulse' : '',
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <section className={cardClass} style={colorOf(agent)} aria-label={titleOf(agent)}>
      <header>
        <button
          type="button"
          className="hud-who"
          title={tab ? words.watch : words.openPanel}
          onClick={() =>
            void run(
              tab
                ? { type: 'select-tab', id: tab.id }
                : isWaiting
                  ? { type: 'focus-waiting-agent', agentId: agent.id }
                  : { type: 'toggle-panel' },
            )
          }
        >
          <span className={isLive ? 'beacon live' : 'beacon'} />
          <strong className="label">{titleOf(agent)}</strong>
          <span key={statusOf(agent, 1, texts)} className="label hud-status" role="status">
            {statusOf(agent, tab ? 1 : 0, texts)}
          </span>
        </button>
        {agent.needs !== null ? (
          <button
            type="button"
            className="primary compact hud-action"
            onClick={() => void run({ type: 'resolve-agent', id: agent.id })}
          >
            {common.done}
          </button>
        ) : (
          tab && (
            <button
              type="button"
              className="secondary compact hud-action"
              onClick={() => void run({ type: 'pause-agent', id: agent.id, paused: !agent.paused })}
            >
              {agent.paused ? common.continue : common.pause}
            </button>
          )
        )}
        {showCollapse && (
          <button
            type="button"
            className="icon small hud-collapse hud-action"
            aria-label={words.collapse}
            title={words.collapse}
            onClick={() => void run({ type: 'hud-compact', compact: true })}
          >
            {MINUS}
          </button>
        )}
      </header>
      {tab && !watching && <p className="label hud-page">{tab.title}</p>}
      <div className="hud-line" ref={body}>
        {line?.kind === 'needs' ? (
          <p className="hud-message">{line.text}</p>
        ) : line?.kind === 'paused' ? (
          <p className="hud-message">{words.yours(titleOf(agent))}</p>
        ) : line?.kind === 'message' ? (
          <p key={line.id} className="hud-message">
            {line.text}
          </p>
        ) : (
          line && <p className="label hud-page">{line.text}</p>
        )}
      </div>
    </section>
  )
}

interface CompactPillProps {
  lead: AgentState
  tab: TabState | undefined
  count: number
  agentAttention: AgentAttentionMode
  dragging: boolean
  dragProps: ReturnType<typeof useHudDrag>['dragProps']
}

function CompactPill({ lead, tab, count, agentAttention, dragging, dragProps }: CompactPillProps) {
  const texts = useText()
  const { hud: words } = texts
  const status = statusOf(lead, tab ? 1 : 0, texts)
  const hint = words.pillHint(titleOf(lead), status, count)
  const isWaiting = isWaitingAgent(lead)
  const isPaused = lead.paused && !isWaiting
  const isLive = lead.connected && (lead.doing !== null || isWaiting) && !isPaused
  const alertPulse = isWaiting && agentAttention !== 'quiet'
  const classes = [
    'hud-pill',
    isPaused ? 'paused' : '',
    isWaiting ? 'needs waiting' : '',
    alertPulse ? 'alert-pulse' : '',
    dragging ? 'hud-dragging' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <button
      type="button"
      className={classes}
      data-hud-mode="compact"
      style={colorOf(lead)}
      aria-label={hint}
      title={hint}
      onClick={() => void window.browser.run({ type: 'hud-compact', compact: false })}
      {...dragProps}
    >
      <span className={isLive ? 'beacon live' : 'beacon'} aria-hidden="true" />
      {count > 1 && (
        <span className="hud-count" aria-hidden="true">
          {count}
        </span>
      )}
    </button>
  )
}

export function Hud({ state }: { state: BrowserState }) {
  const latest = (agent: AgentState): number => agent.entries.at(-1)?.at ?? 0
  const tabOf = (agent: AgentState): TabState | undefined =>
    state.tabs.filter((tab) => tab.agentId === agent.id).at(-1)
  const allBusy = state.agents
    .filter((agent) => isWaitingAgent(agent) || agent.doing !== null || agent.paused)
    .sort((a, b) => Number(isWaitingAgent(a)) - Number(isWaitingAgent(b)) || latest(a) - latest(b))
  const totalBusyCount = allBusy.length
  const busy = allBusy.slice(-MAX_CARDS)
  const isCompact = totalBusyCount > 0 && state.settings.hudCompact
  const modeKey = totalBusyCount === 0 ? 'hidden' : isCompact ? 'compact' : 'expanded'
  const { dragging, dragProps } = useHudDrag(modeKey)

  useLayoutEffect(() => {
    document.documentElement.classList.toggle('compact-hud', isCompact)
    fitView()
  })

  useEffect(() => {
    const root = document.getElementById('root')
    if (!root || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      fitView()
    })
    observer.observe(root)
    return () => {
      observer.disconnect()
    }
  }, [])

  const lead = busy.at(-1)
  if (!lead) return null

  if (isCompact) {
    return (
      <CompactPill
        lead={lead}
        tab={tabOf(lead)}
        count={totalBusyCount}
        agentAttention={state.agentAttention}
        dragging={dragging}
        dragProps={dragProps}
      />
    )
  }

  const active = state.tabs.find((tab) => tab.id === state.activeId)
  return (
    <div
      className={dragging ? 'hud-stack hud-dragging' : 'hud-stack'}
      data-hud-mode="expanded"
      {...dragProps}
    >
      {busy.map((agent, index) => (
        <Card
          key={agent.id}
          agent={agent}
          tab={tabOf(agent)}
          watching={active?.agentId === agent.id}
          showCollapse={index === 0}
          agentAttention={state.agentAttention}
        />
      ))}
    </div>
  )
}
