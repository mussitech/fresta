import type { CSSProperties } from 'react'
import type { Texts } from '../shared/i18n/en.ts'
import {
  isSafeProfileAvatarDataUrl,
  MAX_PROFILES,
  PROFILE_COLORS,
  profileInitials,
  resolveProfileColorCss,
  type ProfileColor,
  type ProfileSummary,
} from '../shared/profiles.ts'
import { Glyphs } from './Glyphs.tsx'
import { messageOf } from './message-of.ts'

export type ProfileAvatarSize = 'sm' | 'md' | 'lg'

export interface ProfileColorStyle extends CSSProperties {
  '--profile-color': string
}

/** Returns a strictly typed, CSS-injection-safe inline style setting `--profile-color`. */
export function profileColorStyle(color: ProfileColor): ProfileColorStyle {
  return { '--profile-color': resolveProfileColorCss(color) }
}

/** Circular color-tinted avatar badge showing a profile's uploaded image or crisp 1-2 char initials. */
export function ProfileAvatar({
  profile,
  avatar,
  size = 'md',
}: {
  profile: Pick<ProfileSummary, 'name' | 'color' | 'avatar'>
  avatar?: string | null
  size?: ProfileAvatarSize
}) {
  const resolvedAvatar = avatar !== undefined ? avatar : profile.avatar
  const imageSrc = isSafeProfileAvatarDataUrl(resolvedAvatar) ? resolvedAvatar : null
  return (
    <span
      className={
        imageSrc !== null
          ? `profile-avatar profile-avatar-${size} has-image`
          : `profile-avatar profile-avatar-${size}`
      }
      data-profile-color={profile.color}
      style={profileColorStyle(profile.color)}
      aria-hidden="true"
    >
      {imageSrc !== null ? (
        <img className="profile-avatar-img" src={imageSrc} alt="" draggable={false} />
      ) : (
        <Glyphs text={profileInitials(profile.name)} />
      )}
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
  if (/avatar/i.test(raw)) return words.errorInvalidAvatar
  if (/color/i.test(raw)) return words.errorInvalidColor
  if (/maximum/i.test(raw)) return words.limitReached(MAX_PROFILES)
  if (/empty/i.test(raw)) return words.errorNameRequired
  return fallback
}
