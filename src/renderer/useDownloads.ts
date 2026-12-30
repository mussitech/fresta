import { useEffect, useState } from 'react'
import type { DownloadItemInfo } from '../shared/downloads.ts'

/** The downloads, asked for again when `version` changes; null until they are here. */
export function useDownloads(version: number): DownloadItemInfo[] | null {
  const [downloads, setDownloads] = useState<DownloadItemInfo[] | null>(null)
  useEffect(() => {
    let isCurrent = true
    void window.browser.downloads().then((list) => {
      if (isCurrent) setDownloads(list)
    })
    return () => {
      isCurrent = false
    }
  }, [version])
  return downloads
}
