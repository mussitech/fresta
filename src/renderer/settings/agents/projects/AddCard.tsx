import { useEffect, useRef, useState } from 'react'
import type { PickedFolder, ReplacedRule } from '../../../../shared/project-rules.ts'
import type { ProfileSummary } from '../../../../shared/profiles.ts'
import { FOLDER, WARN } from '../../../icons.tsx'
import { ProfilePicker } from '../../../ProfilePicker.tsx'
import { Segments } from '../../../Segments.tsx'
import { useText } from '../../../text.ts'
import { FolderPath } from './FolderPath.tsx'
import { ReplaceQuestion, type Replaced } from './ReplaceQuestion.tsx'

type Covers = 'folder' | 'inside'

interface Props {
  folders: readonly PickedFolder[]
  profiles: readonly ProfileSummary[]
  /** Why the last try did not work; empty: it has not failed. */
  error: string
  /** The list on disk is damaged: adding replaces it, and the button says so. */
  startsOver: boolean
  /** Rules that adding these would replace; null: nothing is asked. */
  question: readonly Replaced[] | null
  onAdd: (profile: string, inside: boolean, replaces: ReplacedRule[]) => void
  onKeep: (button: HTMLElement) => void
  onCancel: (button: HTMLElement) => void
}

/** The folders just picked, and the one answer for all of them. */
export function AddCard({
  folders,
  profiles,
  error,
  startsOver,
  question,
  onAdd,
  onKeep,
  onCancel,
}: Props) {
  const { common, projects: words } = useText()
  const [covers, setCovers] = useState<Covers>('folder')
  const [profile, setProfile] = useState<string | null>(null)
  const card = useRef<HTMLElement>(null)
  useEffect(() => {
    card.current?.querySelector<HTMLElement>('input:checked')?.focus()
  }, [])

  const count = folders.length
  const problem = folders.find((one) => one.problem !== null)?.problem ?? null
  const wide = folders.find((one) => one.insideProblem !== null)?.insideProblem ?? null
  const isWide = problem === null && wide !== null
  const inside = covers === 'inside' && !isWide && problem === null
  const taken = profiles.some((one) => one.id === profile) ? profile : null
  const note = inside ? words.coversInside(count) : words.coversWorktrees(count)

  return (
    <section ref={card} className="card add-card">
      <ul>
        {folders.map(({ folder, short }) => (
          <li key={folder}>
            {FOLDER}
            <FolderPath short={short} />
          </li>
        ))}
      </ul>
      <div className="add-row">
        <Segments
          label={words.covers}
          name="project-covers"
          options={[
            { value: 'folder', text: words.onlyThis },
            { value: 'inside', text: words.inside, disabled: isWide || problem !== null },
          ]}
          value={inside ? 'inside' : 'folder'}
          onPick={setCovers}
        />
        <ProfilePicker
          label={words.profile}
          profiles={profiles}
          value={taken}
          none={{ text: words.choose }}
          onPick={setProfile}
        />
      </div>
      {problem !== null || wide !== null ? (
        <p className="refused">
          {WARN}
          <span>{problem !== null ? words.problem[problem] : wide && words.wide[wide]}</span>
        </p>
      ) : (
        <p className="form-note">
          {note}
          {count > 1 && ` ${words.oneAnswer(count)}`}
        </p>
      )}
      {error !== '' && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {question ? (
        <ReplaceQuestion
          replaces={question}
          profiles={profiles}
          onKeep={onKeep}
          onReplace={(_, replaces) => {
            if (taken !== null) onAdd(taken, inside, replaces)
          }}
        />
      ) : (
        <div className="actions">
          <button
            type="button"
            className="secondary"
            onClick={(event) => {
              onCancel(event.currentTarget)
            }}
          >
            {common.cancel}
          </button>
          <button
            type="button"
            className="primary"
            disabled={taken === null || problem !== null}
            onClick={() => {
              if (taken !== null) onAdd(taken, inside, [])
            }}
          >
            {startsOver ? words.startOver : words.addAction}
          </button>
        </div>
      )}
    </section>
  )
}
