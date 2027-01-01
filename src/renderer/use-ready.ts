import { useEffect, useState } from 'react'

const READY_AFTER = 600

/**
 * A click meant for something else must not answer a question that has just appeared under it.
 * When `asked` changes, the card asks something else: the wait starts again.
 */
export function useReady(asked: boolean | string = false): boolean {
  const [readyFor, setReadyFor] = useState<boolean | string | null>(null)
  useEffect(() => {
    const timer = setTimeout(() => {
      setReadyFor(asked)
    }, READY_AFTER)
    return () => {
      clearTimeout(timer)
      setReadyFor(null)
    }
  }, [asked])
  return readyFor === asked
}
