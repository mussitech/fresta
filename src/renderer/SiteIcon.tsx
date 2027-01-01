import { useEffect, useState } from 'react'
import type { TabState } from '../shared/types.ts'

/** What the tab shows before its title: the picture of the site, and whether it is busy. */
export function SiteIcon({ tab, busy }: { tab: TabState; busy: boolean }) {
  const { id, icon } = tab
  const [image, setImage] = useState('')
  useEffect(() => {
    if (icon === 0) return
    let isCurrent = true
    void window.browser.icon(id).then((loaded) => {
      if (isCurrent) setImage(loaded)
    })
    return () => {
      isCurrent = false
    }
  }, [id, icon])
  if (icon === 0 || image === '') return <span className={busy ? 'dot loading' : 'dot'} />
  return (
    <span className={busy ? 'site-icon loading' : 'site-icon'}>
      <img
        src={image}
        alt=""
        draggable={false}
        onError={() => {
          setImage('')
        }}
      />
    </span>
  )
}
