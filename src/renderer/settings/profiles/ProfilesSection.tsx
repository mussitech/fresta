import { useEffect, useId } from 'react'
import { MAX_PROFILES, type ProfileSummary } from '../../../shared/profiles.ts'
import { PLUS } from '../../icons.tsx'
import { useText } from '../../text.ts'
import { ProfileAvatarCropper } from './ProfileAvatarCropper.tsx'
import { ProfileCard } from './ProfileCard.tsx'
import { ProfileCreateCard } from './ProfileCreateCard.tsx'
import { ProfileEditScreen } from './ProfileEditScreen.tsx'
import { photoButtonOf, useAvatarPicker } from './useAvatarPicker.ts'
import { useProfileCreate } from './useProfileCreate.ts'
import { useProfileDelete } from './useProfileDelete.ts'
import { useProfileEdit } from './useProfileEdit.ts'
import { useProfileMutations } from './useProfileMutations.ts'

interface Props {
  currentProfile: ProfileSummary
  profiles: ProfileSummary[]
  /** Kept while another screen is open, with what was typed. */
  isShown: boolean
  /** Whether the settings are behind a browser tab, where they stay as they were left. */
  isTabHidden: boolean
}

/** Full profile management screen inside Settings -> Profiles. */
export function ProfilesSection({ currentProfile, profiles, isShown, isTabHidden }: Props) {
  const { common, profiles: words } = useText()
  const createCardId = useId()
  const mutations = useProfileMutations()
  const picker = useAvatarPicker(isShown, mutations.isBusy)
  const create = useProfileCreate(profiles, picker, mutations)
  const edit = useProfileEdit(profiles, picker, mutations)
  const remove = useProfileDelete(profiles, mutations)

  // Buttons and fields are disabled during a mutation, so the focus comes back once that has ended.
  const isLocked = create.isCreating || edit.isSaving || remove.deletingId !== null
  useEffect(() => {
    const next = mutations.focusNextRef.current
    if (next === null || isLocked) return
    mutations.focusNextRef.current = null
    document.querySelector<HTMLElement>(next)?.focus()
  })

  // Only one of the three is open at a time: each of these closes the other two.
  const beginCreate = (): void => {
    if (create.atLimit || mutations.isBusy()) return
    picker.forget()
    edit.reset()
    remove.reset()
    picker.drop()
    create.open()
  }

  const beginEdit = (item: ProfileSummary): void => {
    if (mutations.isBusy()) return
    create.close()
    remove.reset()
    picker.drop()
    edit.open(item)
  }

  const beginDelete = (profileId: string): void => {
    if (mutations.isBusy()) return
    create.close()
    edit.reset()
    remove.ask(profileId)
    picker.drop()
  }

  const edited = profiles.find((item) => item.id === edit.id)
  const { crop, sourceUrl } = picker

  return (
    <>
      <input
        ref={picker.inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="profile-avatar-file-input"
        data-profile-avatar-file-input=""
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          if (file !== undefined) picker.takePicked(file, create.avatarTarget)
          event.currentTarget.value = ''
        }}
      />

      {edited ? (
        <ProfileEditScreen profile={edited} edit={edit} picker={picker} />
      ) : (
        <>
          <header className="profiles-settings-header">
            <h1>{common.profiles}</h1>
            <p>{words.intro}</p>
            <button
              type="button"
              className="primary profiles-header-new"
              data-profiles-settings-new=""
              aria-expanded={create.isOpen}
              aria-controls={create.isOpen ? createCardId : undefined}
              disabled={(create.atLimit && !create.isOpen) || isLocked}
              title={create.atLimit ? words.limitReached(MAX_PROFILES) : words.newProfile}
              onClick={() => {
                if (create.isOpen) create.cancel()
                else beginCreate()
              }}
              onKeyDown={(event) => {
                if (
                  !create.isOpen ||
                  event.key !== 'Escape' ||
                  event.defaultPrevented ||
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
              {PLUS}
              <span>{words.newProfile}</span>
            </button>
          </header>

          {create.isOpen && <ProfileCreateCard id={createCardId} create={create} picker={picker} />}

          <ul className="card profiles-settings-list" aria-label={common.profiles}>
            {profiles.map((item) => (
              <ProfileCard
                key={item.id}
                profile={item}
                isCurrent={item.id === currentProfile.id}
                isLocked={isLocked}
                remove={remove}
                onEdit={() => {
                  beginEdit(item)
                }}
                onDelete={() => {
                  beginDelete(item.id)
                }}
              />
            ))}
          </ul>
        </>
      )}

      {crop !== null && sourceUrl !== null && (
        <ProfileAvatarCropper
          isHidden={isTabHidden}
          sourceUrl={sourceUrl}
          color={crop.target.kind === 'create' ? create.color : edit.color}
          onChangePhoto={() => {
            picker.open(crop.target)
          }}
          onCancel={() => {
            picker.forget()
            mutations.focusNextRef.current = photoButtonOf(crop.target)
            picker.drop()
          }}
          onApply={(dataUrl) => {
            picker.forget()
            mutations.focusNextRef.current = photoButtonOf(crop.target)
            crop.target.apply(dataUrl)
            picker.drop()
          }}
        />
      )}
    </>
  )
}
