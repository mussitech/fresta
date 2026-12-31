import { TOOLBAR_HEIGHT } from './types.ts'

export const MENU_WIDTH = 344
export const MENU_GUTTER = 16
export const MENU_TOP_GUTTER = 12
export const MENU_GAP = 4
export const MENU_DOCK_INSET = 12
export const MENU_MARGIN = 8
export const MENU_TOP = TOOLBAR_HEIGHT + MENU_GAP - MENU_TOP_GUTTER
export const MIN_ZOOM_PERCENT = 25
export const MAX_ZOOM_PERCENT = 500
export const MIN_ZOOM_LEVEL = Math.log(MIN_ZOOM_PERCENT / 100) / Math.log(1.2)
export const MAX_ZOOM_LEVEL = Math.log(MAX_ZOOM_PERCENT / 100) / Math.log(1.2)

export interface MenuRect {
  x: number
  y: number
  width: number
  height: number
}

/** Computes clamped popover bounds for `#menu`, right-aligned to `anchorRight` or the `.dock` right edge. */
export function menuBounds(
  window: { width: number; height: number },
  height: number,
  anchorRight?: number | null,
  topHeight: number = TOOLBAR_HEIGHT,
): MenuRect {
  const winW = Number.isFinite(window.width) ? Math.max(0, Math.floor(window.width)) : 0
  const winH = Number.isFinite(window.height) ? Math.max(0, Math.floor(window.height)) : 0
  const safeTop = Number.isFinite(topHeight) ? Math.max(0, topHeight) : TOOLBAR_HEIGHT
  const width = Math.min(MENU_WIDTH, Math.max(1, winW - 2 * MENU_MARGIN))
  const defaultRight = winW - MENU_DOCK_INSET
  const right =
    typeof anchorRight === 'number' && Number.isFinite(anchorRight) ? anchorRight : defaultRight
  const overhang = MENU_GUTTER - MENU_MARGIN
  const hasFullWidth = winW >= MENU_WIDTH
  const rawX = right + MENU_GUTTER - width
  const minX = hasFullWidth ? -overhang : Math.min(MENU_MARGIN, Math.max(0, winW - width))
  const maxX = Math.max(minX, hasFullWidth ? winW - width + overhang : winW - width - MENU_MARGIN)
  const x = Math.round(Math.min(Math.max(rawX, minX), maxX))
  const desiredTop = Math.max(0, safeTop + MENU_GAP - MENU_TOP_GUTTER)
  const y = Math.round(Math.min(desiredTop, Math.max(0, winH - MENU_MARGIN - 1)))
  const maxHeight = Math.max(1, winH - y)
  const desiredHeight = Number.isFinite(height) ? Math.max(1, Math.ceil(height)) : 1
  return {
    x,
    y,
    width,
    height: Math.min(desiredHeight, maxHeight),
  }
}

/** Converts a Chromium zoom factor into a clamped display percentage (default 100). */
export function zoomPercentOf(factor: number): number {
  if (!Number.isFinite(factor) || factor <= 0) return 100
  return Math.min(MAX_ZOOM_PERCENT, Math.max(MIN_ZOOM_PERCENT, Math.round(factor * 100)))
}

/** Clamps and formats a zoom percentage for display in the browser menu. */
export function formatZoomPercent(percent: number): string {
  return `${zoomPercentOf(percent / 100)}%`
}
