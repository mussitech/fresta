import type { ProfileSummary } from '../../../shared/profiles.ts'
import { WARN } from '../../icons.tsx'
import { useText } from '../../text.ts'
import type { useProfileDelete } from './useProfileDelete.ts'

interface Props {
  profile: ProfileSummary
  remove: ReturnType<typeof useProfileDelete>
}

/** The second step of deleting, inside the profile's own row. */
export function ProfileDeleteConfirm({ profile: item, remove }: Props) {
  const { common, profiles: words } = useText()
  const isDeleting = remove.deletingId === item.id
  return (
    <div
      className="profile-delete-confirm"
      role="alertdialog"
      aria-label={words.deleteConfirmTitle(item.name)}
      data-profile-delete-confirm={item.id}
    >
      <span className="profile-delete-warn" aria-hidden="true">
        {WARN}
      </span>
      <div className="profile-delete-copy">
        <strong>{words.deleteConfirmTitle(item.name)}</strong>
        <p>{words.deleteConfirmBody}</p>
        {remove.error !== null && (
          <p className="profiles-error" role="alert">
            {remove.error}
          </p>
        )}
      </div>
      <div className="profile-delete-actions">
        <button
          type="button"
          className="secondary"
          autoFocus
          disabled={isDeleting}
          onClick={remove.cancel}
        >
          {common.cancel}
        </button>
        <button
          type="button"
          className="destructive profile-delete-confirm-btn"
          data-profile-delete-confirm-btn={item.id}
          disabled={isDeleting}
          onClick={() => {
            remove.confirm(item.id)
          }}
        >
          {isDeleting ? words.deleting : words.deleteConfirmAction}
        </button>
      </div>
    </div>
  )
}
