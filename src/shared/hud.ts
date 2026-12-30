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
