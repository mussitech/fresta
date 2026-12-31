import { useRef } from 'react'
import { CLOSE, SEARCH } from './icons.tsx'
import { useText } from './text.ts'

interface Props {
  value: string
  label: string
  placeholder: string
  onChange: (value: string) => void
}

/** Shared search input with leading icon and instant clear button for Settings sections. */
export function SearchField({ value, label, placeholder, onChange }: Props) {
  const { common } = useText()
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <div className="settings-search">
      <span className="settings-search-icon" aria-hidden="true">
        {SEARCH}
      </span>
      <input
        ref={inputRef}
        type="search"
        aria-label={label}
        placeholder={placeholder}
        spellCheck={false}
        value={value}
        onChange={(event) => {
          onChange(event.target.value)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing && value !== '') {
            event.preventDefault()
            event.stopPropagation()
            onChange('')
          }
        }}
      />
      {value !== '' && (
        <button
          type="button"
          className="icon small settings-search-clear"
          aria-label={common.clearSearch}
          title={common.clearSearch}
          onClick={() => {
            onChange('')
            inputRef.current?.focus()
          }}
        >
          {CLOSE}
        </button>
      )}
    </div>
  )
}
