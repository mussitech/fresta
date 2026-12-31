import { useEffect, useState } from 'react'
import type { DownloadItemInfo } from '../shared/downloads.ts'

/** The downloads, asked for again when `version` changes or `enabled` becomes true; null until loaded. */
export function useDownloads(version: number, enabled = true): DownloadItemInfo[] | null {
  const [downloads, setDownloads] = useState<DownloadItemInfo[] | null>(null)
  useEffect(() => {
    if (!enabled) {
      setDownloads(null)
      return
    }
    let isCurrent = true
    window.browser.downloads().then(
      (list) => {
        if (isCurrent) setDownloads(list)
      },
      () => {
        if (isCurrent) setDownloads((prev) => prev ?? [])
      },
    )
    return () => {
      isCurrent = false
    }
  }, [version, enabled])
  return enabled ? downloads : null
}

/**
 * Snapshots unseen download IDs while this view stays open so newly finished rows keep
 * their visual badge during the viewing session while clearing the toolbar badge right away.
 */
export function useUnseenDownloads(
  downloads: DownloadItemInfo[] | null,
  active = true,
): {
  isUnseen: (item: DownloadItemInfo) => boolean
  markRowSeen: (id: number) => void
} {
  const [sessionUnseen, setSessionUnseen] = useState<ReadonlySet<number>>(() =>
    active
      ? new Set((downloads ?? []).filter((item) => item.unseen === true).map((item) => item.id))
      : new Set(),
  )
  const [dismissed, setDismissed] = useState<ReadonlySet<number>>(() => new Set())

  useEffect(() => {
    if (!active) {
      setSessionUnseen((prev) => (prev.size === 0 ? prev : new Set()))
      setDismissed((prev) => (prev.size === 0 ? prev : new Set()))
      return
    }
    if (downloads === null) return
    const newlyUnseen = downloads.filter((item) => item.unseen === true).map((item) => item.id)
    if (newlyUnseen.length === 0) return
    setSessionUnseen((prev) => {
      let changed = false
      const next = new Set(prev)
      for (const id of newlyUnseen) {
        if (!next.has(id)) {
          next.add(id)
          changed = true
        }
      }
      return changed ? next : prev
    })
    void window.browser.run({ type: 'mark-downloads-seen' })
  }, [downloads, active])

  const markRowSeen = (id: number): void => {
    setDismissed((prev) => {
      if (prev.has(id)) return prev
      const next = new Set(prev)
      next.add(id)
      return next
    })
    setSessionUnseen((prev) => {
      if (!prev.has(id)) return prev
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }

  const isUnseen = (item: DownloadItemInfo): boolean =>
    active && !dismissed.has(item.id) && (item.unseen === true || sessionUnseen.has(item.id))

  return { isUnseen, markRowSeen }
}
