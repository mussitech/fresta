import type { PageSecurity } from './address.ts'
import type {
  PermissionAnswer,
  PermissionPrompt,
  ShareChoice,
  ShareSource,
  SiteRule,
} from './permissions.ts'
import type { AgentState } from './agents.ts'
import type { Bookmark } from './bookmarks.ts'
import type { DownloadItemInfo, DownloadsSummary } from './downloads.ts'
import type { HudBounds } from './hud.ts'
import type { Language } from './i18n/languages.ts'
import type {
  FillOffer,
  LoginAnswer,
  LoginForm,
  LoginInfo,
  LoginPrompt,
  SiteInfo,
  SeenPassword,
} from './logins.ts'
import type { Settings, SettingsSection } from './settings.ts'
import type { Suggestion, SuggestionList, Visit, VisitedBy } from './visits.ts'

/** Details of an invalid certificate blocking a tab, without raw key material or fingerprints. */
export interface CertificateProblem {
  host: string
  url: string
  error: string
  issuer: string
}

/** Display summary of a site's TLS certificate, never containing raw PEM data. */
export interface SiteCertificate {
  subject: string
  issuer: string
  /** Milliseconds since Unix epoch. */
  validFrom: number
  /** Milliseconds since Unix epoch. */
  validTo: number
  fingerprint: string
  serialNumber: string
}

/** Connection security details shown in the popover anchored to the address bar. */
export interface SiteInfoState {
  tabId: number
  host: string
  security: Exclude<PageSecurity, 'neutral'>
  certificate: SiteCertificate | null
  error: string | null
}

export interface TabState {
  id: number
  title: string
  url: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  /** Why the page could not be opened, if it could not. */
  error: string | null
  /** Security level of the page: neutral, secure, insecure (HTTP) or bad-cert. */
  security: PageSecurity
  /** Invalid certificate blocking this tab, if any. */
  certificateError: CertificateProblem | null
  /** The agent the tab belongs to; null for the person's own tabs. */
  agentId: string | null
  /** The account whose separate sign-in this tab uses, if any. */
  account: string | null
  /** Leaves nothing behind: no history, and its own sign-ins only until it closes. */
  isPrivate: boolean
  /** Changes with the picture of the site; 0 while there is none. */
  icon: number
  /** Number of ad and tracker requests blocked on the current page. */
  blocked: number
  /** Whether ad blocking is paused for this tab's current site (session-scoped when private). */
  adBlockPaused: boolean
  /** Pinned tabs sit compactly at the start of the strip and stay open on Cmd/Ctrl+W. */
  pinned: boolean
  /** Whether the page is currently playing audio. */
  audible: boolean
  /** Whether the tab's audio is muted. */
  muted: boolean
}

export interface TabsState {
  tabs: TabState[]
  activeId: number | null
}

/** What was found in the page; empty until something was looked for. */
export interface FindState {
  matches?: number
  /** Which match is marked, from 1. */
  current?: number
}

export interface SettingsTab {
  section: SettingsSection
  active: boolean
}

/** Notice shown when the computer clock differs noticeably from a site's clock during 2FA. */
export interface ClockWarning {
  /** Server time minus local time, in milliseconds (positive = local clock is behind). */
  offsetMs: number
  host: string
}

/** `off`: this copy cannot update itself. `by-hand`: the person installs it, from the site. */
export type UpdateState =
  | { step: 'off' | 'idle' | 'checking' | 'latest' | 'failed' }
  | { step: 'downloading'; version: string }
  /** `isAnnounced` until the person puts the card away. */
  | { step: 'ready' | 'by-hand'; version: string; isAnnounced: boolean }

export interface BrowserState extends TabsState {
  settings: Settings
  /** The one in use, also when the settings leave it to the system. */
  language: Language
  /** The browser's own tab, if it is open; `active` when it is the one on screen. */
  settingsTab: SettingsTab | null
  prompt: PermissionPrompt | null
  siteRules: SiteRule[]
  logins: LoginInfo[]
  sites: SiteInfo[]
  /** False while the system has not let the browser read the accounts. */
  accountsOpen: boolean
  loginPrompt: LoginPrompt | null
  /** An account an agent asked for, for the person to fill in. */
  loginDraft: LoginForm | null
  agents: AgentState[]
  /** Shown under the address being typed. */
  suggestions: SuggestionList | null
  /** The saved accounts shown next to the field of a sign-in. */
  fill: FillOffer | null
  /** Finding text in the page, while it is open. */
  find: FindState | null
  /** Connection security popover details, while it is open. */
  siteInfo: SiteInfoState | null
  historyVersion: number
  bookmarksVersion: number
  downloadsVersion: number
  downloadsSummary: DownloadsSummary
  panelOpen: boolean
  isFullScreen: boolean
  update: UpdateState
  /** Shown when a 2FA sign-in detects a large clock difference with the site. */
  clockWarning: ClockWarning | null
  /** Live bounds of the agent HUD overlay inside the window, or null when hidden. */
  hudBounds: HudBounds | null
}

/** An agent program installed on this computer. */
export interface AgentApp {
  id: string
  name: string
  kind: 'terminal' | 'desktop' | 'editor'
  connected: boolean
}

export type TabCommand =
  | { type: 'new-tab'; isPrivate?: boolean }
  | { type: 'reopen-tab' }
  /** As they stand on the strip; -1 is the last one. */
  | { type: 'select-place'; place: number }
  | { type: 'step-tab'; step: -1 | 1 }
  | { type: 'close-tab'; id: number }
  | { type: 'close-other-tabs'; id: number }
  | { type: 'duplicate-tab'; id: number }
  | { type: 'pin-tab'; id: number; pinned?: boolean }
  | { type: 'mute-tab'; id: number; muted?: boolean }
  | { type: 'move-tab'; id: number; targetId: number; position: 'before' | 'after' }
  | { type: 'select-tab'; id: number }
  | { type: 'navigate'; input: string }
  | { type: 'back' }
  | { type: 'forward' }
  | { type: 'reload'; fresh?: boolean }
  | { type: 'print' }
  | { type: 'stop' }
  | { type: 'devtools' }
  | { type: 'zoom'; step: -1 | 0 | 1 }
  | { type: 'allow-certificate'; tabId: number }
  | { type: 'leave-insecure'; tabId: number }

/** Where the address is typed, inside the window. */
export interface Field {
  x: number
  y: number
  width: number
  height: number
}

export type BrowserCommand =
  | TabCommand
  | { type: 'open-settings'; section?: SettingsSection }
  | { type: 'close-settings' }
  | { type: 'suggest'; list: SuggestionList; field: Field }
  | { type: 'suggest'; list: null }
  | { type: 'fill-login'; id: string }
  | { type: 'find-open' | 'find-close' }
  | { type: 'find'; text: string }
  | { type: 'find-step'; forward: boolean }
  | { type: 'remove-visit'; id: number }
  | { type: 'clear-history' }
  /** The page on screen. */
  | { type: 'toggle-bookmark' }
  | { type: 'rename-bookmark'; url: string; title: string }
  | { type: 'remove-bookmark'; url: string }
  | { type: 'pause-download'; id: number }
  | { type: 'resume-download'; id: number }
  | { type: 'cancel-download'; id: number }
  | { type: 'open-download'; id: number }
  | { type: 'show-download'; id: number }
  | { type: 'copy-download-link'; id: number }
  | { type: 'retry-download'; id: number }
  | { type: 'remove-download'; id: number }
  | { type: 'clear-downloads' }
  | { type: 'save-settings'; settings: Settings }
  | { type: 'toggle-ad-block-site'; host: string }
  | { type: 'remove-ad-block-allow'; host: string }
  | { type: 'clear-data' }
  | { type: 'answer-permission'; id: number; answer: PermissionAnswer }
  | { type: 'share'; id: number; choice: ShareChoice }
  | { type: 'forget-permission'; rule: SiteRule }
  | { type: 'toggle-panel' }
  /** The menus, where the system has no bar for them. */
  | { type: 'open-menu'; x: number; y: number }
  /** The kinds of tab there are to open. */
  | { type: 'open-tab-menu'; x: number; y: number }
  /** Context menu for a tab in the strip. */
  | { type: 'open-tab-context-menu'; id: number; x: number; y: number }
  /** Closes the active screen (settings, or active tab unless it is pinned). */
  | { type: 'close-active-tab' }
  | { type: 'toggle-site-info'; x: number; y: number; width: number; height: number }
  | { type: 'close-site-info' }
  | { type: 'revoke-certificate'; tabId: number }
  | { type: 'hud-size'; height: number; width?: number }
  | { type: 'hud-compact'; compact: boolean }
  | { type: 'hud-drag'; dx: number; dy: number }
  | { type: 'hud-drop'; instant?: boolean }
  | { type: 'hud-drag-cancel'; instant?: boolean }
  | {
      type: 'ask-size' | 'find-size' | 'update-size' | 'security-size'
      height: number
    }
  | { type: 'write-to-support' }
  | { type: 'check-updates' | 'install-update' | 'open-release' | 'put-away-update' }
  | { type: 'dismiss-clock-warning' }
  | { type: 'pause-agent'; id: string; paused: boolean }
  | { type: 'resolve-agent'; id: string }
  | { type: 'release-tabs'; agentId: string }
  | { type: 'answer-login'; id: number; answer: LoginAnswer }
  | { type: 'save-login'; form: LoginForm; allowAgent: boolean }
  | { type: 'drop-login-draft' }
  /** `address` moves the site, with its accounts, when it is another one. */
  | { type: 'save-site'; site: SiteInfo; address: string }
  | { type: 'remove-login'; id: string }
  | { type: 'revoke-login'; id: string; agent: string }
  | { type: 'open-login'; id: string }

export type ImportPasswordsError = 'too-large' | 'unreadable' | 'no-columns' | 'vault-locked'

/** Outcome of importing accounts from a CSV file; contains counts and error codes only, never secrets. */
export interface ImportPasswordsResult {
  added: number
  skipped: number
  failed: number
  error?: ImportPasswordsError
}

export interface BrowserApi {
  getState: () => Promise<BrowserState>
  run: (command: BrowserCommand) => Promise<void>
  /** A small picture of a tab, as a data URL; empty when there is nothing to show. */
  preview: (tabId: number) => Promise<string>
  /** The picture of the site in a tab, as a data URL. */
  icon: (tabId: number) => Promise<string>
  history: (text: string, by: VisitedBy) => Promise<Visit[]>
  bookmarks: () => Promise<Bookmark[]>
  downloads: () => Promise<DownloadItemInfo[]>
  suggest: (text: string) => Promise<Suggestion[]>
  /** The screens and windows to share; null when the system has to be asked first. */
  shareSources: () => Promise<ShareSource[] | null>
  agentApps: () => Promise<AgentApp[]>
  connectAgentApp: (id: string) => Promise<void>
  /** Asks who is at the computer first; null when it is not the owner, or they gave up. */
  seePassword: (loginId: string) => Promise<SeenPassword | null>
  copyPassword: (loginId: string) => Promise<boolean>
  /** Lets the person pick a CSV file and import its passwords; null when cancelled. */
  importPasswords: () => Promise<ImportPasswordsResult | null>
  onState: (listener: (state: BrowserState) => void) => () => void
  onFocusAddress: (listener: () => void) => () => void
}

/** Height of the browser's own toolbar; the page is laid out below it. */
export const TOOLBAR_HEIGHT = 88
/** Its upper row, with the tabs and the buttons of the window. */
export const TAB_ROW_HEIGHT = 42
export const PANEL_WIDTH = 320
/** Room around an agent's page for the frame in its colour. */
export const AGENT_FRAME = 3
