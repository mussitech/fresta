import { useEffect, useState } from 'react'
import type { BrowserState } from '../shared/types.ts'

/** The state of the browser. A change that came before this screen was ready is not lost. */
export function useBrowserState(): BrowserState | null {
  const [state, setState] = useState<BrowserState | null>(null)
  useEffect(() => {
    const unsubscribe = window.browser.onState(setState)
    void window.browser.getState().then(setState)
    return unsubscribe
  }, [])
  return state
}
