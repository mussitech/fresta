import { useEffect, useRef, useState } from 'react'
import type { FillOffer } from '../shared/logins.ts'
import { KEY } from './icons.tsx'
import { Initials } from './Monogram.tsx'

/** The saved accounts of a site, next to its sign-in field. */
export function FillList() {
  const [offer, setOffer] = useState<FillOffer | null>(null)
  const list = useRef<HTMLUListElement>(null)
  useEffect(
    () =>
      window.browser.onState(({ fill }) => {
        setOffer(fill)
      }),
    [],
  )
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [offer?.chosen])
  if (!offer) return null
  return (
    <div className="fill-list">
      <ul ref={list} className="suggestions" role="listbox" aria-label="Saved accounts">
        {offer.logins.map((login, index) => (
          <li
            key={login.id}
            role="option"
            aria-selected={index === offer.chosen}
            onPointerDown={(event) => {
              if (event.button === 0) void window.browser.run({ type: 'fill-login', id: login.id })
            }}
          >
            <Initials account={login.name} />
            <span className="fill-names">
              <strong className="label">{login.name}</strong>
              <span className="label">
                {offer.kind === 'code' ? 'Fill in the 2FA code' : login.username || 'Password only'}
              </span>
            </span>
          </li>
        ))}
      </ul>
      <button
        type="button"
        onPointerDown={() =>
          void window.browser.run({ type: 'open-settings', section: 'accounts' })
        }
      >
        {KEY}
        Manage accounts
      </button>
    </div>
  )
}
