import { useEffect, useId, useRef, useState } from 'react'
import {
  MAX_PROFILE_NAME_LEN,
  MAX_PROFILES,
  profileColorDisplayLabel,
  type ProfileColor,
  type ProfileSummary,
} from '../../../shared/profiles.ts'
import { PENCIL, PHOTO, PLUS, TRASH, UPLOAD, WARN } from '../../icons.tsx'
import {
  nextProfileColor,
  ProfileAvatar,
  profileColorStyle,
  profileErrorMessage,
} from '../../ProfileAvatar.tsx'
import { ProfileAvatarCropper } from './ProfileAvatarCropper.tsx'
import { ProfileColorPicker } from '../../ProfileColorPicker.tsx'
import { Breadcrumb } from '../Breadcrumb.tsx'
import { useText } from '../../text.ts'

interface Props {
  currentProfile: ProfileSummary
  profiles: ProfileSummary[]
  /** Kept while another screen is open, with what was typed. */
  isShown: boolean
  /** Whether the settings are behind a browser tab, where they stay as they were left. */
  isTabHidden: boolean
}

type AvatarTarget = 'create' | { readonly profileId: string }

const photoButtonOf = (target: AvatarTarget): string =>
  `[data-profile-avatar-trigger="${target === 'create' ? 'create' : 'edit'}"]`

const MAX_UPLOAD_IMAGE_BYTES = 10 * 1024 * 1024
const ACCEPTED_AVATAR_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

async function hasRasterImageSignature(file: File): Promise<boolean> {
  try {
    const header = new Uint8Array(await file.slice(0, 12).arrayBuffer())
    const isPng =
      header.length >= 8 &&
      header[0] === 0x89 &&
      header[1] === 0x50 &&
      header[2] === 0x4e &&
      header[3] === 0x47 &&
      header[4] === 0x0d &&
      header[5] === 0x0a &&
      header[6] === 0x1a &&
      header[7] === 0x0a
    if (isPng) return true
    const isJpeg =
      header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff
    if (isJpeg) return true
    const isGif =
      header.length >= 6 &&
      header[0] === 0x47 &&
      header[1] === 0x49 &&
      header[2] === 0x46 &&
      header[3] === 0x38 &&
      (header[4] === 0x37 || header[4] === 0x39) &&
      header[5] === 0x61
    if (isGif) return true
    const isWebp =
      header.length >= 12 &&
      header[0] === 0x52 &&
      header[1] === 0x49 &&
      header[2] === 0x46 &&
      header[3] === 0x46 &&
      header[8] === 0x57 &&
      header[9] === 0x45 &&
      header[10] === 0x42 &&
      header[11] === 0x50
    return isWebp
  } catch {
    return false
  }
}

function ProfileAvatarField({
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

/** Full profile management screen inside Settings -> Profiles. */
export function ProfilesSection({ currentProfile, profiles, isShown, isTabHidden }: Props) {
  const isShownRef = useRef(isShown)
  isShownRef.current = isShown
  const { common, profiles: words } = useText()
  const { run } = window.browser
  const mountedRef = useRef(true)
  const createInputRef = useRef<HTMLInputElement>(null)
  const editInputRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const fileTargetRef = useRef<AvatarTarget>('create')
  const fileSelectSeqRef = useRef(0)
  const isCreateOpenRef = useRef(false)
  const editingIdRef = useRef<string | null>(null)
  /** Where the focus goes once what is on the screen allows it. */
  const focusNextRef = useRef<string | null>(null)
  const createCardId = useId()
  const createHeadingId = useId()
  const createColorLabelId = useId()
  const editColorLabelId = useId()

  // On-demand create state (collapsed until `+ New profile` is clicked)
  const [isCreateOpen, setIsCreateOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [newColor, setNewColor] = useState<ProfileColor>(() => nextProfileColor(profiles))
  const [newAvatar, setNewAvatar] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const creatingRef = useRef(false)

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [editColor, setEditColor] = useState<ProfileColor>('indigo')
  const [editAvatar, setEditAvatar] = useState<string | null>(null)
  const [editAvatarDirty, setEditAvatarDirty] = useState(false)
  const [savingEdit, setSavingEdit] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)
  const savingEditRef = useRef(false)

  // Circular avatar crop modal state
  const [cropFile, setCropFile] = useState<{ target: AvatarTarget; file: File } | null>(null)
  const [cropSourceUrl, setCropSourceUrl] = useState<string | null>(null)

  // 2-step inline delete confirmation state
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const deletingRef = useRef(false)

  isCreateOpenRef.current = isCreateOpen
  editingIdRef.current = editingId

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (cropFile === null) {
      setCropSourceUrl(null)
      return
    }
    const objectUrl = URL.createObjectURL(cropFile.file)
    setCropSourceUrl(objectUrl)
    return () => {
      URL.revokeObjectURL(objectUrl)
    }
  }, [cropFile])

  useEffect(() => {
    if (editingId !== null && !profiles.some((item) => item.id === editingId)) {
      fileSelectSeqRef.current += 1
      editingIdRef.current = null
      setEditingId(null)
      setEditAvatar(null)
      setEditAvatarDirty(false)
      setEditError(null)
      setCropFile((prev) => (prev !== null && prev.target !== 'create' ? null : prev))
    }
    if (confirmDeleteId !== null && !profiles.some((item) => item.id === confirmDeleteId)) {
      setConfirmDeleteId(null)
      setDeleteError(null)
    }
  }, [confirmDeleteId, editingId, profiles])

  // A crop is a modal of its own: left open behind another screen, it would hold that one still.
  useEffect(() => {
    if (isShown) return
    fileSelectSeqRef.current += 1
    setCropFile(null)
  }, [isShown])

  // Buttons and fields are disabled during a mutation, so the focus comes back once that has ended.
  const hasInFlightMutation = creating || savingEdit || deletingId !== null
  const atLimit = profiles.length >= MAX_PROFILES

  useEffect(() => {
    if (isCreateOpen) createInputRef.current?.focus()
  }, [isCreateOpen])

  useEffect(() => {
    const next = focusNextRef.current
    if (next === null || hasInFlightMutation) return
    focusNextRef.current = null
    document.querySelector<HTMLElement>(next)?.focus()
  })

  // At the limit New stays disabled: the last profile's Edit takes the focus.
  const newOrLast = (): string =>
    atLimit ? `[data-profile-edit="${profiles.at(-1)?.id ?? ''}"]` : '[data-profiles-settings-new]'

  useEffect(() => {
    if (editingId === null) return
    editInputRef.current?.focus()
    editInputRef.current?.select()
  }, [editingId])

  const isTargetActive = (target: AvatarTarget): boolean =>
    target === 'create' ? isCreateOpenRef.current : editingIdRef.current === target.profileId

  const setTargetError = (target: AvatarTarget, message: string | null): void => {
    if (target === 'create') setCreateError(message)
    else setEditError(message)
  }

  const openFilePicker = (target: AvatarTarget): void => {
    if (creatingRef.current || savingEditRef.current || deletingRef.current) return
    fileTargetRef.current = target
    const input = fileInputRef.current
    if (!input) return
    input.value = ''
    input.click()
  }

  const handleSelectedImageFile = (target: AvatarTarget, file: File): void => {
    const seq = ++fileSelectSeqRef.current
    if (!isTargetActive(target)) return
    setTargetError(target, null)
    if (file.size === 0) {
      setTargetError(target, words.invalidImage)
      return
    }
    if (file.size > MAX_UPLOAD_IMAGE_BYTES) {
      setTargetError(target, words.imageTooLarge)
      return
    }
    if (file.type !== '' && !ACCEPTED_AVATAR_MIME_TYPES.has(file.type)) {
      setTargetError(target, words.invalidImage)
      return
    }
    void hasRasterImageSignature(file).then((valid) => {
      if (!mountedRef.current || fileSelectSeqRef.current !== seq || !isTargetActive(target)) {
        return
      }
      // Picked or read after the person went to another screen: no crop opens behind it.
      if (!isShownRef.current) return
      if (!valid) {
        setTargetError(target, words.invalidImage)
        return
      }
      setCropFile({ target, file })
    })
  }

  const closeCreateSilently = (): void => {
    fileSelectSeqRef.current += 1
    isCreateOpenRef.current = false
    setIsCreateOpen(false)
    setNewName('')
    setNewAvatar(null)
    setCreateError(null)
    setCropFile((prev) => (prev?.target === 'create' ? null : prev))
  }

  const beginCreate = (): void => {
    if (atLimit || creatingRef.current || savingEditRef.current || deletingRef.current) return
    fileSelectSeqRef.current += 1
    editingIdRef.current = null
    isCreateOpenRef.current = true
    setEditingId(null)
    setEditAvatar(null)
    setEditAvatarDirty(false)
    setEditError(null)
    setConfirmDeleteId(null)
    setDeleteError(null)
    setNewName('')
    setNewColor(nextProfileColor(profiles))
    setNewAvatar(null)
    setCreateError(null)
    setCropFile(null)
    setIsCreateOpen(true)
  }

  const cancelCreate = (): void => {
    if (creatingRef.current) return
    fileSelectSeqRef.current += 1
    isCreateOpenRef.current = false
    focusNextRef.current = newOrLast()
    setIsCreateOpen(false)
    setNewName('')
    setNewAvatar(null)
    setCreateError(null)
    setCropFile((prev) => (prev?.target === 'create' ? null : prev))
  }

  const beginEdit = (item: ProfileSummary): void => {
    if (creatingRef.current || deletingRef.current || savingEditRef.current) return
    closeCreateSilently()
    editingIdRef.current = item.id
    setConfirmDeleteId(null)
    setDeleteError(null)
    setEditingId(item.id)
    setEditName(item.name)
    setEditColor(item.color)
    setEditAvatar(item.avatar ?? null)
    setEditAvatarDirty(false)
    setEditError(null)
    setCropFile(null)
  }

  const cancelEdit = (): void => {
    if (creatingRef.current || savingEditRef.current || deletingRef.current) return
    fileSelectSeqRef.current += 1
    if (editingIdRef.current !== null) {
      focusNextRef.current = `[data-profile-edit="${editingIdRef.current}"]`
    }
    editingIdRef.current = null
    setEditingId(null)
    setEditAvatar(null)
    setEditAvatarDirty(false)
    setEditError(null)
    setCropFile((prev) => (prev !== null && prev.target !== 'create' ? null : prev))
  }

  const commitEdit = (profileId: string): void => {
    if (creatingRef.current || savingEditRef.current || deletingRef.current) return
    const trimmed = editName.trim()
    if (trimmed === '') {
      setEditError(words.errorNameRequired)
      editInputRef.current?.focus()
      return
    }
    savingEditRef.current = true
    setSavingEdit(true)
    setEditError(null)
    void run({
      type: 'update-profile',
      profileId,
      name: trimmed,
      color: editColor,
      ...(editAvatarDirty ? { avatar: editAvatar } : {}),
    })
      .then(() => {
        if (!mountedRef.current) return
        fileSelectSeqRef.current += 1
        editingIdRef.current = null
        focusNextRef.current = `[data-profile-edit="${profileId}"]`
        setEditingId(null)
        setEditAvatar(null)
        setEditAvatarDirty(false)
      })
      .catch((err: unknown) => {
        if (!mountedRef.current) return
        focusNextRef.current = '[data-profile-edit-name]'
        setEditError(profileErrorMessage(err, words.errorUpdateFailed, words))
      })
      .finally(() => {
        savingEditRef.current = false
        if (mountedRef.current) setSavingEdit(false)
      })
  }

  const beginDelete = (profileId: string): void => {
    if (creatingRef.current || deletingRef.current || savingEditRef.current) return
    closeCreateSilently()
    editingIdRef.current = null
    setEditingId(null)
    setEditAvatar(null)
    setEditAvatarDirty(false)
    setEditError(null)
    setConfirmDeleteId(profileId)
    setDeleteError(null)
    setCropFile(null)
  }

  const cancelDelete = (): void => {
    if (creatingRef.current || deletingRef.current || savingEditRef.current) return
    if (confirmDeleteId !== null) {
      focusNextRef.current = `[data-profile-delete="${confirmDeleteId}"]`
    }
    setConfirmDeleteId(null)
    setDeleteError(null)
  }

  const confirmDelete = (profileId: string): void => {
    if (creatingRef.current || deletingRef.current || savingEditRef.current) return
    deletingRef.current = true
    setDeletingId(profileId)
    setDeleteError(null)
    // The profile that takes its place in the list, or else the one before.
    const at = profiles.findIndex((item) => item.id === profileId)
    const neighbour = profiles[at + 1] ?? profiles[at - 1]
    void run({ type: 'delete-profile', profileId })
      .then(() => {
        if (!mountedRef.current) return
        focusNextRef.current = `[data-profile-edit="${neighbour?.id ?? ''}"]`
        setConfirmDeleteId(null)
      })
      .catch((err: unknown) => {
        if (!mountedRef.current) return
        focusNextRef.current = `[data-profile-delete-confirm-btn="${profileId}"]`
        setDeleteError(profileErrorMessage(err, words.errorDeleteFailed, words))
      })
      .finally(() => {
        deletingRef.current = false
        if (mountedRef.current) setDeletingId(null)
      })
  }

  const commitCreate = (): void => {
    if (creatingRef.current || savingEditRef.current || deletingRef.current) return
    const trimmed = newName.trim()
    if (trimmed === '') {
      setCreateError(words.errorNameRequired)
      createInputRef.current?.focus()
      return
    }
    if (atLimit) {
      setCreateError(words.limitReached(MAX_PROFILES))
      return
    }
    creatingRef.current = true
    setCreating(true)
    setCreateError(null)
    void run({
      type: 'create-profile',
      name: trimmed,
      color: newColor,
      ...(newAvatar !== null ? { avatar: newAvatar } : {}),
    })
      .then(() => {
        if (!mountedRef.current) return
        fileSelectSeqRef.current += 1
        isCreateOpenRef.current = false
        // With this one the list may be full, and New disabled.
        focusNextRef.current =
          profiles.length + 1 >= MAX_PROFILES
            ? '.profiles-settings-list li:last-child [data-profile-edit]'
            : '[data-profiles-settings-new]'
        setIsCreateOpen(false)
        setNewName('')
        setNewAvatar(null)
        setCreateError(null)
        setNewColor(nextProfileColor([...profiles, { color: newColor }]))
      })
      .catch((err: unknown) => {
        if (!mountedRef.current) return
        focusNextRef.current = '[data-profiles-settings-name-input]'
        setCreateError(profileErrorMessage(err, words.errorCreateFailed, words))
      })
      .finally(() => {
        creatingRef.current = false
        if (mountedRef.current) setCreating(false)
      })
  }

  const edited = profiles.find((item) => item.id === editingId)

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="profile-avatar-file-input"
        data-profile-avatar-file-input=""
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          if (file !== undefined) {
            handleSelectedImageFile(fileTargetRef.current, file)
          }
          event.currentTarget.value = ''
        }}
      />

      {edited ? (
        <>
          <Breadcrumb parent={common.profiles} path={[edited.name]} onBack={cancelEdit} />
          <header>
            <h1>{edited.name}</h1>
            <p>{words.editIntro}</p>
          </header>
          <form
            className="card profile-inline-edit"
            data-profile-edit-form={edited.id}
            onSubmit={(event) => {
              event.preventDefault()
              commitEdit(edited.id)
            }}
          >
            <ProfileAvatarField
              name={editName.trim() || edited.name}
              color={editColor}
              avatar={editAvatar}
              disabled={savingEdit}
              testPrefix="edit"
              onPickClick={() => {
                openFilePicker({ profileId: edited.id })
              }}
              onDropFile={(file) => {
                handleSelectedImageFile({ profileId: edited.id }, file)
              }}
              onRemove={() => {
                fileSelectSeqRef.current += 1
                setEditAvatar(null)
                setEditAvatarDirty(true)
                if (editError !== null) setEditError(null)
              }}
            />
            <div className="profile-inline-fields">
              <label className="profile-settings-field">
                <span>{words.nameLabel}</span>
                <input
                  ref={editInputRef}
                  type="text"
                  data-profile-edit-name=""
                  maxLength={MAX_PROFILE_NAME_LEN}
                  spellCheck={false}
                  disabled={savingEdit}
                  value={editName}
                  onChange={(event) => {
                    setEditName(event.target.value)
                    if (editError !== null) setEditError(null)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                      event.preventDefault()
                      cancelEdit()
                    }
                  }}
                />
              </label>
              <div className="profile-settings-field">
                <span id={editColorLabelId}>{words.colorLabel}</span>
                <ProfileColorPicker
                  value={editColor}
                  onChange={setEditColor}
                  disabled={savingEdit}
                  labelledBy={editColorLabelId}
                />
              </div>
            </div>
            {editError !== null && (
              <p className="profiles-error" role="alert">
                {editError}
              </p>
            )}
            <div className="profile-inline-actions">
              <button
                type="button"
                className="secondary"
                disabled={savingEdit}
                onClick={cancelEdit}
              >
                {common.cancel}
              </button>
              <button
                type="submit"
                className="primary"
                data-profile-edit-save=""
                disabled={savingEdit || editName.trim() === ''}
              >
                {savingEdit ? words.saving : words.save}
              </button>
            </div>
          </form>
        </>
      ) : (
        <>
          <header className="profiles-settings-header">
            <h1>{common.profiles}</h1>
            <p>{words.intro}</p>
            <button
              type="button"
              className="primary profiles-header-new"
              data-profiles-settings-new=""
              aria-expanded={isCreateOpen}
              aria-controls={isCreateOpen ? createCardId : undefined}
              disabled={(atLimit && !isCreateOpen) || hasInFlightMutation}
              title={atLimit ? words.limitReached(MAX_PROFILES) : words.newProfile}
              onClick={() => {
                if (isCreateOpen) cancelCreate()
                else beginCreate()
              }}
              onKeyDown={(event) => {
                if (
                  !isCreateOpen ||
                  event.key !== 'Escape' ||
                  event.defaultPrevented ||
                  event.altKey ||
                  event.ctrlKey ||
                  event.metaKey
                ) {
                  return
                }
                event.preventDefault()
                cancelCreate()
              }}
            >
              {PLUS}
              <span>{words.newProfile}</span>
            </button>
          </header>

          {isCreateOpen && (
            <section
              id={createCardId}
              className="card profile-create-card"
              aria-labelledby={createHeadingId}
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
                cancelCreate()
              }}
            >
              <div className="profile-create-head">
                <h2 id={createHeadingId}>{words.newProfile}</h2>
                <p>{atLimit ? words.limitReached(MAX_PROFILES) : words.newProfileHint}</p>
              </div>
              <form
                className="profile-create-settings-form"
                data-profiles-settings-create-form=""
                onSubmit={(event) => {
                  event.preventDefault()
                  commitCreate()
                }}
              >
                <ProfileAvatarField
                  name={newName.trim() || words.newProfile}
                  color={newColor}
                  avatar={newAvatar}
                  disabled={creating || atLimit}
                  testPrefix="create"
                  onPickClick={() => {
                    openFilePicker('create')
                  }}
                  onDropFile={(file) => {
                    handleSelectedImageFile('create', file)
                  }}
                  onRemove={() => {
                    fileSelectSeqRef.current += 1
                    setNewAvatar(null)
                    if (createError !== null) setCreateError(null)
                  }}
                />
                <div className="profile-inline-fields">
                  <label className="profile-settings-field">
                    <span>{words.nameLabel}</span>
                    <input
                      ref={createInputRef}
                      type="text"
                      data-profiles-settings-name-input=""
                      maxLength={MAX_PROFILE_NAME_LEN}
                      placeholder={words.namePlaceholder}
                      spellCheck={false}
                      disabled={creating || atLimit}
                      value={newName}
                      onChange={(event) => {
                        setNewName(event.target.value)
                        if (createError !== null) setCreateError(null)
                      }}
                    />
                  </label>
                  <div className="profile-settings-field">
                    <span id={createColorLabelId}>{words.colorLabel}</span>
                    <ProfileColorPicker
                      value={newColor}
                      onChange={setNewColor}
                      disabled={creating || atLimit}
                      labelledBy={createColorLabelId}
                    />
                  </div>
                </div>
                {createError !== null && (
                  <p className="profiles-error" role="alert">
                    {createError}
                  </p>
                )}
                <div className="profile-inline-actions">
                  <button
                    type="button"
                    className="secondary"
                    data-profiles-settings-create-cancel=""
                    disabled={creating}
                    onClick={cancelCreate}
                  >
                    {common.cancel}
                  </button>
                  <button
                    type="submit"
                    className="primary"
                    data-profiles-settings-create-submit=""
                    disabled={creating || atLimit || newName.trim() === ''}
                  >
                    {creating ? words.creating : words.createProfile}
                  </button>
                </div>
              </form>
            </section>
          )}

          <ul className="card profiles-settings-list" aria-label={common.profiles}>
            {profiles.map((item) => {
              const isCurrent = item.id === currentProfile.id
              const isConfirmingDelete = confirmDeleteId === item.id
              const isDeleting = deletingId === item.id
              const colorName = profileColorDisplayLabel(item.color, words.colors)

              return (
                <li
                  key={item.id}
                  className={isCurrent ? 'profile-card current' : 'profile-card'}
                  data-profile-card={item.id}
                  data-profile-color={item.color}
                  style={profileColorStyle(item.color)}
                  onKeyDown={(event) => {
                    if (event.key !== 'Escape' || !isConfirmingDelete) return
                    event.preventDefault()
                    cancelDelete()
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
                        {isCurrent && (
                          <span className="chip profile-current-chip">{words.currentBadge}</span>
                        )}
                      </div>
                      <div className="profile-card-meta">
                        <span
                          className={
                            item.openWindows > 0 ? 'profile-windows live' : 'profile-windows'
                          }
                        >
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
                          disabled={hasInFlightMutation}
                          onClick={() => {
                            void run({ type: 'switch-profile', profileId: item.id })
                          }}
                        >
                          {item.openWindows > 0 ? words.switchAction : common.open}
                        </button>
                      )}
                      <button
                        type="button"
                        className="secondary profile-edit-btn"
                        data-profile-edit={item.id}
                        disabled={hasInFlightMutation}
                        onClick={() => {
                          beginEdit(item)
                        }}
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
                          disabled={hasInFlightMutation}
                          onClick={() => {
                            if (isConfirmingDelete) cancelDelete()
                            else beginDelete(item.id)
                          }}
                        >
                          {TRASH}
                        </button>
                      )}
                    </div>
                  </div>

                  {isConfirmingDelete && !item.isDefault && (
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
                        {deleteError !== null && (
                          <p className="profiles-error" role="alert">
                            {deleteError}
                          </p>
                        )}
                      </div>
                      <div className="profile-delete-actions">
                        <button
                          type="button"
                          className="secondary"
                          autoFocus
                          disabled={isDeleting}
                          onClick={cancelDelete}
                        >
                          {common.cancel}
                        </button>
                        <button
                          type="button"
                          className="destructive profile-delete-confirm-btn"
                          data-profile-delete-confirm-btn={item.id}
                          disabled={isDeleting}
                          onClick={() => {
                            confirmDelete(item.id)
                          }}
                        >
                          {isDeleting ? words.deleting : words.deleteConfirmAction}
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </>
      )}

      {cropFile !== null && cropSourceUrl !== null && (
        <ProfileAvatarCropper
          isHidden={isTabHidden}
          sourceUrl={cropSourceUrl}
          color={cropFile.target === 'create' ? newColor : editColor}
          onChangePhoto={() => {
            openFilePicker(cropFile.target)
          }}
          onCancel={() => {
            fileSelectSeqRef.current += 1
            focusNextRef.current = photoButtonOf(cropFile.target)
            setCropFile(null)
          }}
          onApply={(dataUrl) => {
            fileSelectSeqRef.current += 1
            focusNextRef.current = photoButtonOf(cropFile.target)
            if (cropFile.target === 'create') {
              if (isCreateOpenRef.current) {
                setNewAvatar(dataUrl)
                setCreateError(null)
              }
            } else if (editingIdRef.current === cropFile.target.profileId) {
              setEditAvatar(dataUrl)
              setEditAvatarDirty(true)
              setEditError(null)
            }
            setCropFile(null)
          }}
        />
      )}
    </>
  )
}
