import { useRef } from 'react'
import { AddressInput } from './AddressInput.tsx'
import { MASK, SEARCH } from './icons.tsx'
import { useText } from './text.ts'

/** An empty tab that leaves nothing behind, and what that means. */
export function PrivateTab() {
  const { common, newTab: words } = useText()
  const input = useRef<HTMLInputElement>(null)
  return (
    <main className="new-tab private">
      <header>
        <span className="private-mark">{MASK}</span>
        <h1>{common.privateTab}</h1>
      </header>
      <AddressInput
        input={input}
        address=""
        label={words.label}
        placeholder={words.hint}
        icon={SEARCH}
      />
      <div className="private-notes">
        <p>{words.privateApart}</p>
        <p>{words.privateErased}</p>
        <p>{words.privateLimits}</p>
      </div>
    </main>
  )
}
