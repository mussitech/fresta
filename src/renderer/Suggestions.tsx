import { readableAddress } from '../shared/visits.ts'
import { Monogram } from './Monogram.tsx'
import type { BrowserState } from '../shared/types.ts'
import { useText } from './text.ts'

/** The whole content of the view under the address being typed. */
export function Suggestions({ state: { suggestions: list } }: { state: BrowserState }) {
  const { toolbar } = useText()
  return (
    <ul className="suggestions" role="listbox" aria-label={toolbar.suggestions}>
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
          <strong className="label">{title || readableAddress(url)}</strong>
          <span className="label">{readableAddress(url)}</span>
        </li>
      ))}
    </ul>
  )
}
