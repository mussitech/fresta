import { keptAddress } from './bookmarks.ts'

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
}

export interface DownloadsSummary {
  active: number
  progress: number | null
  count: number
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
