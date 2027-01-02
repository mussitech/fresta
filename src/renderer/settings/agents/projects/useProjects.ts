import { useEffect, useRef, useState } from 'react'
import type { ProjectRulesView } from '../../../../shared/project-rules.ts'

/** The list of project folders, read again when it may have changed. */
export function useProjects(version: number, profiles: string, isShown: boolean) {
  const [list, setList] = useState<ProjectRulesView | null>(null)
  const [isUnread, setUnread] = useState(false)
  /** Only the answer to the last read is kept. */
  const turn = useRef(0)
  const [again, setAgain] = useState(0)

  useEffect(() => {
    if (!isShown) return
    const own = ++turn.current
    window.browser.projects.list().then(
      (read) => {
        if (own !== turn.current) return
        setList(read)
        setUnread(false)
      },
      () => {
        if (own === turn.current) setUnread(true)
      },
    )
  }, [version, profiles, isShown, again])

  return {
    list,
    isUnread,
    /** The list a change answered with: newer than any read under way. */
    apply: (changed: ProjectRulesView): void => {
      turn.current++
      setList(changed)
    },
    reload: (): void => {
      setAgain((count) => count + 1)
    },
  }
}
