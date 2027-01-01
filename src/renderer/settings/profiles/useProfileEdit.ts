import { useEffect, useRef, useState } from 'react'
import type { ProfileColor, ProfileSummary } from '../../../shared/profiles.ts'
import { profileErrorMessage } from '../../ProfileAvatar.tsx'
import { useText } from '../../text.ts'
import { useMounted } from '../../useMounted.ts'
import type { AvatarPicker, AvatarTarget } from './useAvatarPicker.ts'
import type { ProfileMutations } from './useProfileMutations.ts'

/** The profile on the edit screen, and what was changed in it. */
export function useProfileEdit(
  profiles: ProfileSummary[],
  picker: AvatarPicker,
  { runningRef, focusNextRef, isBusy }: ProfileMutations,
) {
  const { profiles: words } = useText()
  const isMounted = useMounted()
  const inputRef = useRef<HTMLInputElement>(null)
  const idRef = useRef<string | null>(null)
  const [id, setId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [color, setColor] = useState<ProfileColor>('indigo')
  const [avatar, setAvatar] = useState<string | null>(null)
  const [isAvatarDirty, setAvatarDirty] = useState(false)
  const [isSaving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  idRef.current = id

  /** Leaves the edit screen, with what was changed and not saved. */
  const reset = (): void => {
    idRef.current = null
    setId(null)
    setAvatar(null)
    setAvatarDirty(false)
    setError(null)
  }

  // The profile can be removed from elsewhere, another window among others.
  useEffect(() => {
    if (id === null || profiles.some((item) => item.id === id)) return
    picker.forget()
    reset()
    picker.drop('edit')
  }, [id, profiles])

  useEffect(() => {
    if (id === null) return
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [id])

  const open = (item: ProfileSummary): void => {
    idRef.current = item.id
    setId(item.id)
    setName(item.name)
    setColor(item.color)
    setAvatar(item.avatar ?? null)
    setAvatarDirty(false)
    setError(null)
  }

  const cancel = (): void => {
    if (isBusy()) return
    picker.forget()
    if (idRef.current !== null) {
      focusNextRef.current = `[data-profile-edit="${idRef.current}"]`
    }
    reset()
    picker.drop('edit')
  }

  const commit = (profileId: string): void => {
    if (isBusy()) return
    const trimmed = name.trim()
    if (trimmed === '') {
      setError(words.errorNameRequired)
      inputRef.current?.focus()
      return
    }
    runningRef.current = 'edit'
    setSaving(true)
    setError(null)
    void window.browser
      .run({
        type: 'update-profile',
        profileId,
        name: trimmed,
        color,
        ...(isAvatarDirty ? { avatar } : {}),
      })
      .then(() => {
        if (!isMounted.current) return
        picker.forget()
        idRef.current = null
        focusNextRef.current = `[data-profile-edit="${profileId}"]`
        setId(null)
        setAvatar(null)
        setAvatarDirty(false)
      })
      .catch((err: unknown) => {
        if (!isMounted.current) return
        focusNextRef.current = '[data-profile-edit-name]'
        setError(profileErrorMessage(err, words.errorUpdateFailed, words))
      })
      .finally(() => {
        runningRef.current = null
        if (isMounted.current) setSaving(false)
      })
  }

  const avatarTargetOf = (profileId: string): AvatarTarget => ({
    kind: 'edit',
    isActive: () => idRef.current === profileId,
    setError,
    apply: (dataUrl) => {
      if (idRef.current !== profileId) return
      setAvatar(dataUrl)
      setAvatarDirty(true)
      setError(null)
    },
  })

  return {
    id,
    isSaving,
    name,
    color,
    avatar,
    error,
    inputRef,
    avatarTargetOf,
    changeName: (value: string): void => {
      setName(value)
      if (error !== null) setError(null)
    },
    setColor,
    removeAvatar: (): void => {
      picker.forget()
      setAvatar(null)
      setAvatarDirty(true)
      if (error !== null) setError(null)
    },
    open,
    reset,
    cancel,
    commit,
  }
}
