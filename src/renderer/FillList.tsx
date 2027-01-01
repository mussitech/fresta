import { useEffect, useRef } from 'react'
import { AccountName } from './AccountName.tsx'
import { KEY } from './icons.tsx'
import { Initials } from './Monogram.tsx'
import type { BrowserState } from '../shared/types.ts'
import { useText } from './text.ts'

/** The saved accounts of a site, next to its sign-in field. */
export function FillList({ state: { fill: offer } }: { state: BrowserState }) {
  const { accounts, fill: words } = useText()
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [offer?.chosen])
  if (!offer) return null
  return (
    <div className="fill-list">
      <ul ref={list} className="suggestions" role="listbox" aria-label={words.label}>
        {offer.logins.map((login, index) => {
          const mark = offer.marks[login.id]
          return (
            <li
              key={login.id}
              role="option"
              aria-selected={index === offer.chosen}
              className={mark && 'agent-marked'}
              onPointerDown={(event) => {
                if (event.button === 0)
                  void window.browser.run({ type: 'fill-login', id: login.id })
              }}
            >
              <Initials account={login.name} />
              <span className="fill-names">
                <strong className="label">
                  <AccountName name={login.name} />
                </strong>
                <span className="label">
                  {offer.kind === 'code' ? (
                    words.code
                  ) : login.username ? (
                    <AccountName name={login.username} />
                  ) : (
                    words.passwordOnly
                  )}
                </span>
                {mark && <span className="label">{accounts.agentMarks[mark]}</span>}
              </span>
            </li>
          )
        })}
      </ul>
      <button
        type="button"
        onPointerDown={() =>
          void window.browser.run({ type: 'open-settings', section: 'accounts' })
        }
      >
        {KEY}
        {words.manage}
      </button>
    </div>
  )
}
