import type { Texts } from '../shared/i18n/en.ts'
import {
  MAX_PROFILES,
  PROFILE_COLORS,
  profileInitials,
  type ProfileColor,
  type ProfileSummary,
} from '../shared/profiles.ts'
import { messageOf } from './message-of.ts'

export type ProfileAvatarSize = 'sm' | 'md' | 'lg'

/** Circular color-tinted avatar badge showing a profile's custom avatar or crisp 1-2 char initials. */
export function ProfileAvatar({
  profile,
  size = 'md',
}: {
  profile: Pick<ProfileSummary, 'name' | 'color' | 'avatar'>
  size?: ProfileAvatarSize
}) {
  const glyph =
    profile.avatar && profile.avatar !== '' ? profile.avatar : profileInitials(profile.name)
  return (
    <span
      className={`profile-avatar profile-avatar-${size}`}
      data-profile-color={profile.color}
      aria-hidden="true"
    >
      {glyph}
    </span>
  )
}

/** Suggests a fresh default color for a newly created profile based on already-used colors. */
export function nextProfileColor(profiles: readonly Pick<ProfileSummary, 'color'>[]): ProfileColor {
  const used = new Set(profiles.map((item) => item.color))
  const unused = PROFILE_COLORS.find((color) => !used.has(color))
  if (unused !== undefined) return unused
  return PROFILE_COLORS[profiles.length % PROFILE_COLORS.length] ?? 'emerald'
}

/** Maps a profile command error into a localized, user-facing message naming the failed operation. */
export function profileErrorMessage(
  error: unknown,
  fallback: string,
  words: Texts['profiles'],
): string {
  const raw = messageOf(error)
  if (/maximum/i.test(raw)) return words.limitReached(MAX_PROFILES)
  if (/empty/i.test(raw)) return words.errorNameRequired
  return fallback
}
