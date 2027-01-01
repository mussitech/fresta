import { useRef } from 'react'

/** One change to the profiles at a time, and where the focus goes when it ends. */
export function useProfileMutations() {
  const runningRef = useRef<'create' | 'edit' | 'delete' | null>(null)
  /** Where the focus goes once what is on the screen allows it. */
  const focusNextRef = useRef<string | null>(null)
  const isBusy = (): boolean => runningRef.current !== null
  return { runningRef, focusNextRef, isBusy }
}

export type ProfileMutations = ReturnType<typeof useProfileMutations>
