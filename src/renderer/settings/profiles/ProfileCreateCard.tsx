import { useId } from 'react'
import { MAX_PROFILES } from '../../../shared/profiles.ts'
import { useText } from '../../text.ts'
import { ProfileFields } from './ProfileFields.tsx'
import type { AvatarPicker } from './useAvatarPicker.ts'
import type { useProfileCreate } from './useProfileCreate.ts'

interface Props {
  id: string
  create: ReturnType<typeof useProfileCreate>
  picker: AvatarPicker
}

export function ProfileCreateCard({ id, create, picker }: Props) {
  const { common, profiles: words } = useText()
  const headingId = useId()
  const disabled = create.isCreating || create.atLimit
  return (
    <section
      id={id}
      className="card profile-create-card"
      aria-labelledby={headingId}
      data-profiles-settings-create-card=""
      onKeyDown={(event) => {
        if (
          event.key !== 'Escape' ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey
        ) {
          return
        }
        event.preventDefault()
        create.cancel()
      }}
    >
      <div className="profile-create-head">
        <h2 id={headingId}>{words.newProfile}</h2>
        <p>{create.atLimit ? words.limitReached(MAX_PROFILES) : words.newProfileHint}</p>
      </div>
      <form
        className="profile-create-settings-form"
        data-profiles-settings-create-form=""
        onSubmit={(event) => {
          event.preventDefault()
          create.commit()
        }}
      >
        <ProfileFields
          fallbackName={words.newProfile}
          form={create}
          picker={picker}
          target={create.avatarTarget}
          disabled={disabled}
          inputRef={create.inputRef}
          inputProps={{
            'data-profiles-settings-name-input': '',
            placeholder: words.namePlaceholder,
          }}
        />
        <div className="profile-inline-actions">
          <button
            type="button"
            className="secondary"
            data-profiles-settings-create-cancel=""
            disabled={create.isCreating}
            onClick={create.cancel}
          >
            {common.cancel}
          </button>
          <button
            type="submit"
            className="primary"
            data-profiles-settings-create-submit=""
            disabled={disabled || create.name.trim() === ''}
          >
            {create.isCreating ? words.creating : words.createProfile}
          </button>
        </div>
      </form>
    </section>
  )
}
