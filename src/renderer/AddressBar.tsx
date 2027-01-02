import { useEffect, useRef, useState } from 'react'
import { isLocalHost } from '../shared/address.ts'
import type { AgentState } from '../shared/agents.ts'
import type { DownloadsSummary } from '../shared/downloads.ts'
import {
  badgeTextColorFor,
  EXTENSIONS_ENABLED,
  isSafePngDataUrl,
  type ExtensionActionItem,
} from '../shared/extensions.ts'
import type { ProfileSummary } from '../shared/profiles.ts'
import { siteHostOf, type AgentAttentionMode } from '../shared/settings.ts'
import { quotedName } from '../shared/unseen.ts'
import { AccountName } from './AccountName.tsx'
import { settingsAddress, type SettingsSection } from '../shared/settings-screens.ts'
import type { TabState } from '../shared/types.ts'
import {
  BACK,
  BOOKMARK,
  CLOSE,
  CODE,
  DOWNLOAD,
  FORWARD,
  MASK,
  MENU,
  PUZZLE,
  RELOAD,
  SHIELD,
  SHIELD_OFF,
  WARN,
} from './icons.tsx'
import { AddressInput } from './AddressInput.tsx'
import { AgentPill } from './AgentPill.tsx'
import { Glyphs } from './Glyphs.tsx'
import { Initials } from './Monogram.tsx'
import { ProfileAvatar, profileColorStyle } from './ProfileAvatar.tsx'
import { useBookmarks } from './useBookmarks.ts'
import { keptAddress } from '../shared/bookmarks.ts'
import { useText } from './text.ts'

const RING_RADIUS = 10
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS
const COMPLETE_PULSE_MS = 1400

interface Props {
  tab: TabState | undefined
  tabs: TabState[]
  agents: AgentState[]
  agentAttention: AgentAttentionMode
  panelOpen: boolean
  siteInfoOpen: boolean
  bookmarkEditorOpen: boolean
  downloadsOpen: boolean
  menuOpen: boolean
  profile: ProfileSummary
  profiles: ProfileSummary[]
  profilesOpen: boolean
  /** The area of the settings on screen, if they are. */
  settings: SettingsSection | null
  bookmarksVersion: number
  downloadsSummary: DownloadsSummary
  extensionActions: ExtensionActionItem[]
  adBlockEnabled: boolean
}

export function AddressBar({
  tab,
  tabs,
  agents,
  agentAttention,
  panelOpen,
  siteInfoOpen,
  bookmarkEditorOpen,
  downloadsOpen,
  menuOpen,
  profile,
  profiles,
  profilesOpen,
  settings,
  bookmarksVersion,
  downloadsSummary,
  extensionActions,
  adBlockEnabled,
}: Props) {
  const { toolbar: words, common, newTab, security } = useText()
  const { run } = window.browser
  const input = useRef<HTMLInputElement>(null)
  const page = keptAddress(tab?.url ?? '')
  const isMarked = useBookmarks(bookmarksVersion)?.some(({ url }) => url === page) ?? false
  const address = settings ? settingsAddress(settings) : (tab?.url ?? '')
  const pageSecurity = settings === null ? tab?.security : undefined
  const hasHttpsPrefix = pageSecurity === 'secure' && address.startsWith('https://')
  const securityPill = (() => {
    if (pageSecurity !== 'secure' && pageSecurity !== 'insecure' && pageSecurity !== 'bad-cert') {
      return undefined
    }
    const isSecure = pageSecurity === 'secure'
    const isBadCert = pageSecurity === 'bad-cert'
    const isBypassedCert =
      isBadCert && tab !== undefined && tab.certificateError === null && tab.isTakenBack !== true
    const pillClass = isSecure
      ? 'security-pill secure'
      : isBadCert
        ? 'security-pill danger'
        : 'security-pill insecure'
    const pillHint = isSecure
      ? security.secureHint
      : isBadCert
        ? isBypassedCert
          ? security.badCertHint
          : security.blockedCertHint
        : security.httpHint
    return (
      <button
        type="button"
        className={pillClass}
        data-security={pageSecurity}
        data-site-info-trigger=""
        aria-expanded={siteInfoOpen}
        aria-haspopup="dialog"
        title={pillHint}
        aria-label={pillHint}
        onClick={({ currentTarget }) => {
          const rect = currentTarget.getBoundingClientRect()
          const bar = currentTarget.closest('form')?.getBoundingClientRect()
          void run({
            type: 'toggle-site-info',
            x: rect.x,
            y: bar?.y ?? rect.y,
            width: rect.width,
            height: bar?.height ?? rect.height,
          })
        }}
      >
        {isSecure ? SHIELD : WARN}
        {isSecure ? (
          <span className="security-scheme">{hasHttpsPrefix ? 'https://' : 'HTTPS'}</span>
        ) : (
          <span>{security.notSecure}</span>
        )}
      </button>
    )
  })()
  const adBlockPill = (() => {
    if (
      !adBlockEnabled ||
      settings !== null ||
      tab === undefined ||
      tab.certificateError !== null ||
      tab.error !== null
    ) {
      return undefined
    }
    const siteHost = siteHostOf(tab.url)
    if (siteHost === null || isLocalHost(siteHost)) return undefined
    const isPaused = tab.adBlockPaused
    const { blocked } = tab
    const blockedLabel = blocked > 999 ? '999+' : String(blocked)
    const hint = isPaused
      ? words.adBlockPaused(siteHost)
      : blocked > 0
        ? words.adBlockBlocked(blocked, siteHost)
        : words.adBlockActive(siteHost)
    const pillClass = isPaused
      ? 'adblock-pill paused'
      : blocked > 0
        ? 'adblock-pill active'
        : 'adblock-pill'
    return (
      <button
        type="button"
        className={pillClass}
        data-adblock={isPaused ? 'paused' : 'active'}
        data-blocked={blocked}
        aria-pressed={!isPaused}
        title={hint}
        aria-label={hint}
        onMouseDown={(event) => {
          event.preventDefault()
        }}
        onClick={() => void run({ type: 'toggle-ad-block-site', host: siteHost })}
      >
        {isPaused ? SHIELD_OFF : SHIELD}
        {!isPaused && blocked > 0 && <span className="adblock-count">{blockedLabel}</span>}
      </button>
    )
  })()
  const hasActiveDownloads = downloadsSummary.active > 0
  const hasUnseenDownloads = !hasActiveDownloads && downloadsSummary.unseen > 0
  const unseenBadgeLabel = downloadsSummary.unseen > 9 ? '9+' : String(downloadsSummary.unseen)
  const downloadProgress = downloadsSummary.progress
  const isIndeterminate =
    hasActiveDownloads && (downloadProgress === null || downloadProgress === 0)
  const visibleProgress =
    downloadProgress === null ? 0 : Math.min(1, Math.max(0.08, downloadProgress))
  const [completionPulse, setCompletionPulse] = useState<{ active: boolean; seq: number }>({
    active: false,
    seq: 0,
  })
  const lastCompletedRef = useRef<number | null>(downloadsSummary.latestCompletedAt)

  useEffect(() => {
    const latest = downloadsSummary.latestCompletedAt
    if (latest === null) return
    const previous = lastCompletedRef.current
    if (previous !== null && latest <= previous) return
    lastCompletedRef.current = latest
    setCompletionPulse((prev) => ({ active: true, seq: prev.seq + 1 }))
    const timer = setTimeout(() => {
      setCompletionPulse((prev) => (prev.active ? { ...prev, active: false } : prev))
    }, COMPLETE_PULSE_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [downloadsSummary.latestCompletedAt])

  const downloadsTitle =
    downloadsSummary.unseen > 0 ? words.downloadsNew(downloadsSummary.unseen) : words.downloads
  const showProfileLabel = profiles.length > 1 || !profile.isDefault
  const profileLabel = words.profile(profile.name)
  const showExtensionActions =
    EXTENSIONS_ENABLED &&
    settings === null &&
    tab !== undefined &&
    !tab.isPrivate &&
    extensionActions.length > 0

  useEffect(() => window.browser.onFocusAddress(() => input.current?.focus()), [])

  return (
    <div className="address-row">
      <div className="nav-dock">
        <button
          type="button"
          className="icon"
          aria-label={words.back}
          title={words.back}
          disabled={!tab?.canGoBack}
          onClick={() => void run({ type: 'back' })}
        >
          {BACK}
        </button>
        <button
          type="button"
          className="icon"
          aria-label={words.forward}
          title={words.forward}
          disabled={!tab?.canGoForward}
          onClick={() => void run({ type: 'forward' })}
        >
          {FORWARD}
        </button>
        <button
          type="button"
          className="icon"
          aria-label={tab?.loading ? words.stop : words.reload}
          title={tab?.loading ? words.stop : words.reload}
          disabled={!tab}
          onClick={() => void run({ type: tab?.loading ? 'stop' : 'reload' })}
        >
          {tab?.loading ? CLOSE : RELOAD}
        </button>
      </div>
      <div className="address-center">
        <div className="address-group">
          {page !== null && (
            <button
              type="button"
              className="icon bookmark-trigger"
              data-bookmark-trigger=""
              aria-label={isMarked ? words.editBookmark : words.addBookmark}
              aria-pressed={isMarked}
              aria-expanded={bookmarkEditorOpen}
              aria-haspopup="dialog"
              title={isMarked ? words.editBookmark : words.addBookmark}
              onMouseDown={(event) => {
                event.preventDefault()
              }}
              onClick={({ currentTarget }) => {
                const { x, y, width, height } = currentTarget.getBoundingClientRect()
                void run({ type: 'open-bookmark-editor', x, y, width, height })
              }}
            >
              {BOOKMARK}
            </button>
          )}
          <AddressInput
            input={input}
            address={address}
            label={words.address}
            placeholder={words.addressHint}
            leading={securityPill}
            trailing={adBlockPill}
            hiddenPrefix={hasHttpsPrefix ? 'https://' : undefined}
            autoFocus={tab?.url === ''}
          />
        </div>
      </div>
      {tab?.isPrivate && (
        <span className="signed-as private" title={newTab.privateErased}>
          {MASK}
          <span className="label">{common.privateTab}</span>
        </span>
      )}
      {tab?.account != null && (
        <span
          className={tab.isTemporary ? 'signed-as temporary' : 'signed-as'}
          title={words.onlyFor(quotedName(tab.account, common.account))}
        >
          <Initials account={tab.account} />
          <span className="label">
            <AccountName name={tab.account} />
          </span>
        </span>
      )}
      <div className="dock">
        <AgentPill tabs={tabs} agents={agents} agentAttention={agentAttention} open={panelOpen} />
        {showExtensionActions && (
          <>
            <span className="divider" />
            <div className="ext-actions" role="toolbar" aria-label={common.extensions}>
              {extensionActions.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  className="icon ext-action"
                  data-extension-id={action.id}
                  title={action.title}
                  aria-label={action.title}
                  onMouseDown={(event) => {
                    event.preventDefault()
                  }}
                  onClick={({ currentTarget }) => {
                    const { x, y, width, height } = currentTarget.getBoundingClientRect()
                    void run({
                      type: 'activate-extension',
                      id: action.id,
                      x,
                      y,
                      width,
                      height,
                      button: 'left',
                    })
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    const { x, y, width, height } = event.currentTarget.getBoundingClientRect()
                    void run({
                      type: 'activate-extension',
                      id: action.id,
                      x,
                      y,
                      width,
                      height,
                      button: 'right',
                    })
                  }}
                >
                  {isSafePngDataUrl(action.iconDataUrl) ? (
                    <img className="ext-action-icon" src={action.iconDataUrl} alt="" />
                  ) : (
                    PUZZLE
                  )}
                  {action.badgeText !== '' && (
                    <span
                      className="ext-badge"
                      style={
                        action.badgeColor !== ''
                          ? {
                              backgroundColor: action.badgeColor,
                              ...(badgeTextColorFor(action.badgeColor) !== undefined
                                ? { color: badgeTextColorFor(action.badgeColor) }
                                : {}),
                            }
                          : undefined
                      }
                    >
                      <Glyphs text={action.badgeText} />
                    </span>
                  )}
                </button>
              ))}
            </div>
          </>
        )}
        <span className="divider" />
        <button
          type="button"
          className={[
            'icon',
            'downloads-button',
            hasActiveDownloads ? 'active' : '',
            isIndeterminate ? 'indeterminate' : '',
            hasUnseenDownloads ? 'has-unseen' : '',
            completionPulse.active ? 'just-completed' : '',
            settings === 'library/downloads' ? 'on-page' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          data-downloads-trigger=""
          aria-label={words.downloads}
          aria-expanded={downloadsOpen}
          aria-haspopup="dialog"
          title={downloadsTitle}
          onMouseDown={(event) => {
            event.preventDefault()
          }}
          onClick={({ currentTarget }) => {
            const rect = currentTarget.getBoundingClientRect()
            const dock = currentTarget.closest('.dock')?.getBoundingClientRect()
            void run({
              type: 'open-downloads-popover',
              x: rect.x,
              y: dock?.y ?? rect.y,
              width: rect.width,
              height: dock?.height ?? rect.height,
            })
          }}
        >
          {completionPulse.active && (
            <span
              key={`ring-${completionPulse.seq}`}
              className="downloads-done-ring"
              aria-hidden="true"
            />
          )}
          {hasActiveDownloads && (
            <svg className="downloads-ring" viewBox="0 0 24 24" aria-hidden="true">
              <circle className="downloads-ring-track" cx="12" cy="12" r={RING_RADIUS} />
              <circle
                className="downloads-ring-fill"
                cx="12"
                cy="12"
                r={RING_RADIUS}
                transform="rotate(-90 12 12)"
                strokeDasharray={isIndeterminate ? '18 45' : RING_CIRCUMFERENCE}
                strokeDashoffset={isIndeterminate ? 0 : RING_CIRCUMFERENCE * (1 - visibleProgress)}
              />
            </svg>
          )}
          <span key={`glyph-${completionPulse.seq}`} className="downloads-glyph">
            {DOWNLOAD}
          </span>
          {hasActiveDownloads && (
            <span className="downloads-badge" aria-hidden="true">
              <Glyphs text={String(downloadsSummary.active)} />
            </span>
          )}
          {hasUnseenDownloads && (
            <span
              key={`unseen-${unseenBadgeLabel}`}
              className="downloads-unseen-badge"
              data-downloads-unseen={downloadsSummary.unseen}
              data-overflow={downloadsSummary.unseen > 9 ? 'true' : undefined}
              aria-hidden="true"
            >
              <Glyphs text={unseenBadgeLabel} />
            </span>
          )}
        </button>
        <button
          type="button"
          className="icon"
          aria-label={words.devtools}
          title={words.devtools}
          onClick={() => void run({ type: 'devtools' })}
        >
          {CODE}
        </button>
        <button
          type="button"
          className={[
            'profile-pill',
            showProfileLabel ? 'expanded' : 'compact',
            settings === 'profiles' ? 'on-page' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          data-profiles-trigger=""
          data-testid="profiles-button"
          data-profile-id={profile.id}
          data-profile-color={profile.color}
          style={profileColorStyle(profile.color)}
          aria-label={profileLabel}
          aria-expanded={profilesOpen}
          aria-haspopup="dialog"
          title={profileLabel}
          onMouseDown={(event) => {
            event.preventDefault()
          }}
          onClick={({ currentTarget }) => {
            if (profilesOpen) {
              void run({ type: 'close-profiles', restoreFocus: true })
              return
            }
            const rect = currentTarget.getBoundingClientRect()
            const dock = currentTarget.closest('.dock')?.getBoundingClientRect()
            void run({
              type: 'open-profiles',
              x: rect.x,
              y: dock?.y ?? rect.y,
              width: rect.width,
              height: dock?.height ?? rect.height,
            })
          }}
        >
          <ProfileAvatar profile={profile} avatar={profile.avatar} size="sm" />
          {showProfileLabel && <span className="profile-pill-name">{profile.name}</span>}
        </button>
        <button
          type="button"
          className="icon more"
          data-menu-trigger=""
          aria-label={words.menu}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title={words.menu}
          onMouseDown={(event) => {
            event.preventDefault()
          }}
          onClick={({ currentTarget }) => {
            const anchor = currentTarget.closest('.dock') ?? currentTarget
            const { x, y, width, height } = anchor.getBoundingClientRect()
            void run({ type: 'open-menu', x, y, width, height })
          }}
        >
          {MENU}
        </button>
      </div>
    </div>
  )
}
