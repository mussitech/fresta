import {
  useEffect,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'

/** Fallback delay (ms) to clear post-drag click suppression if no click follows pointer release. */
const CLICK_SUPPRESS_MS = 400

export interface ClickSuppressController {
  clearSuppressClick: () => void
  armSuppressClick: (waitForPointerId: number | null) => void
  onPointerDownCapture: (event: ReactPointerEvent<HTMLElement>) => void
  onClickCapture: (event: ReactMouseEvent<HTMLElement>) => void
}

/** Suppresses the synthetic click emitted right after a pointer drag finishes or cancels. */
export function useClickSuppress(hasActiveSession: () => boolean): ClickSuppressController {
  const suppressClickRef = useRef(false)
  const suppressCleanupRef = useRef<(() => void) | null>(null)

  const clearSuppressClick = (): void => {
    suppressCleanupRef.current?.()
    suppressCleanupRef.current = null
    suppressClickRef.current = false
  }

  const armSuppressClick = (waitForPointerId: number | null): void => {
    clearSuppressClick()
    suppressClickRef.current = true
    let timer = 0
    const scheduleReset = (): void => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        clearSuppressClick()
      }, CLICK_SUPPRESS_MS)
    }
    if (waitForPointerId === null) {
      scheduleReset()
      suppressCleanupRef.current = () => {
        window.clearTimeout(timer)
      }
      return
    }
    const onRelease = (releaseEvent: PointerEvent): void => {
      if (releaseEvent.pointerId !== waitForPointerId) return
      window.removeEventListener('pointerup', onRelease)
      window.removeEventListener('pointercancel', onRelease)
      scheduleReset()
    }
    window.addEventListener('pointerup', onRelease)
    window.addEventListener('pointercancel', onRelease)
    suppressCleanupRef.current = () => {
      window.removeEventListener('pointerup', onRelease)
      window.removeEventListener('pointercancel', onRelease)
      window.clearTimeout(timer)
    }
  }

  useEffect(() => clearSuppressClick, [])

  const onPointerDownCapture = (event: ReactPointerEvent<HTMLElement>): void => {
    if (event.button === 0 && !hasActiveSession()) clearSuppressClick()
  }

  const onClickCapture = (event: ReactMouseEvent<HTMLElement>): void => {
    if (!suppressClickRef.current || event.detail === 0) return
    clearSuppressClick()
    event.stopPropagation()
    event.preventDefault()
  }

  return { clearSuppressClick, armSuppressClick, onPointerDownCapture, onClickCapture }
}
