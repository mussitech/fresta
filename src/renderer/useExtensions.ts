import { useEffect, useState } from 'react'
import type { ExtensionInfo } from '../shared/extensions.ts'

/** Installed extensions, fetched again whenever `version` changes; null until loaded. */
export function useExtensions(version: number, enabled = true): ExtensionInfo[] | null {
  const [extensions, setExtensions] = useState<ExtensionInfo[] | null>(() => (enabled ? null : []))
  useEffect(() => {
    if (!enabled) return
    let isCurrent = true
    void window.browser
      .extensions()
      .then((list) => {
        if (isCurrent) setExtensions(list)
      })
      .catch(() => {
        if (isCurrent) setExtensions((prev) => prev ?? [])
      })
    return () => {
      isCurrent = false
    }
  }, [version, enabled])
  return enabled ? extensions : []
}
