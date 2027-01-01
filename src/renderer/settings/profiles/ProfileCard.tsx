import { profileColorDisplayLabel, type ProfileSummary } from '../../../shared/profiles.ts'
import { PENCIL, TRASH } from '../../icons.tsx'
import { ProfileAvatar, profileColorStyle } from '../../ProfileAvatar.tsx'
import { useText } from '../../text.ts'
import { ProfileDeleteConfirm } from './ProfileDeleteConfirm.tsx'
import type { useProfileDelete } from './useProfileDelete.ts'

interface Props {
  profile: ProfileSummary
  isCurrent: boolean
  /** While a profile is being created, saved or deleted. */
  isLocked: boolean
  remove: ReturnType<typeof useProfileDelete>
  onEdit: () => void
  onDelete: () => void
}

/** One profile of the list. */
export function ProfileCard(props: Props) {
  const { profile: item, isCurrent, isLocked, remove, onEdit, onDelete } = props
  const { common, profiles: words } = useText()
  const isConfirmingDelete = remove.confirmId === item.id
  const colorName = profileColorDisplayLabel(item.color, words.colors)
  return (
    <li
      className={isCurrent ? 'profile-card current' : 'profile-card'}
      data-profile-card={item.id}
      data-profile-color={item.color}
      style={profileColorStyle(item.color)}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !isConfirmingDelete) return
        event.preventDefault()
        remove.cancel()
      }}
    >
      <div className="profile-card-main">
        <ProfileAvatar profile={item} avatar={item.avatar} size="lg" />
        <div className="profile-card-body">
          <div className="profile-card-title">
            <span className="profile-card-name label" title={item.name}>
              {item.name}
            </span>
            <span
              className="profile-color-pill"
              data-profile-color={item.color}
              style={profileColorStyle(item.color)}
            >
              <span className="profile-color-dot" aria-hidden="true" />
              <span>{colorName}</span>
            </span>
            {item.isDefault && (
              <span className="chip profile-default-chip">{words.defaultBadge}</span>
            )}
            {isCurrent && <span className="chip profile-current-chip">{words.currentBadge}</span>}
          </div>
          <div className="profile-card-meta">
            <span className={item.openWindows > 0 ? 'profile-windows live' : 'profile-windows'}>
              {words.windowCount(item.openWindows)}
            </span>
            <span className="profile-scope-note">
              {item.isDefault ? words.agentsNote : words.isolatedNote}
            </span>
          </div>
        </div>
        <div className="profile-card-actions">
          {!isCurrent && (
            <button
              type="button"
              className="secondary"
              data-profile-switch={item.id}
              disabled={isLocked}
              onClick={() => {
                void window.browser.run({ type: 'switch-profile', profileId: item.id })
              }}
            >
              {item.openWindows > 0 ? words.switchAction : common.open}
            </button>
          )}
          <button
            type="button"
            className="secondary profile-edit-btn"
            data-profile-edit={item.id}
            disabled={isLocked}
            onClick={onEdit}
          >
            {PENCIL}
            <span>{common.edit}</span>
          </button>
          {!item.isDefault && (
            <button
              type="button"
              className="icon profile-delete-btn"
              data-profile-delete={item.id}
              aria-label={common.removeNamed(item.name)}
              aria-expanded={isConfirmingDelete}
              title={words.delete}
              disabled={isLocked}
              onClick={() => {
                if (isConfirmingDelete) remove.cancel()
                else onDelete()
              }}
            >
              {TRASH}
            </button>
          )}
        </div>
      </div>

      {isConfirmingDelete && !item.isDefault && (
        <ProfileDeleteConfirm profile={item} remove={remove} />
      )}
    </li>
  )
}
