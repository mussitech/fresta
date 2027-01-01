import { useEffect, useRef, useState } from 'react'
import {
  isCustomProfileColor,
  isPresetProfileColor,
  parseProfileColor,
  PROFILE_COLORS,
  PROFILE_PRESET_HEX,
  type CustomProfileColor,
  type ProfileColor,
} from '../shared/profiles.ts'
import { profileColorStyle } from './ProfileAvatar.tsx'
import { useText } from './text.ts'

interface Props {
  value: ProfileColor
  onChange: (color: ProfileColor) => void
  disabled?: boolean
  labelledBy?: string
}

const CUSTOM_INDEX = PROFILE_COLORS.length
const TOTAL_SWATCHES = PROFILE_COLORS.length + 1

/** Accessible swatch radio group with 8 preset colors plus a native custom color picker swatch. */
export function ProfileColorPicker({ value, onChange, disabled = false, labelledBy }: Props) {
  const { profiles: words } = useText()
  const buttonsRef = useRef<Array<HTMLButtonElement | null>>([])
  const colorInputRef = useRef<HTMLInputElement>(null)

  const parsedValue = parseProfileColor(value)
  const activeCustom: CustomProfileColor | null =
    parsedValue !== null && isCustomProfileColor(parsedValue) ? parsedValue : null
  const [lastCustom, setLastCustom] = useState<CustomProfileColor | null>(activeCustom)

  useEffect(() => {
    if (activeCustom !== null) {
      setLastCustom(activeCustom)
    }
  }, [activeCustom])

  const fallbackCustomHex: CustomProfileColor =
    activeCustom ??
    lastCustom ??
    (isPresetProfileColor(value) ? PROFILE_PRESET_HEX[value] : PROFILE_PRESET_HEX.indigo)

  const activeIndex = isPresetProfileColor(value)
    ? PROFILE_COLORS.indexOf(value)
    : activeCustom !== null
      ? CUSTOM_INDEX
      : 0

  const focusAt = (nextIndex: number): void => {
    if (nextIndex === CUSTOM_INDEX) {
      if (fallbackCustomHex !== value) onChange(fallbackCustomHex)
      buttonsRef.current[nextIndex]?.focus()
      return
    }
    const nextColor = PROFILE_COLORS[nextIndex]
    if (!nextColor) return
    onChange(nextColor)
    buttonsRef.current[nextIndex]?.focus()
  }

  const handleKeyDown = (index: number, event: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (disabled || event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault()
      event.stopPropagation()
      focusAt((index + 1) % TOTAL_SWATCHES)
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      focusAt((index - 1 + TOTAL_SWATCHES) % TOTAL_SWATCHES)
    } else if (event.key === 'Home') {
      event.preventDefault()
      event.stopPropagation()
      focusAt(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      event.stopPropagation()
      focusAt(TOTAL_SWATCHES - 1)
    }
  }

  const openNativeColorPicker = (): void => {
    if (disabled) return
    const input = colorInputRef.current
    if (!input) return
    if (typeof input.showPicker === 'function') {
      try {
        input.showPicker()
        return
      } catch {
        // Fall through to `.click()` when `showPicker` is unsupported or blocked.
      }
    }
    input.click()
  }

  const handleNativeColorChange = (raw: string): void => {
    const parsed = parseProfileColor(raw)
    if (parsed !== null && isCustomProfileColor(parsed)) {
      setLastCustom(parsed)
      if (parsed !== value) onChange(parsed)
    }
  }

  const customLabel =
    activeCustom !== null
      ? `${words.customColor} (${activeCustom.toUpperCase()})`
      : words.customColor

  return (
    <div
      className="profile-swatches"
      role="radiogroup"
      aria-labelledby={labelledBy}
      aria-label={labelledBy ? undefined : words.colorLabel}
    >
      {PROFILE_COLORS.map((color, index) => {
        const selected = index === activeIndex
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
            style={profileColorStyle(color)}
            onClick={() => {
              onChange(color)
            }}
            onKeyDown={(event) => {
              handleKeyDown(index, event)
            }}
          />
        )
      })}
      <span className="profile-swatch-custom-wrap">
        <button
          ref={(node) => {
            buttonsRef.current[CUSTOM_INDEX] = node
          }}
          type="button"
          role="radio"
          aria-checked={activeCustom !== null}
          aria-label={customLabel}
          title={customLabel}
          tabIndex={activeIndex === CUSTOM_INDEX ? 0 : -1}
          disabled={disabled}
          className={
            activeCustom !== null
              ? 'profile-swatch profile-swatch-custom active'
              : 'profile-swatch profile-swatch-custom'
          }
          data-profile-swatch="custom"
          data-profile-color={activeCustom ?? undefined}
          style={activeCustom !== null ? profileColorStyle(activeCustom) : undefined}
          onClick={openNativeColorPicker}
          onKeyDown={(event) => {
            handleKeyDown(CUSTOM_INDEX, event)
          }}
        />
        <input
          ref={colorInputRef}
          type="color"
          className="profile-color-native-input"
          data-profile-custom-color-input=""
          tabIndex={-1}
          aria-hidden="true"
          disabled={disabled}
          value={fallbackCustomHex}
          onInput={(event) => {
            handleNativeColorChange(event.currentTarget.value)
          }}
          onChange={(event) => {
            handleNativeColorChange(event.currentTarget.value)
          }}
        />
      </span>
    </div>
  )
}
