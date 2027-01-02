interface Props<Value extends string> {
  label: string
  describedBy?: string
  name: string
  options: readonly { value: Value; text: string; disabled?: boolean }[]
  value: Value
  onPick: (value: Value) => void
}

/** A few choices side by side, one of them taken. */
export function Segments<Value extends string>({
  label,
  describedBy,
  name,
  options,
  value,
  onPick,
}: Props<Value>) {
  return (
    <div className="segments" role="radiogroup" aria-label={label} aria-describedby={describedBy}>
      {options.map((option) => (
        <label key={option.value}>
          <input
            type="radio"
            name={name}
            checked={option.value === value}
            disabled={option.disabled}
            onChange={() => {
              onPick(option.value)
            }}
          />
          {option.text}
        </label>
      ))}
    </div>
  )
}
