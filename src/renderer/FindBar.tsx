import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { BrowserState, FindState } from '../shared/types.ts'
import { CLOSE, DOWN, SEARCH, UP } from './icons.tsx'
import { useText } from './text.ts'

const { run } = window.browser

function Bar({ found }: { found: FindState }) {
  const { common, find: words } = useText()
  const input = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  useEffect(() => {
    const focus = (): void => {
      input.current?.focus()
      input.current?.select()
    }
    focus()
    return window.browser.onFocusAddress(focus)
  }, [])
  const { matches, current = 0 } = found
  const none = matches === 0 && text !== ''
  return (
    <form
      className="find-bar"
      role="search"
      onSubmit={(event) => {
        event.preventDefault()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') void run({ type: 'find-close' })
        else if (event.key === 'Enter') void run({ type: 'find-step', forward: !event.shiftKey })
        else return
        event.preventDefault()
      }}
    >
      {SEARCH}
      <input
        ref={input}
        value={text}
        aria-label={words.label}
        aria-invalid={none}
        placeholder={words.label}
        spellCheck={false}
        onChange={({ target }) => {
          setText(target.value)
          void run({ type: 'find', text: target.value })
        }}
      />
      <span className="found" role="status">
        {text !== '' &&
          matches !== undefined &&
          (none ? words.none : words.count(current, matches))}
      </span>
      {(
        [
          [words.previous, UP, false],
          [words.next, DOWN, true],
        ] as const
      ).map(([label, glyph, forward]) => (
        <button
          key={label}
          type="button"
          className="icon small"
          aria-label={label}
          title={label}
          disabled={!matches}
          onClick={() => void run({ type: 'find-step', forward })}
        >
          {glyph}
        </button>
      ))}
      <button
        type="button"
        className="icon small"
        aria-label={common.close}
        title={common.close}
        onClick={() => void run({ type: 'find-close' })}
      >
        {CLOSE}
      </button>
    </form>
  )
}

/** Finding text in the page, in a view of its own above it. */
export function FindBar({ state: { find: found } }: { state: BrowserState }) {
  const isOpen = found !== null
  useLayoutEffect(() => {
    const height = isOpen ? (document.getElementById('root')?.offsetHeight ?? 0) : 0
    void run({ type: 'find-size', height })
  }, [isOpen])
  return found && <Bar found={found} />
}
