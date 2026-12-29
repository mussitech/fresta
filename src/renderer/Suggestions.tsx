import { useEffect, useState } from 'react'
import { plainAddress, type SuggestionList } from '../shared/visits.ts'
import { Monogram } from './Monogram.tsx'

/** The whole content of the view under the address being typed. */
export function Suggestions() {
  const [list, setList] = useState<SuggestionList | null>(null)
  useEffect(
    () =>
      window.browser.onState((state) => {
        setList(state.suggestions)
      }),
    [],
  )
  return (
    <ul className="suggestions" role="listbox" aria-label="Suggestions">
      {list?.items.map(({ url, title }, index) => (
        <li
          key={url}
          role="option"
          aria-selected={index === list.chosen}
          // On press, not on click: the address loses the focus in between, and that hides the list.
          onPointerDown={(event) => {
            if (event.button === 0) void window.browser.run({ type: 'navigate', input: url })
          }}
        >
          <Monogram host={new URL(url).host} />
          <strong className="label">{title || plainAddress(url)}</strong>
          <span className="label">{plainAddress(url)}</span>
        </li>
      ))}
    </ul>
  )
}
