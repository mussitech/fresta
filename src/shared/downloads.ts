import { keptAddress } from './bookmarks.ts'
import { TOOLBAR_HEIGHT } from './types.ts'

export type DownloadState = 'progressing' | 'paused' | 'completed' | 'cancelled' | 'interrupted'

export interface DownloadItemInfo {
  id: number
  filename: string
  url: string
  savePath: string
  state: DownloadState
  receivedBytes: number
  totalBytes: number
  startedAt: number
  completedAt: number | null
  mimeType: string
  origin: string
  agent: string | null
  exists?: boolean
  canRetry?: boolean
  canResume?: boolean
  /** True for newly finished downloads the person has not opened or reviewed yet. */
  unseen?: boolean
}

export interface DownloadsSummary {
  active: number
  progress: number | null
  count: number
  /** Finished downloads not yet seen in the downloads popover or Settings > Downloads. */
  unseen: number
  /** Monotonic timestamp/counter of the most recently completed download in this session. */
  latestCompletedAt: number | null
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const

/** Keeps only web addresses, without credentials; empty for blob/data or invalid URLs. */
export function sanitizeDownloadUrl(raw: string): string {
  return keptAddress(raw.trim()) ?? ''
}

/** Human-readable byte count (`0 B`, `KB`, `MB`, `GB`, `TB`). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit++
  }
  const rounded = unit === 0 || value >= 100 ? Math.round(value) : Math.round(value * 10) / 10
  if (rounded >= 1024 && unit < UNITS.length - 1) {
    return `1 ${UNITS[unit + 1] ?? 'TB'}`
  }
  return `${rounded} ${UNITS[unit] ?? 'TB'}`
}

export const isDownloadActive = (state: DownloadState): boolean =>
  state === 'progressing' || state === 'paused'

export const isDownloadResumable = (item: DownloadItemInfo): boolean =>
  item.state === 'paused' || (item.state === 'interrupted' && item.canResume === true)

export const isDownloadInFlight = (item: DownloadItemInfo): boolean =>
  isDownloadActive(item.state) || isDownloadResumable(item)

/** Extracts a short display host from a download's origin or URL. */
export function downloadHostOf(origin: string, url: string): string {
  const raw = origin || url
  if (raw === '') return ''
  try {
    return new URL(raw).host
  } catch {
    return raw
  }
}

/** Completion percentage (0-100) when total size is known, otherwise null. */
export function downloadPercent(item: DownloadItemInfo): number | null {
  if (item.totalBytes <= 0) return null
  return Math.min(100, Math.max(0, Math.round((item.receivedBytes / item.totalBytes) * 100)))
}

export const DOWNLOADS_POPOVER_WIDTH = 384
export const DOWNLOADS_POPOVER_MAX_HEIGHT = 440
export const DOWNLOADS_POPOVER_GUTTER = 16
export const DOWNLOADS_POPOVER_TOP_GUTTER = 12
export const DOWNLOADS_POPOVER_GAP = 4
export const DOWNLOADS_POPOVER_EDGE = 8

export interface PopoverAnchor {
  x?: number
  y?: number
  width?: number
  height?: number
}

export interface PopoverBounds {
  x: number
  y: number
  width: number
  height: number
}

/** Computes right-aligned bounds for the downloads popover directly below its toolbar trigger, clamped to the window. */
export function downloadsPopoverBounds(
  window: { width: number; height: number },
  height: number,
  anchor?: PopoverAnchor | null,
): PopoverBounds {
  const winW = Number.isFinite(window.width)
    ? Math.max(1, window.width)
    : DOWNLOADS_POPOVER_WIDTH + 2 * DOWNLOADS_POPOVER_EDGE
  const winH = Number.isFinite(window.height)
    ? Math.max(1, window.height)
    : TOOLBAR_HEIGHT + 2 * DOWNLOADS_POPOVER_EDGE + 1
  const width = Math.min(DOWNLOADS_POPOVER_WIDTH, Math.max(1, winW - 2 * DOWNLOADS_POPOVER_EDGE))
  const safeHeight = Number.isFinite(height) ? Math.max(0, Math.ceil(height)) : 0
  const anchorX =
    anchor !== null &&
    anchor !== undefined &&
    typeof anchor.x === 'number' &&
    Number.isFinite(anchor.x)
      ? anchor.x
      : null
  const anchorY =
    anchor !== null &&
    anchor !== undefined &&
    typeof anchor.y === 'number' &&
    Number.isFinite(anchor.y)
      ? anchor.y
      : null
  const anchorWidth =
    anchor !== null &&
    anchor !== undefined &&
    typeof anchor.width === 'number' &&
    Number.isFinite(anchor.width)
      ? Math.max(0, anchor.width)
      : 0
  const anchorHeight =
    anchor !== null &&
    anchor !== undefined &&
    typeof anchor.height === 'number' &&
    Number.isFinite(anchor.height) &&
    anchor.height >= 0
      ? anchor.height
      : null
  const anchorRight = anchorX !== null ? anchorX + anchorWidth : winW - DOWNLOADS_POPOVER_EDGE
  const overhang = DOWNLOADS_POPOVER_GUTTER - DOWNLOADS_POPOVER_EDGE
  const hasFullWidth = winW >= DOWNLOADS_POPOVER_WIDTH
  const rawX = anchorRight + DOWNLOADS_POPOVER_GUTTER - width
  const minX = hasFullWidth
    ? -overhang
    : winW >= width + 2 * DOWNLOADS_POPOVER_EDGE
      ? DOWNLOADS_POPOVER_EDGE
      : 0
  const maxX = Math.max(
    minX,
    hasFullWidth ? winW - width + overhang : winW - width - DOWNLOADS_POPOVER_EDGE,
  )
  const rawCardTop =
    anchorY !== null && anchorHeight !== null
      ? Math.max(0, anchorY + anchorHeight) + DOWNLOADS_POPOVER_GAP
      : TOOLBAR_HEIGHT + DOWNLOADS_POPOVER_GAP
  const rawY = Math.max(0, rawCardTop - DOWNLOADS_POPOVER_TOP_GUTTER)
  const x = Math.round(Math.max(minX, Math.min(rawX, maxX)))
  const y = Math.round(Math.min(rawY, Math.max(0, winH - DOWNLOADS_POPOVER_EDGE - 1)))
  const maxHeight = Math.max(1, Math.min(DOWNLOADS_POPOVER_MAX_HEIGHT, winH - y))
  return {
    x,
    y,
    width,
    height: Math.min(safeHeight, maxHeight),
  }
}
