import type { ProjectRuleView } from '../../../../shared/project-rules.ts'
import type { ProfileSummary } from '../../../../shared/profiles.ts'
import { visible } from '../../../../shared/unseen.ts'
import { CHECK, DOWN, FOLDER, TRASH, WARN } from '../../../icons.tsx'
import { isolated } from '../../../isolated.tsx'
import { ProfilePicker } from '../../../ProfilePicker.tsx'
import { useText } from '../../../text.ts'
import { FolderPath } from './FolderPath.tsx'

interface Props {
  rule: ProjectRuleView
  /** The other rule already on the place this one moved to: using that place replaces it. */
  replaced?: ProjectRuleView | undefined
  profiles: readonly ProfileSummary[]
  error: string
  onChange: (patch: { profile?: string; inside?: boolean }) => void
  onUseNewPlace: (button: HTMLElement, to: string) => void
  onRemove: (button: HTMLElement) => void
}

/** Why the rule does not hold today, and what is done about it; nothing when it holds. */
function RuleNote({ rule, profiles }: Pick<Props, 'rule' | 'profiles'>) {
  const { projects: words } = useText()
  if (rule.state === 'ok') return null
  const name = profiles.find((one) => one.id === rule.profile)?.name ?? ''
  const notes = {
    'too-wide': words.wideNow,
    doubled: words.doubled,
    'no-project': words.countsAsNone,
    'folder-gone': words.gone,
    'folder-refused': words.refused,
    'folder-unreadable': words.unreadable,
    'profile-gone': words.profileGone,
    'profile-unavailable': isolated(words.unavailable(name), [name]),
    moved: (
      <>
        {words.movedFrom}
        <FolderPath folder={rule.leads ?? ''} short={rule.leadsShort ?? ''} />
        {words.movedTo}
      </>
    ),
  }
  return (
    <small className="rule-note">
      {WARN}
      <span>{notes[rule.state]}</span>
    </small>
  )
}

/** One folder and the profile its agents use. */
export function RuleRow({
  rule,
  replaced,
  profiles,
  error,
  onChange,
  onUseNewPlace,
  onRemove,
}: Props) {
  const { projects: words } = useText()
  const folder = visible(rule.short)
  const isOff =
    rule.state === 'folder-gone' || rule.state === 'moved' || rule.state === 'no-project'
  const taken = profiles.find((one) => one.id === replaced?.profile)?.name ?? ''
  const { leads } = rule
  return (
    <li className={isOff ? 'setting rule off' : 'setting rule'}>
      <span className="app-icon">{FOLDER}</span>
      <span className="rule-path">
        <FolderPath folder={rule.folder} short={rule.short} />
        <RuleNote rule={rule} profiles={profiles} />
        {leads !== undefined && (
          <span className="new-place">
            <button
              type="button"
              className="secondary compact"
              onClick={(event) => {
                onUseNewPlace(event.currentTarget, leads)
              }}
            >
              {words.useNewPlace}
            </button>
            {replaced && <small>{isolated(words.replaces(taken), [taken])}</small>}
          </span>
        )}
        {error !== '' && (
          <small className="rule-error" role="alert">
            {error}
          </small>
        )}
      </span>
      <select
        className="pick scope"
        aria-label={words.coversFor(folder)}
        value={rule.inside ? 'inside' : 'folder'}
        onChange={(event) => {
          onChange({ inside: event.target.value === 'inside' })
        }}
      >
        <button type="button">
          <span className="label">{rule.inside ? words.inside : words.onlyThis}</span>
          {DOWN}
        </button>
        <option value="folder">{words.onlyThis}</option>
        <option value="inside" disabled={!rule.inside && !rule.mayCoverInside}>
          {words.inside}
        </option>
      </select>
      <ProfilePicker
        label={words.profileFor(folder)}
        profiles={profiles}
        value={rule.profile}
        none={{ text: words.choose }}
        onPick={(profile) => {
          if (profile !== null) onChange({ profile })
        }}
      />
      <button
        type="button"
        className="icon remove"
        aria-label={words.remove(folder)}
        title={words.remove(folder)}
        onClick={(event) => {
          onRemove(event.currentTarget)
        }}
      >
        {TRASH}
      </button>
    </li>
  )
}

/** What stays in the place of a removed rule: which rule its folder follows now. */
export function RemovedRow({ rule, says }: { rule: ProjectRuleView; says: string }) {
  return (
    <li className="setting rule removed">
      <span className="app-icon ok">{CHECK}</span>
      <span className="rule-path">
        <strong>{says}</strong>
        <small>
          <FolderPath folder={rule.folder} short={rule.short} />
        </small>
      </span>
    </li>
  )
}
