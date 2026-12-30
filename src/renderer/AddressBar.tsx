import { useEffect, useRef } from 'react'
import { isLocalHost } from '../shared/address.ts'
import type { AgentState } from '../shared/agents.ts'
import type { DownloadsSummary } from '../shared/downloads.ts'
import { settingsAddress, siteHostOf, type SettingsSection } from '../shared/settings.ts'
import type { TabState } from '../shared/types.ts'
import {
  BACK,
  CLOSE,
  CODE,
  DOWNLOAD,
  FORWARD,
  MASK,
  MORE,
  RELOAD,
  SHIELD,
  SHIELD_OFF,
  SLIDERS,
  STAR,
  WARN,
} from './icons.tsx'
import { AddressInput } from './AddressInput.tsx'
import { AgentPill } from './AgentPill.tsx'
import { Initials } from './Monogram.tsx'
import { useBookmarks } from './useBookmarks.ts'
import { keptAddress } from '../shared/bookmarks.ts'
import { IS_MAC } from './system.ts'
import { useText } from './text.ts'

const RING_RADIUS = 10
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

interface Props {
  tab: TabState | undefined
  tabs: TabState[]
  agents: AgentState[]
  panelOpen: boolean
  siteInfoOpen: boolean
  /** The area of the settings on screen, if they are. */
  settings: SettingsSection | null
  bookmarksVersion: number
  downloadsSummary: DownloadsSummary
  adBlockEnabled: boolean
}

export function AddressBar({
  tab,
  tabs,
  agents,
  panelOpen,
  siteInfoOpen,
  settings,
  bookmarksVersion,
  downloadsSummary,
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
    const isBypassedCert = isBadCert && tab !== undefined && tab.certificateError === null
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
          const { x, y, width, height } = currentTarget.getBoundingClientRect()
          void run({ type: 'toggle-site-info', x, y, width, height })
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
  const downloadProgress = downloadsSummary.progress
  const isIndeterminate = hasActiveDownloads && downloadProgress === null

  useEffect(() => window.browser.onFocusAddress(() => input.current?.focus()), [])

  return (
    <div className="address-row">
      <button
        className="icon"
        aria-label={words.back}
        disabled={!tab?.canGoBack}
        onClick={() => void run({ type: 'back' })}
      >
        {BACK}
      </button>
      <button
        className="icon"
        aria-label={words.forward}
        disabled={!tab?.canGoForward}
        onClick={() => void run({ type: 'forward' })}
      >
        {FORWARD}
      </button>
      <button
        className="icon"
        aria-label={tab?.loading ? words.stop : words.reload}
        disabled={!tab}
        onClick={() => void run({ type: tab?.loading ? 'stop' : 'reload' })}
      >
        {tab?.loading ? CLOSE : RELOAD}
      </button>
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
      {page !== null && (
        <button
          className="icon star"
          aria-label={words.addBookmark}
          aria-pressed={isMarked}
          title={isMarked ? words.removeBookmark : words.addBookmark}
          onClick={() => void run({ type: 'toggle-bookmark' })}
        >
          {STAR}
        </button>
      )}
      {tab?.isPrivate && (
        <span className="signed-as private" title={newTab.privateErased}>
          {MASK}
          <span className="label">{common.privateTab}</span>
        </span>
      )}
      {tab?.account != null && (
        <span className="signed-as" title={words.onlyFor(tab.account)}>
          <Initials account={tab.account} />
          <span className="label">{tab.account}</span>
        </span>
      )}
      <div className="dock">
        <AgentPill tabs={tabs} agents={agents} open={panelOpen} />
        <span className="divider" />
        <button
          className={
            hasActiveDownloads
              ? isIndeterminate
                ? 'icon downloads-button active indeterminate'
                : 'icon downloads-button active'
              : 'icon downloads-button'
          }
          aria-label={words.downloads}
          aria-pressed={settings === 'downloads'}
          title={words.downloads}
          onClick={() => void run({ type: 'open-settings', section: 'downloads' })}
        >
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
                strokeDashoffset={
                  downloadProgress === null ? 0 : RING_CIRCUMFERENCE * (1 - downloadProgress)
                }
              />
            </svg>
          )}
          {DOWNLOAD}
          {hasActiveDownloads && (
            <span className="downloads-badge" aria-hidden="true">
              {downloadsSummary.active}
            </span>
          )}
        </button>
        <button
          className="icon"
          aria-label={words.devtools}
          title={words.devtools}
          onClick={() => void run({ type: 'devtools' })}
        >
          {CODE}
        </button>
        <button
          className="icon"
          aria-label={common.settings}
          aria-pressed={settings !== null && settings !== 'downloads'}
          title={common.settings}
          onClick={() => void run({ type: 'open-settings' })}
        >
          {SLIDERS}
        </button>
        {!IS_MAC && (
          <button
            className="icon more"
            aria-label={words.menu}
            aria-haspopup="menu"
            title={words.menu}
            onClick={({ currentTarget }) => {
              const { left, bottom } = currentTarget.getBoundingClientRect()
              void run({ type: 'open-menu', x: left, y: bottom + 6 })
            }}
          >
            {MORE}
          </button>
        )}
      </div>
    </div>
  )
}
