interface Props<Value extends string> {
  label: string
  name: string
  options: readonly { value: Value; text: string }[]
  value: Value
  onPick: (value: Value) => void
}

/** A few choices side by side, one of them taken. */
export function Segments<Value extends string>({
  label,
  name,
  options,
  value,
  onPick,
}: Props<Value>) {
  return (
    <div className="segments" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <label key={option.value}>
          <input
            type="radio"
            name={name}
            checked={option.value === value}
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
