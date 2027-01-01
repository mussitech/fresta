import { useState } from 'react'
import type { Settings } from '../../../shared/settings.ts'

/** Saves what every agent of the profile may do without asking, and says when that failed. */
export function useAgentLevels(settings: Settings) {
  const [isFailed, setFailed] = useState(false)
  const change = (levels: Partial<Settings>): void => {
    setFailed(false)
    window.browser
      .run({ type: 'save-settings', settings: { ...settings, ...levels } })
      .catch(() => {
        setFailed(true)
      })
  }
  return { isFailed, change }
}
