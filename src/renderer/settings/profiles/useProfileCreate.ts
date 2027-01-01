import { useEffect, useRef, useState } from 'react'
import { MAX_PROFILES, type ProfileColor, type ProfileSummary } from '../../../shared/profiles.ts'
import { nextProfileColor, profileErrorMessage } from '../../ProfileAvatar.tsx'
import { useText } from '../../text.ts'
import { useMounted } from '../../useMounted.ts'
import type { AvatarPicker, AvatarTarget } from './useAvatarPicker.ts'
import type { ProfileMutations } from './useProfileMutations.ts'

/** The new profile card: closed until asked for, and what is typed in it. */
export function useProfileCreate(
  profiles: ProfileSummary[],
  picker: AvatarPicker,
  { runningRef, focusNextRef, isBusy }: ProfileMutations,
) {
  const { profiles: words } = useText()
  const isMounted = useMounted()
  const inputRef = useRef<HTMLInputElement>(null)
  const isOpenRef = useRef(false)
  const [isOpen, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [color, setColor] = useState<ProfileColor>(() => nextProfileColor(profiles))
  const [avatar, setAvatar] = useState<string | null>(null)
  const [isCreating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const atLimit = profiles.length >= MAX_PROFILES
  isOpenRef.current = isOpen

  useEffect(() => {
    if (isOpen) inputRef.current?.focus()
  }, [isOpen])

  const open = (): void => {
    isOpenRef.current = true
    setName('')
    setColor(nextProfileColor(profiles))
    setAvatar(null)
    setError(null)
    setOpen(true)
  }

  const close = (): void => {
    picker.forget()
    isOpenRef.current = false
    setOpen(false)
    setName('')
    setAvatar(null)
    setError(null)
    picker.drop('create')
  }

  const cancel = (): void => {
    if (runningRef.current === 'create') return
    // At the limit New stays disabled: the last profile's Edit takes the focus.
    focusNextRef.current = atLimit
      ? `[data-profile-edit="${profiles.at(-1)?.id ?? ''}"]`
      : '[data-profiles-settings-new]'
    close()
  }

  const commit = (): void => {
    if (isBusy()) return
    const trimmed = name.trim()
    if (trimmed === '') {
      setError(words.errorNameRequired)
      inputRef.current?.focus()
      return
    }
    if (atLimit) {
      setError(words.limitReached(MAX_PROFILES))
      return
    }
    runningRef.current = 'create'
    setCreating(true)
    setError(null)
    void window.browser
      .run({
        type: 'create-profile',
        name: trimmed,
        color,
        ...(avatar !== null ? { avatar } : {}),
      })
      .then(() => {
        if (!isMounted.current) return
        picker.forget()
        isOpenRef.current = false
        // With this one the list may be full, and New disabled.
        focusNextRef.current =
          profiles.length + 1 >= MAX_PROFILES
            ? '.profiles-settings-list li:last-child [data-profile-edit]'
            : '[data-profiles-settings-new]'
        setOpen(false)
        setName('')
        setAvatar(null)
        setError(null)
        setColor(nextProfileColor([...profiles, { color }]))
      })
      .catch((err: unknown) => {
        if (!isMounted.current) return
        focusNextRef.current = '[data-profiles-settings-name-input]'
        setError(profileErrorMessage(err, words.errorCreateFailed, words))
      })
      .finally(() => {
        runningRef.current = null
        if (isMounted.current) setCreating(false)
      })
  }

  const avatarTarget: AvatarTarget = {
    kind: 'create',
    isActive: () => isOpenRef.current,
    setError,
    apply: (dataUrl) => {
      if (!isOpenRef.current) return
      setAvatar(dataUrl)
      setError(null)
    },
  }

  return {
    isOpen,
    isCreating,
    atLimit,
    name,
    color,
    avatar,
    error,
    inputRef,
    avatarTarget,
    changeName: (value: string): void => {
      setName(value)
      if (error !== null) setError(null)
    },
    setColor,
    removeAvatar: (): void => {
      picker.forget()
      setAvatar(null)
      if (error !== null) setError(null)
    },
    open,
    close,
    cancel,
    commit,
  }
}
