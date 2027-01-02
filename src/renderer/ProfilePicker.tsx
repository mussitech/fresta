import type { ProfileSummary } from '../shared/profiles.ts'
import { visible } from '../shared/unseen.ts'
import { DOWN } from './icons.tsx'
import { ProfileAvatar } from './ProfileAvatar.tsx'

interface Props {
  /** What a screen reader calls it. */
  label: string
  profiles: readonly ProfileSummary[]
  /** Null, or a profile that is not there: no profile is taken. */
  value: string | null
  /** What stands for no profile; with `canPick` it is a choice of the list too. */
  none: { text: string; canPick?: boolean }
  onPick: (profile: string | null) => void
}

/** The avatar comes after the name, which typing looks for; the style puts it first. */
function Choice({ profile }: { profile: ProfileSummary }) {
  return (
    <>
      <span className="label">{profile.name}</span>
      <ProfileAvatar profile={profile} size="sm" />
    </>
  )
}

/** A native list of the profiles, with their avatars: keys and screen readers work as in any other. */
export function ProfilePicker({ label, profiles, value, none, onPick }: Props) {
  const taken = profiles.find((profile) => profile.id === value)
  return (
    <select
      className={taken || none.canPick ? 'pick profile-picker' : 'pick profile-picker unset'}
      aria-label={label}
      // A long name is cut here: this says it whole.
      title={taken && visible(taken.name)}
      value={taken?.id ?? ''}
      onChange={(event) => {
        onPick(event.target.value === '' ? null : event.target.value)
      }}
    >
      <button type="button">
        {taken ? <Choice profile={taken} /> : <span className="label">{none.text}</span>}
        {DOWN}
      </button>
      <option value="" disabled={!none.canPick} hidden={!none.canPick}>
        {none.text}
      </option>
      {profiles.map((profile) => (
        <option key={profile.id} value={profile.id}>
          <Choice profile={profile} />
        </option>
      ))}
    </select>
  )
}
