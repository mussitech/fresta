import { useEffect, useRef } from 'react'
import type { ReplacedRule } from '../../../../shared/project-rules.ts'
import type { ProfileSummary } from '../../../../shared/profiles.ts'
import { visible } from '../../../../shared/unseen.ts'
import { WARN } from '../../../icons.tsx'
import { isolated } from '../../../isolated.tsx'
import { useText } from '../../../text.ts'

export type Replaced = ReplacedRule & { short: string }

interface Props {
  /** What the change would replace: nothing was written yet. */
  replaces: readonly Replaced[]
  profiles: readonly ProfileSummary[]
  /** Gets the rules as shown, to send them back. */
  onReplace: (button: HTMLElement, replaces: ReplacedRule[]) => void
  onKeep: (button: HTMLElement) => void
}

/** Asks before a change takes the place of another rule. */
export function ReplaceQuestion({ replaces, profiles, onReplace, onKeep }: Props) {
  const { projects: words } = useText()
  const keep = useRef<HTMLButtonElement>(null)
  // The safe answer gets the focus, again for each new question.
  useEffect(() => {
    keep.current?.focus()
  }, [replaces])
  return (
    <div className="replace-question">
      <div role="alert">
        {replaces.map(({ folder, short, profile }) => {
          const path = visible(short)
          const name = profiles.find((one) => one.id === profile)?.name ?? ''
          return (
            <p key={folder}>
              {WARN}
              <span>{isolated(words.wouldReplace(path, name), [path, name])}</span>
            </p>
          )
        })}
      </div>
      <div className="actions">
        <button
          ref={keep}
          type="button"
          className="secondary compact"
          onClick={(event) => {
            onKeep(event.currentTarget)
          }}
        >
          {words.keepAsIs}
        </button>
        <button
          type="button"
          className="primary compact"
          onClick={(event) => {
            onReplace(
              event.currentTarget,
              replaces.map(({ folder, profile }) => ({ folder, profile })),
            )
          }}
        >
          {words.replace}
        </button>
      </div>
    </div>
  )
}
