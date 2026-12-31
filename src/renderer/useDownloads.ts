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
