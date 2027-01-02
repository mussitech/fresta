import type { CSSProperties } from 'react'
import { brandInitialOf, brandNameOf } from '../shared/address.ts'
import { replaceUnseen } from '../shared/unseen.ts'
import { Glyphs } from './Glyphs.tsx'

/** Always the same color for the same name. */
const colorFor = (name: string): CSSProperties =>
  ({
    '--hue': Array.from(name.toLowerCase()).reduce(
      (sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 360,
      7,
    ),
  }) as CSSProperties

/** The initial of a site. */
export function Monogram({ host }: { host: string }) {
  const brand = brandNameOf(host)
  return (
    <span className="monogram" style={colorFor(brand || host)}>
      <Glyphs text={brandInitialOf(host)} />
    </span>
  )
}

/** The initials of an account: small enough for a tab, where its name does not fit. */
export function Initials({ account, live = false }: { account: string; live?: boolean }) {
  // A blank letter or a direction mark is no initial.
  const seen = replaceUnseen(account, () => '')
  const words = seen.match(/[\p{L}\p{N}]+/gu) ?? [seen]
  return (
    <span
      className={live ? 'monogram initials live' : 'monogram initials'}
      style={colorFor(account)}
      aria-hidden="true"
    >
      <Glyphs
        text={words
          .slice(0, 2)
          .map((word) => word.charAt(0))
          .join('')}
      />
    </span>
  )
}
