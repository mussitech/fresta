import type { ReactNode } from 'react'
import { WARN } from '../../icons.tsx'

interface Props<Value extends string> {
  label: string
  icon: ReactNode
  name: string
  options: readonly { value: Value; name: string; meaning: string; isWarning?: boolean }[]
  value: Value
  note?: string
  onPick: (value: Value) => void
}

/** A few choices one under the other, each said in a sentence, one of them taken. */
export function Choices<Value extends string>(props: Props<Value>) {
  const { label, icon, name, options, value, note, onPick } = props
  return (
    <div className="choices" role="radiogroup" aria-label={label}>
      <h3 className="choice-head">
        <span className="app-icon">{icon}</span>
        {label}
      </h3>
      {options.map((option) => (
        <label key={option.value} className="choice">
          <input
            type="radio"
            name={name}
            checked={option.value === value}
            onChange={() => {
              onPick(option.value)
            }}
          />
          <span className="choice-dot" aria-hidden="true" />
          <span className="choice-words">
            <strong>{option.name}</strong>
            <small className={option.isWarning ? 'choice-warning' : undefined}>
              {option.isWarning && WARN}
              <span>{option.meaning}</span>
            </small>
          </span>
        </label>
      ))}
      {note && <p className="choice-note">{note}</p>}
    </div>
  )
}
