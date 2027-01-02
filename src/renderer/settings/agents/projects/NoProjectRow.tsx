import type { ProjectRulesView } from '../../../../shared/project-rules.ts'
import type { ProfileSummary } from '../../../../shared/profiles.ts'
import { ORBIT, WARN } from '../../../icons.tsx'
import { isolated } from '../../../isolated.tsx'
import { ProfilePicker } from '../../../ProfilePicker.tsx'
import { useText } from '../../../text.ts'

interface Props {
  row: ProjectRulesView['noProject']
  profiles: readonly ProfileSummary[]
  error: string
  /** A profile cannot be read: the screen says so once, above the list. */
  isUnsure: boolean
  onPick: (profile: string | null) => void
}

/** Where the agents go that do not say which folder they work in. */
export function NoProjectRow({ row, profiles, error, isUnsure, onPick }: Props) {
  const { projects: words } = useText()
  const name = profiles.find((one) => one.id === row.profile)?.name ?? ''
  return (
    <ul className="card">
      <li className="setting rule">
        <span className="app-icon">{ORBIT}</span>
        <span className="rule-path">
          <strong>{words.noProject}</strong>
          <small>{words.noProjectHint}</small>
          {(row.state === 'profile-gone' || (row.state === 'profile-unavailable' && !isUnsure)) && (
            <small className="rule-note">
              {WARN}
              <span>
                {row.state === 'profile-gone'
                  ? words.noProjectGone
                  : isolated(words.noProjectUnavailable(name), [name])}
              </span>
            </small>
          )}
          {error !== '' && (
            <small className="rule-error" role="alert">
              {error}
            </small>
          )}
        </span>
        <ProfilePicker
          label={words.noProject}
          profiles={profiles}
          value={row.profile}
          none={{ text: words.askEach, canPick: true }}
          onPick={onPick}
        />
      </li>
    </ul>
  )
}
