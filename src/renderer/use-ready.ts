import { useEffect, useState } from 'react'

const READY_AFTER = 600

/** A click meant for something else must not answer a question that has just appeared under it. */
export function useReady(): boolean {
  const [isReady, setReady] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => {
      setReady(true)
    }, READY_AFTER)
    return () => {
      clearTimeout(timer)
    }
  }, [])
  return isReady
}
