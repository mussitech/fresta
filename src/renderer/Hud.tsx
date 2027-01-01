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
import { hostOf, siteLabel } from '../shared/permissions.ts'
import type { AgentAttentionMode } from '../shared/settings.ts'
import type { BrowserState, TabState } from '../shared/types.ts'
import { colorOf, statusOf, titleOf } from './agent-status.ts'
import { MINUS } from './icons.tsx'
import { Initials } from './Monogram.tsx'
import { SiteIcon } from './SiteIcon.tsx'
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
function useHudLine(agent: AgentState): HudLine | null {
  const [fired, setFired] = useState(0)
  const line = hudLine(agent, Date.now())
  const until = line !== null && 'until' in line ? line.until : null
  // Armed again each time it fires, while the clock says that there is time left.
  useEffect(() => {
    if (until === null) return
    const timer = setTimeout(() => {
      setFired((count) => count + 1)
    }, until - Date.now())
    return () => {
      clearTimeout(timer)
    }
  }, [until, fired])
  useLayoutEffect(fitView, [line?.kind, line !== null && 'id' in line ? line.id : null])
  return line
}

interface CardProps {
  agent: AgentState
  tab: TabState | undefined
  watching: boolean
  /** The tab in sight in this window; null while Settings is. */
  onScreenId: number | null
  showCollapse: boolean
  agentAttention: AgentAttentionMode
}

const isWaitingAgent = (agent: AgentState): boolean =>
  agent.connected && (agent.needs !== null || agent.question !== undefined)

function Card({ agent, tab, watching, onScreenId, showCollapse, agentAttention }: CardProps) {
  const texts = useText()
  const { common, hud: words, status } = texts
  const { run } = window.browser
  const line = useHudLine(agent)
  const isWaiting = isWaitingAgent(agent)
  const isPaused = agent.paused && !isWaiting
  const isLive = (agent.doing !== null || isWaiting) && agent.connected && !isPaused
  const alertPulse = isWaiting && agentAttention !== 'quiet'
  const elsewhere = isWaiting && agent.asked?.id !== onScreenId ? agent.asked : undefined
  // Said apart from the title, which is what the page wrote. A page with no host has none to say.
  const site = elsewhere && hostOf(elsewhere.url) !== '' ? siteLabel(elsewhere.url) : null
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
          title={`${titleOf(agent)} · ${isWaiting ? words.answer : tab ? words.watch : words.openPanel}`}
          onClick={() =>
            void run(
              isWaiting
                ? { type: 'focus-waiting-agent', agentId: agent.id, fromCard: true }
                : tab
                  ? { type: 'select-tab', id: tab.id }
                  : { type: 'toggle-panel' },
            )
          }
        >
          <span className={isLive ? 'beacon live' : 'beacon'} />
          <strong className="label">{titleOf(agent)}</strong>
          <span key={statusOf(agent, 1, texts)} className="hud-status" role="status">
            <span className="label">{statusOf(agent, tab ? 1 : 0, texts)}</span>
            {/* Unseen, they keep the place of the status as wide as the widest of these. */}
            {[
              status.needsYou,
              status.paused,
              status.finished,
              status.waiting,
              status.connected,
              status.thinking,
            ].map((word) => (
              <span
                key={word}
                className="label hud-status-room"
                data-word={word}
                aria-hidden="true"
              />
            ))}
          </span>
        </button>
        {agent.needs !== null ? (
          <button
            type="button"
            className={`${elsewhere ? 'secondary' : 'primary'} compact hud-action`}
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
      {/* What waits may be in another tab than the last one, which is then not named. */}
      {tab && !watching && !isWaiting && <p className="label hud-page">{tab.title}</p>}
      {line?.kind === 'needs' ? (
        <p className="hud-message">{line.text}</p>
      ) : line?.kind === 'paused' ? (
        <p className="hud-message">{words.yours(titleOf(agent))}</p>
      ) : line?.kind === 'message' ? (
        <p key={line.id} className="hud-message">
          {line.text}
        </p>
      ) : (
        line && (
          <p key={line.id} className="label hud-page hud-step">
            {line.text}
          </p>
        )
      )}
      {elsewhere && (
        <div className="hud-asked">
          {elsewhere.account === null ? (
            <SiteIcon tab={elsewhere} busy={false} />
          ) : (
            <Initials account={elsewhere.account} live={false} />
          )}
          <div className="hud-asked-page">
            <span className="hud-asked-title" title={elsewhere.title}>
              {elsewhere.title}
            </span>
            {site !== null && <span className="hud-asked-site">{site}</span>}
          </div>
          <button
            type="button"
            className="primary compact hud-action"
            aria-label={[`${words.goToTab}: ${elsewhere.title}`, site].filter(Boolean).join(' · ')}
            onClick={() =>
              void run({ type: 'focus-waiting-agent', agentId: agent.id, fromCard: true })
            }
          >
            {words.goToTab}
          </button>
        </div>
      )}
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
          onScreenId={state.settingsTab?.active ? null : state.activeId}
          showCollapse={index === 0}
          agentAttention={state.agentAttention}
        />
      ))}
    </div>
  )
}
