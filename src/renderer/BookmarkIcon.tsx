import { useState } from 'react'
import type { Bookmark } from '../shared/bookmarks.ts'
import { Monogram } from './Monogram.tsx'

/** The picture of the site, or its initial. */
export function BookmarkIcon({ bookmark }: { bookmark: Bookmark }) {
  const [isBroken, setBroken] = useState(false)
  if (bookmark.icon === '' || isBroken) return <Monogram host={new URL(bookmark.url).host} />
  return (
    <span className="monogram picture-of-site">
      <img
        src={bookmark.icon}
        alt=""
        onError={() => {
          setBroken(true)
        }}
      />
    </span>
  )
}
