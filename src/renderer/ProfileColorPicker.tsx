import { useRef } from 'react'
import { PROFILE_COLORS, type ProfileColor } from '../shared/profiles.ts'
import { useText } from './text.ts'

interface Props {
  value: ProfileColor
  onChange: (color: ProfileColor) => void
  disabled?: boolean
  labelledBy?: string
}

/** Accessible 8-color swatch radio group for choosing a profile's accent color token. */
export function ProfileColorPicker({ value, onChange, disabled = false, labelledBy }: Props) {
  const { profiles: words } = useText()
  const buttonsRef = useRef<Array<HTMLButtonElement | null>>([])

  const focusAt = (nextIndex: number): void => {
    const nextColor = PROFILE_COLORS[nextIndex]
    if (!nextColor) return
    onChange(nextColor)
    buttonsRef.current[nextIndex]?.focus()
  }

  return (
    <div
      className="profile-swatches"
      role="radiogroup"
      aria-labelledby={labelledBy}
      aria-label={labelledBy ? undefined : words.colorLabel}
    >
      {PROFILE_COLORS.map((color, index) => {
        const selected = color === value
        const label = words.colors[color]
        return (
          <button
            key={color}
            ref={(node) => {
              buttonsRef.current[index] = node
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={label}
            title={label}
            tabIndex={selected ? 0 : -1}
            disabled={disabled}
            className="profile-swatch"
            data-profile-color={color}
            data-profile-swatch={color}
            onClick={() => {
              onChange(color)
            }}
            onKeyDown={(event) => {
              if (disabled || event.altKey || event.ctrlKey || event.metaKey) return
              if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                event.preventDefault()
                event.stopPropagation()
                focusAt((index + 1) % PROFILE_COLORS.length)
              } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                event.preventDefault()
                event.stopPropagation()
                focusAt((index - 1 + PROFILE_COLORS.length) % PROFILE_COLORS.length)
              } else if (event.key === 'Home') {
                event.preventDefault()
                event.stopPropagation()
                focusAt(0)
              } else if (event.key === 'End') {
                event.preventDefault()
                event.stopPropagation()
                focusAt(PROFILE_COLORS.length - 1)
              }
            }}
          />
        )
      })}
    </div>
  )
}
