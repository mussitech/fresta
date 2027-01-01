import { useRef, useState } from 'react'
import type { ImportPasswordsResult } from '../../../shared/types.ts'
import { useMounted } from '../../useMounted.ts'

export function useImportCsv() {
  const [isImporting, setImporting] = useState(false)
  const [result, setResult] = useState<ImportPasswordsResult | null>(null)
  const isMounted = useMounted()
  const isImportingRef = useRef(false)
  const importCsv = (): void => {
    if (isImportingRef.current) return
    isImportingRef.current = true
    setImporting(true)
    void window.browser.importPasswords().then(
      (imported) => {
        isImportingRef.current = false
        if (!isMounted.current) return
        setImporting(false)
        if (imported !== null) setResult(imported)
      },
      () => {
        isImportingRef.current = false
        if (!isMounted.current) return
        setImporting(false)
        setResult({ added: 0, skipped: 0, failed: 0, error: 'unreadable' })
      },
    )
  }
  const dismiss = (): void => {
    setResult(null)
  }
  return { isImporting, result, importCsv, dismiss }
}
