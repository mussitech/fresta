import { useEffect, useState } from 'react'
import type { ProfileSummary } from '../../../shared/profiles.ts'
import { profileErrorMessage } from '../../ProfileAvatar.tsx'
import { useText } from '../../text.ts'
import { useMounted } from '../../useMounted.ts'
import type { ProfileMutations } from './useProfileMutations.ts'

/** The two steps of deleting a profile: the question, and the deletion. */
export function useProfileDelete(
  profiles: ProfileSummary[],
  { runningRef, focusNextRef, isBusy }: ProfileMutations,
) {
  const { profiles: words } = useText()
  const isMounted = useMounted()
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const ask = (profileId: string): void => {
    setConfirmId(profileId)
    setError(null)
  }

  const reset = (): void => {
    setConfirmId(null)
    setError(null)
  }

  useEffect(() => {
    if (confirmId !== null && !profiles.some((item) => item.id === confirmId)) reset()
  }, [confirmId, profiles])

  const cancel = (): void => {
    if (isBusy()) return
    if (confirmId !== null) {
      focusNextRef.current = `[data-profile-delete="${confirmId}"]`
    }
    reset()
  }

  const confirm = (profileId: string): void => {
    if (isBusy()) return
    runningRef.current = 'delete'
    setDeletingId(profileId)
    setError(null)
    // The profile that takes its place in the list, or else the one before.
    const at = profiles.findIndex((item) => item.id === profileId)
    const neighbour = profiles[at + 1] ?? profiles[at - 1]
    void window.browser
      .run({ type: 'delete-profile', profileId })
      .then(() => {
        if (!isMounted.current) return
        focusNextRef.current = `[data-profile-edit="${neighbour?.id ?? ''}"]`
        setConfirmId(null)
      })
      .catch((err: unknown) => {
        if (!isMounted.current) return
        focusNextRef.current = `[data-profile-delete-confirm-btn="${profileId}"]`
        setError(profileErrorMessage(err, words.errorDeleteFailed, words))
      })
      .finally(() => {
        runningRef.current = null
        if (isMounted.current) setDeletingId(null)
      })
  }

  return { confirmId, deletingId, error, ask, reset, cancel, confirm }
}
