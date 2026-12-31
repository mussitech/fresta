import { useEffect, useId, useRef, useState } from 'react'
import {
  MAX_PROFILE_NAME_LEN,
  MAX_PROFILES,
  type ProfileColor,
  type ProfileSummary,
} from '../shared/profiles.ts'
import { PENCIL, PLUS, TRASH, WARN } from './icons.tsx'
import { nextProfileColor, ProfileAvatar, profileErrorMessage } from './ProfileAvatar.tsx'
import { ProfileColorPicker } from './ProfileColorPicker.tsx'
import { useText } from './text.ts'

interface Props {
  currentProfile: ProfileSummary
  profiles: ProfileSummary[]
}

/** Full profile management screen inside Settings -> Profiles. */
export function ProfilesSection({ currentProfile, profiles }: Props) {
  const { common, profiles: words } = useText()
  const { run } = window.browser
  const mountedRef = useRef(true)
  const newButtonRef = useRef<HTMLButtonElement>(null)
  const createInputRef = useRef<HTMLInputElement>(null)
  const editInputRef = useRef<HTMLInputElement>(null)
  const returnFocusToNewRef = useRef(false)
  const createCardId = useId()
  const createHeadingId = useId()
  const createColorLabelId = useId()
  const editColorLabelId = useId()

  // On-demand create state (collapsed until `+ New profile` is clicked)
  const [isCreateOpen, setIsCreateOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [newColor, setNewColor] = useState<ProfileColor>(() => nextProfileColor(profiles))
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const creatingRef = useRef(false)

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [editColor, setEditColor] = useState<ProfileColor>('indigo')
  const [savingEdit, setSavingEdit] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)
  const savingEditRef = useRef(false)

  // 2-step inline delete confirmation state
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const deletingRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (editingId !== null && !profiles.some((item) => item.id === editingId)) {
      setEditingId(null)
      setEditError(null)
    }
    if (confirmDeleteId !== null && !profiles.some((item) => item.id === confirmDeleteId)) {
      setConfirmDeleteId(null)
      setDeleteError(null)
    }
  }, [confirmDeleteId, editingId, profiles])

  useEffect(() => {
    if (isCreateOpen) {
      createInputRef.current?.focus()
      return
    }
    if (returnFocusToNewRef.current) {
      returnFocusToNewRef.current = false
      newButtonRef.current?.focus()
    }
  }, [isCreateOpen])

  useEffect(() => {
    if (editingId === null) return
    editInputRef.current?.focus()
    editInputRef.current?.select()
  }, [editingId])

  const atLimit = profiles.length >= MAX_PROFILES
  const hasInFlightMutation = creating || savingEdit || deletingId !== null

  const closeCreateSilently = (): void => {
    returnFocusToNewRef.current = false
    setIsCreateOpen(false)
    setNewName('')
    setCreateError(null)
  }

  const beginCreate = (): void => {
    if (atLimit || creatingRef.current || savingEditRef.current || deletingRef.current) return
    returnFocusToNewRef.current = false
    setEditingId(null)
    setEditError(null)
    setConfirmDeleteId(null)
    setDeleteError(null)
    setNewName('')
    setNewColor(nextProfileColor(profiles))
    setCreateError(null)
    setIsCreateOpen(true)
  }

  const cancelCreate = (): void => {
    if (creatingRef.current) return
    returnFocusToNewRef.current = true
    setIsCreateOpen(false)
    setNewName('')
    setCreateError(null)
  }

  const beginEdit = (item: ProfileSummary): void => {
    if (creatingRef.current || deletingRef.current || savingEditRef.current) return
    closeCreateSilently()
    setConfirmDeleteId(null)
    setDeleteError(null)
    setEditingId(item.id)
    setEditName(item.name)
    setEditColor(item.color)
    setEditError(null)
  }

  const cancelEdit = (): void => {
    if (creatingRef.current || savingEditRef.current || deletingRef.current) return
    setEditingId(null)
    setEditError(null)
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
    void run({ type: 'update-profile', profileId, name: trimmed, color: editColor })
      .then(() => {
        if (!mountedRef.current) return
        setEditingId(null)
      })
      .catch((err: unknown) => {
        if (!mountedRef.current) return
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
    setEditingId(null)
    setEditError(null)
    setConfirmDeleteId(profileId)
    setDeleteError(null)
  }

  const cancelDelete = (): void => {
    if (creatingRef.current || deletingRef.current || savingEditRef.current) return
    setConfirmDeleteId(null)
    setDeleteError(null)
  }

  const confirmDelete = (profileId: string): void => {
    if (creatingRef.current || deletingRef.current || savingEditRef.current) return
    deletingRef.current = true
    setDeletingId(profileId)
    setDeleteError(null)
    void run({ type: 'delete-profile', profileId })
      .then(() => {
        if (!mountedRef.current) return
        setConfirmDeleteId(null)
      })
      .catch((err: unknown) => {
        if (!mountedRef.current) return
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
    void run({ type: 'create-profile', name: trimmed, color: newColor })
      .then(() => {
        if (!mountedRef.current) return
        returnFocusToNewRef.current = false
        setIsCreateOpen(false)
        setNewName('')
        setCreateError(null)
        setNewColor(nextProfileColor([...profiles, { color: newColor }]))
      })
      .catch((err: unknown) => {
        if (!mountedRef.current) return
        setCreateError(profileErrorMessage(err, words.errorCreateFailed, words))
      })
      .finally(() => {
        creatingRef.current = false
        if (mountedRef.current) setCreating(false)
      })
  }

  return (
    <>
      <header className="profiles-settings-header">
        <h1>{common.profiles}</h1>
        <p>{words.intro}</p>
        <button
          ref={newButtonRef}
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
          const isEditing = editingId === item.id
          const isConfirmingDelete = confirmDeleteId === item.id
          const isDeleting = deletingId === item.id
          const colorName = words.colors[item.color]

          return (
            <li
              key={item.id}
              className={isCurrent ? 'profile-card current' : 'profile-card'}
              data-profile-card={item.id}
              data-profile-color={item.color}
            >
              <div className="profile-card-main">
                <ProfileAvatar profile={item} size="lg" />
                <div className="profile-card-body">
                  <div className="profile-card-title">
                    <span className="profile-card-name label" title={item.name}>
                      {item.name}
                    </span>
                    <span className="profile-color-pill" data-profile-color={item.color}>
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
                      className={item.openWindows > 0 ? 'profile-windows live' : 'profile-windows'}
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
                      disabled={isDeleting}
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
                    aria-expanded={isEditing}
                    disabled={hasInFlightMutation}
                    onClick={() => {
                      if (isEditing) cancelEdit()
                      else beginEdit(item)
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

              {isEditing && (
                <form
                  className="profile-inline-edit"
                  data-profile-edit-form={item.id}
                  onSubmit={(event) => {
                    event.preventDefault()
                    commitEdit(item.id)
                  }}
                >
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
                          if (event.key === 'Escape') {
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
              )}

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
  )
}
