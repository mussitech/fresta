import type { ProfileSummary } from '../../../shared/profiles.ts'
import { useText } from '../../text.ts'
import { Breadcrumb } from '../Breadcrumb.tsx'
import { ProfileFields } from './ProfileFields.tsx'
import type { AvatarPicker } from './useAvatarPicker.ts'
import type { useProfileEdit } from './useProfileEdit.ts'

interface Props {
  profile: ProfileSummary
  edit: ReturnType<typeof useProfileEdit>
  picker: AvatarPicker
}

export function ProfileEditScreen({ profile, edit, picker }: Props) {
  const { common, profiles: words } = useText()
  return (
    <>
      <Breadcrumb parent={common.profiles} path={[profile.name]} onBack={edit.cancel} />
      <header>
        <h1>{profile.name}</h1>
        <p>{words.editIntro}</p>
      </header>
      <form
        className="card profile-inline-edit"
        data-profile-edit-form={profile.id}
        onSubmit={(event) => {
          event.preventDefault()
          edit.commit(profile.id)
        }}
      >
        <ProfileFields
          fallbackName={profile.name}
          form={edit}
          picker={picker}
          target={edit.avatarTargetOf(profile.id)}
          disabled={edit.isSaving}
          inputRef={edit.inputRef}
          inputProps={{
            'data-profile-edit-name': '',
            onKeyDown: (event) => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                edit.cancel()
              }
            },
          }}
        />
        <div className="profile-inline-actions">
          <button
            type="button"
            className="secondary"
            disabled={edit.isSaving}
            onClick={edit.cancel}
          >
            {common.cancel}
          </button>
          <button
            type="submit"
            className="primary"
            data-profile-edit-save=""
            disabled={edit.isSaving || edit.name.trim() === ''}
          >
            {edit.isSaving ? words.saving : words.save}
          </button>
        </div>
      </form>
    </>
  )
}
