import { useEffect, useId, useRef, useState } from 'react'
import {
  MAX_PROFILE_NAME_LEN,
  MAX_PROFILES,
  type ProfileColor,
  type ProfileSummary,
} from '../shared/profiles.ts'
import type { BrowserState } from '../shared/types.ts'
import { CLOSE, PLUS, SLIDERS } from './icons.tsx'
import { OverlayCard } from './OverlayCard.tsx'
import {
  nextProfileColor,
  ProfileAvatar,
  profileColorStyle,
  profileErrorMessage,
} from './ProfileAvatar.tsx'
import { ProfileColorPicker } from './ProfileColorPicker.tsx'
import { useText } from './text.ts'
import { useOverlayFit } from './useOverlayFit.ts'

function ProfilesPanel({
  profile,
  profiles,
}: {
  profile: ProfileSummary
  profiles: ProfileSummary[]
}) {
  const { common, profiles: words } = useText()
  const { run } = window.browser
  const shellRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const newButtonRef = useRef<HTMLButtonElement>(null)
  const nameInputRef = useRef<HTMLInputElement>(null)
  const mountedRef = useRef(true)
  const submittingRef = useRef(false)
  const returnFocusToNewRef = useRef(false)
  const colorLabelId = useId()

  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [color, setColor] = useState<ProfileColor>(() => nextProfileColor(profiles))
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const creatingRef = useRef(creating)
  creatingRef.current = creating

  useOverlayFit('profiles-size', cardRef)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // After the form closes, or after it failed and the name can be typed in again.
  useEffect(() => {
    if (submitting) return
    if (creating) {
      nameInputRef.current?.focus()
      return
    }
    if (returnFocusToNewRef.current) {
      returnFocusToNewRef.current = false
      const button = newButtonRef.current
      // At the limit New is disabled: the first profile to switch to takes the focus.
      if (button?.disabled === false) button.focus()
      else listRef.current?.querySelector<HTMLButtonElement>('[data-profile-row]')?.focus()
    }
  }, [creating, submitting])

  useEffect(() => {
    const shell = shellRef.current
    if (!shell) return
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target === shell) {
        void run({ type: 'close-profiles', restoreFocus: true })
      }
    }
    shell.addEventListener('pointerdown', onPointerDown)
    return () => {
      shell.removeEventListener('pointerdown', onPointerDown)
    }
  }, [run])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
      if (event.isComposing) return
      if (event.key === 'Escape') {
        event.preventDefault()
        if (creatingRef.current) {
          if (submittingRef.current) return
          returnFocusToNewRef.current = true
          setCreating(false)
          setName('')
          setError(null)
          return
        }
        void run({ type: 'close-profiles', restoreFocus: true })
        return
      }
      // The open form keeps its keys: the rows behind it do not take the focus.
      if (creatingRef.current) return
      const active = document.activeElement
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return
      const list = listRef.current
      if (!list) return
      const rows = [...list.querySelectorAll<HTMLButtonElement>('[data-profile-row]')].filter(
        (button) => !button.disabled,
      )
      if (rows.length === 0) return
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const current = rows.findIndex((button) => button === active)
        const step = event.key === 'ArrowDown' ? 1 : -1
        const nextIndex =
          current === -1
            ? step > 0
              ? 0
              : rows.length - 1
            : (current + step + rows.length) % rows.length
        rows[nextIndex]?.focus()
      } else if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault()
        ;(event.key === 'Home' ? rows[0] : rows.at(-1))?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [run])

  const otherProfiles = profiles.filter((item) => item.id !== profile.id)
  const atLimit = profiles.length >= MAX_PROFILES

  const openCreateForm = (): void => {
    if (atLimit) return
    setColor(nextProfileColor(profiles))
    setName('')
    setError(null)
    setCreating(true)
  }

  const cancelCreateForm = (): void => {
    if (submittingRef.current) return
    returnFocusToNewRef.current = true
    setCreating(false)
    setName('')
    setError(null)
  }

  const submitCreate = (): void => {
    if (submittingRef.current) return
    const trimmed = name.trim()
    if (trimmed === '') {
      setError(words.errorNameRequired)
      nameInputRef.current?.focus()
      return
    }
    if (atLimit) {
      setError(words.limitReached(MAX_PROFILES))
      return
    }
    submittingRef.current = true
    setSubmitting(true)
    setError(null)
    void run({ type: 'create-profile', name: trimmed, color })
      .then(() => {
        if (!mountedRef.current) return
        returnFocusToNewRef.current = true
        setCreating(false)
        setName('')
      })
      .catch((err: unknown) => {
        if (!mountedRef.current) return
        setError(profileErrorMessage(err, words.errorCreateFailed, words))
      })
      .finally(() => {
        submittingRef.current = false
        if (mountedRef.current) setSubmitting(false)
      })
  }

  return (
    <OverlayCard
      shellRef={shellRef}
      shellClassName="profiles-popover-wrap"
      surfaceRef={cardRef}
      surfaceClassName="profiles-popover"
      role="dialog"
      aria-labelledby="profiles-popover-title"
      data-profiles-popover=""
    >
      <header
        className="profiles-hero"
        data-profile-color={profile.color}
        style={profileColorStyle(profile.color)}
      >
        <ProfileAvatar profile={profile} avatar={profile.avatar} size="lg" />
        <div className="profiles-hero-body">
          <h1 id="profiles-popover-title" className="label" title={profile.name}>
            {profile.name}
          </h1>
          <div className="profiles-hero-meta">
            <span className={profile.isDefault ? 'profiles-badge default' : 'profiles-badge'}>
              {profile.isDefault ? words.defaultAgentsBadge : words.isolatedBadge}
            </span>
            {profile.openWindows > 1 && (
              <span className="profiles-windows-tag">{words.windowBadge(profile.openWindows)}</span>
            )}
          </div>
        </div>
        <button
          type="button"
          className="icon small"
          aria-label={common.close}
          title={common.close}
          onClick={() => void run({ type: 'close-profiles', restoreFocus: true })}
        >
          {CLOSE}
        </button>
      </header>

      {otherProfiles.length > 0 && (
        <>
          <p className="profiles-section-label">{words.switchHeading}</p>
          <ul ref={listRef} className="profiles-list" aria-label={words.switchHeading}>
            {otherProfiles.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="profiles-row"
                  data-profile-row={item.id}
                  data-profile-color={item.color}
                  style={profileColorStyle(item.color)}
                  title={
                    item.openWindows > 0
                      ? `${item.name} · ${words.windowCount(item.openWindows)}`
                      : words.switchTo(item.name)
                  }
                  onClick={() => {
                    void run({ type: 'switch-profile', profileId: item.id })
                  }}
                >
                  <ProfileAvatar profile={item} avatar={item.avatar} size="md" />
                  <span className="profiles-row-name label">{item.name}</span>
                  {item.isDefault && <span className="profiles-row-tag">{words.defaultBadge}</span>}
                  {item.openWindows > 0 && (
                    <span
                      className="profiles-open-indicator"
                      title={words.windowCount(item.openWindows)}
                    >
                      <span className="profiles-open-dot" aria-hidden="true" />
                      {item.openWindows > 1 && (
                        <span className="profiles-open-count">{item.openWindows}</span>
                      )}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      <div className="profiles-create-section">
        {!creating ? (
          <button
            ref={newButtonRef}
            type="button"
            className="profiles-new-btn"
            data-profiles-new=""
            disabled={atLimit}
            title={atLimit ? words.limitReached(MAX_PROFILES) : words.newProfile}
            onClick={openCreateForm}
          >
            <span className="profiles-new-icon" aria-hidden="true">
              {PLUS}
            </span>
            <span className="label">{words.newProfile}</span>
          </button>
        ) : (
          <form
            className="profiles-create-form"
            data-profiles-create-form=""
            onSubmit={(event) => {
              event.preventDefault()
              submitCreate()
            }}
          >
            <label className="profiles-field">
              <span>{words.nameLabel}</span>
              <input
                ref={nameInputRef}
                type="text"
                data-profiles-name-input=""
                maxLength={MAX_PROFILE_NAME_LEN}
                placeholder={words.namePlaceholder}
                spellCheck={false}
                disabled={submitting}
                value={name}
                onChange={(event) => {
                  setName(event.target.value)
                  if (error !== null) setError(null)
                }}
              />
            </label>
            <div className="profiles-field">
              <span id={colorLabelId}>{words.colorLabel}</span>
              <ProfileColorPicker
                value={color}
                onChange={setColor}
                disabled={submitting}
                labelledBy={colorLabelId}
              />
            </div>
            {error !== null && (
              <p className="profiles-error" role="alert">
                {error}
              </p>
            )}
            <div className="profiles-form-actions">
              <button
                type="button"
                className="secondary"
                disabled={submitting}
                onClick={cancelCreateForm}
              >
                {common.cancel}
              </button>
              <button
                type="submit"
                className="primary"
                data-profiles-create-submit=""
                disabled={submitting || name.trim() === ''}
              >
                {submitting ? words.creating : words.create}
              </button>
            </div>
          </form>
        )}
      </div>

      <footer className="profiles-popover-foot">
        <button
          type="button"
          className="profiles-popover-manage"
          data-profiles-manage=""
          onClick={() => {
            void run({ type: 'open-settings', section: 'profiles' })
          }}
        >
          <span className="profiles-manage-icon" aria-hidden="true">
            {SLIDERS}
          </span>
          <span>{words.manage}</span>
        </button>
      </footer>
    </OverlayCard>
  )
}

/** Profile switcher and quick-create popover anchored below the dock profile pill. */
export function ProfilesPopover({ state }: { state: BrowserState }) {
  if (!state.profilesOpen) return null
  return <ProfilesPanel profile={state.profile} profiles={state.profiles} />
}
