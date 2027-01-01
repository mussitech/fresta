import { useId, type ComponentProps, type RefObject } from 'react'
import { MAX_PROFILE_NAME_LEN, type ProfileColor } from '../../../shared/profiles.ts'
import { ProfileColorPicker } from '../../ProfileColorPicker.tsx'
import { useText } from '../../text.ts'
import { ProfileAvatarField } from './ProfileAvatarField.tsx'
import type { AvatarPicker, AvatarTarget } from './useAvatarPicker.ts'

interface Props {
  /** Shown in the picture while no name is typed. */
  fallbackName: string
  form: {
    name: string
    color: ProfileColor
    avatar: string | null
    error: string | null
    changeName: (name: string) => void
    setColor: (color: ProfileColor) => void
    removeAvatar: () => void
  }
  picker: AvatarPicker
  target: AvatarTarget
  disabled: boolean
  inputRef: RefObject<HTMLInputElement | null>
  /** What only one of the two forms puts on its name field. */
  inputProps: ComponentProps<'input'> & Record<`data-${string}`, string>
}

/** The picture, name and color of a profile, as both of its forms ask for them. */
export function ProfileFields(props: Props) {
  const { fallbackName, form, picker, target, disabled, inputRef, inputProps } = props
  const { profiles: words } = useText()
  const colorLabelId = useId()
  return (
    <>
      <ProfileAvatarField
        name={form.name.trim() || fallbackName}
        color={form.color}
        avatar={form.avatar}
        disabled={disabled}
        testPrefix={target.kind}
        onPickClick={() => {
          picker.open(target)
        }}
        onDropFile={(file) => {
          picker.take(target, file)
        }}
        onRemove={form.removeAvatar}
      />
      <div className="profile-inline-fields">
        <label className="profile-settings-field">
          <span>{words.nameLabel}</span>
          <input
            {...inputProps}
            ref={inputRef}
            type="text"
            maxLength={MAX_PROFILE_NAME_LEN}
            spellCheck={false}
            disabled={disabled}
            value={form.name}
            onChange={(event) => {
              form.changeName(event.target.value)
            }}
          />
        </label>
        <div className="profile-settings-field">
          <span id={colorLabelId}>{words.colorLabel}</span>
          <ProfileColorPicker
            value={form.color}
            onChange={form.setColor}
            disabled={disabled}
            labelledBy={colorLabelId}
          />
        </div>
      </div>
      {form.error !== null && (
        <p className="profiles-error" role="alert">
          {form.error}
        </p>
      )}
    </>
  )
}
