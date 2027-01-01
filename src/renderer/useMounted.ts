import { useEffect, useRef, type RefObject } from 'react'

/** Whether the component is still there, for what ends after the person has left it. */
export function useMounted(): RefObject<boolean> {
  const isMounted = useRef(true)
  useEffect(() => {
    isMounted.current = true
    return () => {
      isMounted.current = false
    }
  }, [])
  return isMounted
}
