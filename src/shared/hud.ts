import type { AgentEntry, AgentState } from './agents.ts'
import { HUD_CORNERS, type HudCorner } from './settings.ts'

export const HUD_WIDTH = 360
export const HUD_COMPACT_SIZE = 48
export const HUD_MARGIN = 8
export const HUD_DRAG_THRESHOLD = 4

/** Visible page region inside the window (below toolbar, beside any open side panel). */
export interface HudArea {
  left: number
  top: number
  right: number
  bottom: number
}

/** Integer bounds of the HUD overlay inside the window. */
export interface HudBounds {
  x: number
  y: number
  width: number
  height: number
}

function clampAxis(
  value: number,
  start: number,
  end: number,
  size: number,
  margin: number,
): number {
  const safeStart = Number.isFinite(start) ? start : 0
  const safeEnd = Number.isFinite(end) ? Math.max(safeStart, end) : safeStart
  const safeSize = Number.isFinite(size) ? Math.max(0, size) : 0
  const safeMargin = Number.isFinite(margin) ? Math.max(0, margin) : 0
  const available = safeEnd - safeStart
  const hasRoom = available >= safeSize + safeMargin * 2
  const min = hasRoom ? safeStart + safeMargin : safeStart
  const max = Math.max(min, hasRoom ? safeEnd - safeSize - safeMargin : safeEnd - safeSize)
  if (Number.isNaN(value)) return Math.round(min)
  return Math.round(Math.min(Math.max(value, min), max))
}

/** Clamps a HUD position safely inside the visible page area, handling tiny viewports. */
export function clampHudPosition(
  x: number,
  y: number,
  width: number,
  height: number,
  contentArea: HudArea,
  margin: number = HUD_MARGIN,
): { x: number; y: number } {
  return {
    x: clampAxis(x, contentArea.left, contentArea.right, width, margin),
    y: clampAxis(y, contentArea.top, contentArea.bottom, height, margin),
  }
}

/** Computes the docked HUD rectangle for any of the four corners inside the visible page area. */
export function hudBounds(
  corner: HudCorner,
  width: number,
  height: number,
  contentArea: HudArea,
  margin: number = HUD_MARGIN,
): HudBounds {
  const safeWidth = Math.max(1, Math.ceil(Number.isFinite(width) ? width : HUD_WIDTH))
  const safeHeight = Math.max(1, Math.ceil(Number.isFinite(height) ? height : 1))
  const safeMargin = Number.isFinite(margin) ? Math.max(0, margin) : 0
  const rawX =
    corner === 'bottom-left' || corner === 'top-left'
      ? contentArea.left + safeMargin
      : contentArea.right - safeWidth - safeMargin
  const rawY =
    corner === 'top-left' || corner === 'top-right'
      ? contentArea.top + safeMargin
      : contentArea.bottom - safeHeight - safeMargin
  const { x, y } = clampHudPosition(rawX, rawY, safeWidth, safeHeight, contentArea, safeMargin)
  return { x, y, width: safeWidth, height: safeHeight }
}

/** Picks the corner whose docked center is closest to the current HUD bounds center. */
export function nearestHudCorner(
  bounds: HudBounds,
  contentArea: HudArea,
  margin: number = HUD_MARGIN,
): HudCorner {
  const cx = (Number.isFinite(bounds.x) ? bounds.x : 0) + bounds.width / 2
  const cy = (Number.isFinite(bounds.y) ? bounds.y : 0) + bounds.height / 2
  let best: HudCorner = HUD_CORNERS[0]
  let bestDistSq = Number.POSITIVE_INFINITY
  for (const corner of HUD_CORNERS) {
    const target = hudBounds(corner, bounds.width, bounds.height, contentArea, margin)
    const tx = target.x + target.width / 2
    const ty = target.y + target.height / 2
    const distSq = (cx - tx) ** 2 + (cy - ty) ** 2
    if (distSq < bestDistSq) {
      bestDistSq = distSq
      best = corner
    }
  }
  return best
}

/** Computes docked HUD bounds while staying clear of a top-right overlay (such as Find in page). */
export function hudBoundsForCorner(
  corner: HudCorner,
  width: number,
  height: number,
  contentArea: HudArea,
  topRightOverlay?: { width: number; height: number } | null,
  margin: number = HUD_MARGIN,
): HudBounds {
  const base = hudBounds(corner, width, height, contentArea, margin)
  if (!topRightOverlay) return base
  const obstacleHeight = Math.ceil(
    Number.isFinite(topRightOverlay.height) ? Math.max(0, topRightOverlay.height) : 0,
  )
  const obstacleWidth = Math.ceil(
    Number.isFinite(topRightOverlay.width) ? Math.max(0, topRightOverlay.width) : 0,
  )
  if (obstacleHeight <= 0 || obstacleWidth <= 0) return base
  const obstacleLeft = Math.max(contentArea.left, contentArea.right - obstacleWidth)
  const obstacleBottom = contentArea.top + obstacleHeight
  const overlapsX = base.x + base.width > obstacleLeft && base.x < contentArea.right
  const overlapsY = base.y < obstacleBottom && base.y + base.height > contentArea.top
  if (!overlapsX || !overlapsY) return base
  return hudBounds(
    corner,
    width,
    height,
    { ...contentArea, top: Math.min(contentArea.bottom, obstacleBottom) },
    margin,
  )
}

/** Places a bottom-left overlay (update/clock cards), stacking cleanly above the HUD on collision. */
export function updateOverlayBounds(
  window: { width: number; height: number },
  width: number,
  height: number,
  topLimit: number,
  hudRect: HudBounds | null,
): HudBounds {
  const safeWidth = Math.max(1, Math.ceil(Number.isFinite(width) ? width : 1))
  const safeHeight = Math.max(0, Math.ceil(Number.isFinite(height) ? height : 0))
  const safeTop = Number.isFinite(topLimit) ? Math.max(0, topLimit) : 0
  const baseY = Math.round(window.height - safeHeight)
  if (!hudRect || hudRect.height <= 0 || hudRect.width <= 0 || safeHeight <= 0) {
    return { x: 0, y: baseY, width: safeWidth, height: safeHeight }
  }
  const overlapsX = hudRect.x < safeWidth && hudRect.x + hudRect.width > 0
  const overlapsY = hudRect.y < baseY + safeHeight && hudRect.y + hudRect.height > baseY
  if (!overlapsX || !overlapsY) {
    return { x: 0, y: baseY, width: safeWidth, height: safeHeight }
  }
  return {
    x: 0,
    y: Math.max(safeTop, Math.round(hudRect.y - safeHeight)),
    width: safeWidth,
    height: safeHeight,
  }
}

/** How long a step still counts as what the agent is doing now: as long as a silence. */
const ACTION_CURRENT = 20_000
/** The main process writes the times and the screen reads them: their clocks may differ a little. */
const CLOCK_SKEW = 1000

const readingTime = (text: string): number => 5000 + text.length * 60

// A time well after `now` means that the clock was moved back: that ends the line too.
const isCurrent = (since: number, lasts: number, now: number): boolean =>
  now >= since - CLOCK_SKEW && now < since + lasts

const lastOf = (entries: readonly AgentEntry[], kind: AgentEntry['kind']): AgentEntry | undefined =>
  entries.findLast((entry) => entry.kind === kind && !entry.past)

/** The message still being read, and until when: its reading time from when it could be seen. */
function readingNow(entries: readonly AgentEntry[], now: number) {
  const message = lastOf(entries, 'message')
  if (!message) return null
  const { id, text, at, from = at } = message
  const lasts = readingTime(text)
  return isCurrent(from, lasts, now) ? { id, text, until: from + lasts } : null
}

/** How long the card still has to stay for the person to read what it says. */
export function readingLeft(entries: readonly AgentEntry[], now: number): number {
  const message = readingNow(entries, now)
  return message ? message.until - now : 0
}

/** What a card says under the name, and until when if it ends by itself. */
export type HudLine =
  | { kind: 'needs'; text: string }
  | { kind: 'paused' }
  | { kind: 'message' | 'action'; id: number; text: string; until: number }

/**
 * One rule: a message lives its reading time and a step as long as a silence, counted from when the
 * person could see it, and what waits for the person takes the place of everything before it.
 * Decided from the state alone, so that no remount or change of tab brings a line back.
 */
export function hudLine(
  {
    needs,
    question,
    paused,
    connected,
    doing,
    entries,
  }: Pick<AgentState, 'needs' | 'question' | 'paused' | 'connected' | 'doing' | 'entries'>,
  now: number,
): HudLine | null {
  const waitsFor = needs ?? question
  if (waitsFor !== undefined) return { kind: 'needs', text: waitsFor }
  if (paused) return { kind: 'paused' }
  const message = readingNow(entries, now)
  if (message) return { kind: 'message', ...message }
  if (!connected || doing === null) return null
  const action = lastOf(entries, 'action')
  if (!action || !isCurrent(action.at, ACTION_CURRENT, now)) return null
  const { id, text, at } = action
  return { kind: 'action', id, text, until: at + ACTION_CURRENT }
}
