import { useEffect, useState } from 'react'
import type { Bookmark } from '../shared/bookmarks.ts'

/** The bookmarks, asked for again when `version` changes; null until they are here. */
export function useBookmarks(version: number): Bookmark[] | null {
  const [bookmarks, setBookmarks] = useState<Bookmark[] | null>(null)
  useEffect(() => {
    let isCurrent = true
    void window.browser.bookmarks().then((list) => {
      if (isCurrent) setBookmarks(list)
    })
    return () => {
      isCurrent = false
    }
  }, [version])
  return bookmarks
}
