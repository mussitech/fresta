import type { ReactNode } from 'react'
import { hostOf } from '../../shared/address.ts'
import { siteNameOf } from '../../shared/permissions.ts'
import { Monogram } from '../Monogram.tsx'

/** What is about one site, under its name. */
export function SiteCard({ origin, children }: { origin: string; children: ReactNode }) {
  const site = siteNameOf(origin)
  return (
    <ul className="card grants" aria-label={site}>
      <li className="site-head">
        <Monogram host={hostOf(origin)} />
        <strong className="site-name">
          <bdi>{site}</bdi>
        </strong>
      </li>
      {children}
    </ul>
  )
}
