import { useState } from 'react'
import { Monogram } from './Monogram.tsx'

/** The picture of the site, or its initial. */
export function BookmarkIcon({ bookmark }: { bookmark: { url: string; icon?: string } }) {
  const [failedIcon, setFailedIcon] = useState<string | null>(null)
  const icon = bookmark.icon ?? ''
  if (icon === '' || failedIcon === icon) return <Monogram host={new URL(bookmark.url).host} />
  return (
    <span className="monogram picture-of-site">
      <img
        src={icon}
        alt=""
        onError={() => {
          setFailedIcon(icon)
        }}
      />
    </span>
  )
}
