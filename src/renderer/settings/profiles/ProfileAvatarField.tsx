import { useState } from 'react'
import type { ProfileColor } from '../../../shared/profiles.ts'
import { PHOTO, UPLOAD } from '../../icons.tsx'
import { ProfileAvatar } from '../../ProfileAvatar.tsx'
import { useText } from '../../text.ts'

export function ProfileAvatarField({
  name,
  color,
  avatar,
  disabled,
  testPrefix,
  onPickClick,
  onDropFile,
  onRemove,
}: {
  name: string
  color: ProfileColor
  avatar: string | null
  disabled: boolean
  testPrefix: 'create' | 'edit'
  onPickClick: () => void
  onDropFile: (file: File) => void
  onRemove: () => void
}) {
  const { profiles: words } = useText()
  const [dragOver, setDragOver] = useState(false)
  const hasAvatar = avatar !== null
  const uploadLabel = hasAvatar ? words.changeAvatar : words.uploadAvatar

  return (
    <div className="profile-settings-field profile-avatar-field">
      <span>{words.avatarLabel}</span>
      <div className="profile-avatar-editor">
        <button
          type="button"
          className={dragOver ? 'profile-avatar-trigger drag-over' : 'profile-avatar-trigger'}
          data-profile-avatar-trigger={testPrefix}
          aria-label={uploadLabel}
          title={uploadLabel}
          disabled={disabled}
          onClick={onPickClick}
          onDragEnter={(event) => {
            if (disabled) return
            event.preventDefault()
            setDragOver(true)
          }}
          onDragOver={(event) => {
            if (disabled) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'copy'
            if (!dragOver) setDragOver(true)
          }}
          onDragLeave={(event) => {
            if (
              event.relatedTarget instanceof Node &&
              event.currentTarget.contains(event.relatedTarget)
            ) {
              return
            }
            setDragOver(false)
          }}
          onDrop={(event) => {
            event.preventDefault()
            setDragOver(false)
            if (disabled) return
            const file = event.dataTransfer.files[0]
            if (file !== undefined) onDropFile(file)
          }}
        >
          <ProfileAvatar profile={{ name, color }} avatar={avatar} size="lg" />
          <span className="profile-avatar-badge" aria-hidden="true">
            {PHOTO}
          </span>
        </button>
        <div className="profile-avatar-actions">
          <button
            type="button"
            className="secondary profile-avatar-upload-btn"
            data-profile-avatar-upload={testPrefix}
            disabled={disabled}
            onClick={onPickClick}
          >
            {UPLOAD}
            <span>{uploadLabel}</span>
          </button>
          {hasAvatar && (
            <button
              type="button"
              className="secondary profile-avatar-remove-btn"
              data-profile-avatar-remove={testPrefix}
              disabled={disabled}
              onClick={onRemove}
            >
              {words.removeAvatar}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
