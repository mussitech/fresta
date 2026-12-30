import { useEffect, useState } from 'react'
import { SECRET_SHOWN_FOR, type SeenPassword } from '../shared/logins.ts'
import { messageOf } from './message-of.ts'

const COPIED_FOR = 2000

/** A saved password, on screen only for a while. */
export function usePassword(id: string) {
  const [seen, setSeen] = useState<SeenPassword | null>(null)
  const [isCopied, setCopied] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!seen) return
    const timer = setTimeout(() => {
      setSeen(null)
    }, SECRET_SHOWN_FOR)
    return () => {
      clearTimeout(timer)
    }
  }, [seen])
  useEffect(() => {
    if (!isCopied) return
    const timer = setTimeout(() => {
      setCopied(false)
    }, COPIED_FOR)
    return () => {
      clearTimeout(timer)
    }
  }, [isCopied])
  const fail = (failure: unknown): void => {
    setError(messageOf(failure))
  }
  return {
    seen,
    isCopied,
    error,
    toggle: () => {
      setError('')
      if (seen) setSeen(null)
      else window.browser.seePassword(id).then(setSeen, fail)
    },
    copy: () => {
      setError('')
      window.browser.copyPassword(id).then(setCopied, fail)
    },
  }
}
