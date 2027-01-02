import type { ProfileWaiting, RoutingRequest, RoutingResult } from './agent-routing.ts'
import type { ProjectsApi } from './project-rules.ts'
import type { PageSecurity } from './address.ts'
import type {
  PermissionAnswer,
  PermissionPrompt,
  ShareChoice,
  ShareSource,
  SiteRule,
} from './permissions.ts'
import type { AgentState } from './agents.ts'
import type {
  Bookmark,
  BookmarkDropPosition,
  BookmarkEditorState,
  BookmarkFolder,
  BookmarkItem,
} from './bookmarks.ts'
import type { DownloadItemInfo, DownloadsSummary } from './downloads.ts'
import type { ExtensionActionItem, ExtensionInfo, InstallExtensionResult } from './extensions.ts'
import type { HudBounds } from './hud.ts'
import type { Language } from './i18n/languages.ts'
import type {
  FillOffer,
  LoginAnswer,
  LoginForm,
  AgentPermission,
  LoginInfo,
  LoginPrompt,
  SiteInfo,
  SeenPassword,
} from './logins.ts'
import type { ProfileColor, ProfileSummary } from './profiles.ts'
import type { AgentAttentionMode, Settings } from './settings.ts'
import type { SettingsSection } from './settings-screens.ts'
import type { Suggestion, SuggestionList, Visit, VisitedBy } from './visits.ts'

export type {
  AgentAttentionMode,
  ExtensionActionItem,
  ExtensionInfo,
  InstallExtensionResult,
  ProfileColor,
  ProfileSummary,
}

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
  /** The page came by an exception that is no longer there. */
  isTakenBack?: boolean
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
  /** Marked for an exception already taken back, which the page may have come by. */
  isTakenBack?: boolean
  /** Invalid certificate blocking this tab, if any. */
  certificateError: CertificateProblem | null
  /** The agent the tab belongs to; null for the person's own tabs. */
  agentId: string | null
  /** The account whose separate sign-in this tab uses, if any. */
  account: string | null
  /** Leaves nothing behind: no history, and its own sign-ins only until it closes. */
  isPrivate: boolean
  /** `account` is a sign-in an agent made for a test: nothing of it is saved. */
  isTemporary?: boolean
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
  /** Current page zoom level as a percentage (default 100). */
  zoomPercent: number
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
  /** Times a screen was asked for, also the one already open: each time its group opens. */
  asked: number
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

/** Live cross-window drop preview shown on a same-profile target window's tab strip. */
export interface TabDropPreview {
  /** Clamped insertion slot index (`0..tabs.length`) respecting pinned/agent/normal zones. */
  index: number
  /** Title of the tab hovering over this window's strip. */
  title: string
}

/** Snapshot pushed from main to the translucent `#tab-ghost` floating preview window. */
export interface TabGhostState {
  title: string
  /** Cached favicon data URL (`data:image/...`), or empty string when none is cached. */
  icon: string
  /** Saved account name for non-private account tabs, or null. */
  account: string | null
  isPrivate: boolean
  /** Owning agent color CSS string for agent tabs, or null. */
  agentColor: string | null
  /** True while hovering a same-profile target window's tab strip (docking preview active). */
  docking: boolean
  /** True when dropping on open desktop space will materialize a new browser window. */
  canCreateWindow: boolean
  /** Active UI language so localized labels (e.g. "New Window") match the browser UI. */
  language: Language
}

export interface BrowserState extends TabsState {
  settings: Settings
  /** Global agent attention preference (`app.json`). */
  agentAttention: AgentAttentionMode
  /** Whether a soft alert sound plays when an agent needs the person (`app.json`). */
  agentAlertSound: boolean
  /** The one in use, also when the settings leave it to the system. */
  language: Language
  /** The browser's own tab, if it is open; `active` when it is the one on screen. */
  settingsTab: SettingsTab | null
  prompt: PermissionPrompt | null
  siteRules: SiteRule[]
  /** Origins whose certificate warning the person went past, until the browser closes. */
  certificateExceptions: string[]
  logins: LoginInfo[]
  /** Every "always" given to agents in this profile. */
  agentPermissions: AgentPermission[]
  sites: SiteInfo[]
  /** False while the system has not let the browser read the accounts. */
  accountsOpen: boolean
  /** False when the saved accounts are there and could not be read. */
  accountsReadable: boolean
  /** They cannot be read only because the system keyring is closed. */
  accountsNeedKeyring: boolean
  /** Anyone who has their file can read them: it was written without a keyring. */
  accountsExposed: boolean
  loginPrompt: LoginPrompt | null
  /** An account an agent asked for, for the person to fill in. */
  loginDraft: LoginForm | null
  agents: AgentState[]
  /** The tab of this window that was just brought to the person; `nth` tells one time from the next. */
  arrival: { tabId: number; nth: number } | null
  /** Shown under the address being typed. */
  suggestions: SuggestionList | null
  /** The saved accounts shown next to the field of a sign-in. */
  fill: FillOffer | null
  /** Finding text in the page, while it is open. */
  find: FindState | null
  /** Connection security popover details, while it is open. */
  siteInfo: SiteInfoState | null
  /** Whether the flat browser menu popover (`#menu`) is currently open. */
  menuOpen: boolean
  historyVersion: number
  bookmarksVersion: number
  /** Goes up when the list of project folders changes. */
  projectRulesVersion: number
  /** Agents with no profile yet, of the whole browser: the same in every window. */
  waitingForProfile: ProfileWaiting[]
  /** Whether this window shows their card: the one used last, of any profile. */
  profileCardHere: boolean
  bookmarkItems: BookmarkItem[]
  /** The bookmark folder currently open in its dropdown overlay, or null when closed. */
  openBookmarkFolder: BookmarkFolder | null
  /** Bookmark editor popover state, or null when closed. */
  bookmarkEditor: BookmarkEditorState | null
  downloadsVersion: number
  downloadsSummary: DownloadsSummary
  /** Whether the quick-access downloads popover is open below the toolbar. */
  downloadsOpen: boolean
  extensionsVersion: number
  extensionActions: ExtensionActionItem[]
  panelOpen: boolean
  isFullScreen: boolean
  update: UpdateState
  /** Shown when a 2FA sign-in detects a large clock difference with the site. */
  clockWarning: ClockWarning | null
  /** Live bounds of the agent HUD overlay inside the window, or null when hidden. */
  hudBounds: HudBounds | null
  /** True when another same-profile window is currently eligible as a tab-docking target. */
  hasOtherProfileWindow: boolean
  /** Insertion slot index in this window's tab strip while another window's tab hovers over it, or null. */
  tabDropIndex: number | null
  /** Live cross-window drop preview while another window's tab hovers over this window, or null. */
  tabDropPreview: TabDropPreview | null
  /** Tab ID currently torn off from this window into a floating drag ghost, or null. */
  tornOffTabId: number | null
  /** Active profile of this browser window. */
  profile: ProfileSummary
  /** All configured browser profiles with live open window counts. */
  profiles: ProfileSummary[]
  /** Whether the profile switcher popover (`#profiles`) is open in this window. */
  profilesOpen: boolean
}

/** An agent program installed on this computer. */
export interface AgentApp {
  id: string
  name: string
  kind: 'terminal' | 'desktop' | 'editor'
  connected: boolean
}

export type TabCommand =
  | { type: 'new-tab'; isPrivate?: boolean; url?: string }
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
  | { type: 'open-bookmark-editor'; x?: number; y?: number; width?: number; height?: number }
  | { type: 'close-bookmark-editor'; restoreFocus?: boolean }
  | {
      type: 'update-bookmark'
      id: string
      title: string
      folderId: string | null
      newFolderName?: string
    }
  | { type: 'rename-bookmark'; id: string; title: string }
  | { type: 'rename-bookmark'; url: string; title: string }
  | { type: 'remove-bookmark'; url: string }
  | { type: 'set-bookmarks-bar'; show: boolean }
  | { type: 'create-bookmark-folder'; name: string; moveBookmarkId?: string }
  | { type: 'rename-bookmark-folder'; id: string; name: string }
  | { type: 'delete-bookmark-item'; id: string; folderId?: string }
  | {
      type: 'move-bookmark-item'
      id: string
      fromFolderId?: string
      toFolderId?: string
      targetId?: string
      position?: BookmarkDropPosition
    }
  | { type: 'open-bookmark-folder'; id: string; x: number; width: number }
  | { type: 'close-bookmark-folder' }
  | { type: 'open-bookmark-menu'; id?: string; folderId?: string; x: number; y: number }
  | { type: 'pause-download'; id: number }
  | { type: 'resume-download'; id: number }
  | { type: 'cancel-download'; id: number }
  | { type: 'open-download'; id: number }
  | { type: 'show-download'; id: number }
  | { type: 'copy-download-link'; id: number }
  | { type: 'remove-download'; id: number }
  | { type: 'clear-downloads' }
  | { type: 'mark-downloads-seen' }
  | { type: 'open-downloads-popover'; x?: number; y?: number; width?: number; height?: number }
  | { type: 'close-downloads-popover'; restoreFocus?: boolean }
  | { type: 'downloads-popover-size'; height: number }
  | { type: 'toggle-extension'; id: string; enabled: boolean }
  | { type: 'remove-extension'; id: string }
  | { type: 'open-extension-options'; id: string }
  | {
      type: 'activate-extension'
      id: string
      x: number
      y: number
      width: number
      height: number
      button: 'left' | 'right'
    }
  | { type: 'open-web-store' }
  | { type: 'save-settings'; settings: Settings }
  | { type: 'set-agent-attention'; mode: AgentAttentionMode }
  | { type: 'set-agent-alert-sound'; enabled: boolean }
  | { type: 'set-ask-where-to-save'; ask: boolean }
  | { type: 'toggle-ad-block-site'; host: string }
  | { type: 'remove-ad-block-allow'; host: string }
  | { type: 'clear-data' }
  | { type: 'answer-permission'; id: number; answer: PermissionAnswer }
  | { type: 'share'; id: number; choice: ShareChoice }
  | { type: 'forget-permission'; rule: SiteRule }
  | { type: 'toggle-panel' }
  /** Flat browser popover menu, anchored to the toolbar button when bounds are given. */
  | { type: 'open-menu'; x?: number; y?: number; width?: number; height?: number }
  | { type: 'close-menu'; restoreFocus?: boolean }
  | { type: 'toggle-full-screen' }
  | { type: 'new-window'; url?: string }
  | { type: 'close-window' }
  | { type: 'move-tab-to-new-window'; id: number }
  | { type: 'move-tab-to-window'; id: number; targetWindowId: number; index?: number }
  | {
      type: 'tab-drag-start'
      id: number
      screenX: number
      screenY: number
      grabOffsetX?: number
      grabOffsetY?: number
    }
  | { type: 'tab-drag-move'; screenX: number; screenY: number }
  | { type: 'tab-drag-end'; screenX: number; screenY: number }
  | { type: 'tab-drag-cancel' }
  | { type: 'quit' }
  /** The kinds of tab there are to open. */
  | { type: 'open-tab-menu'; x: number; y: number }
  /** Context menu for a tab in the strip. */
  | { type: 'open-tab-context-menu'; id: number; x: number; y: number }
  /** Closes the active screen (settings, or active tab unless it is pinned). */
  | { type: 'close-active-tab' }
  | { type: 'toggle-site-info'; x: number; y: number; width: number; height: number }
  | { type: 'close-site-info' }
  | { type: 'revoke-certificate'; tabId: number }
  | { type: 'revoke-certificate-origin'; origin: string }
  | { type: 'hud-size'; height: number; width?: number }
  | { type: 'hud-compact'; compact: boolean }
  | { type: 'hud-drag'; dx: number; dy: number }
  | { type: 'hud-drop'; instant?: boolean }
  | { type: 'hud-drag-cancel'; instant?: boolean }
  | {
      type:
        | 'ask-size'
        | 'find-size'
        | 'update-size'
        | 'security-size'
        | 'bookmarks-folder-size'
        | 'bookmark-editor-size'
        | 'menu-size'
        | 'profiles-size'
      height: number
    }
  | { type: 'write-to-support' }
  | { type: 'check-updates' | 'install-update' | 'open-release' | 'put-away-update' }
  | { type: 'dismiss-clock-warning' }
  | { type: 'pause-agent'; id: string; paused: boolean }
  | { type: 'resolve-agent'; id: string }
  /** From the card of an agent it only opens the panel; the toolbar pill also closes it. */
  | { type: 'focus-waiting-agent'; agentId?: string; fromCard?: true }
  | { type: 'release-tabs'; agentId: string }
  | { type: 'answer-login'; id: number; answer: LoginAnswer }
  /** Shows the copy of a file of the card `id`, by its place on it. */
  | { type: 'show-asked-file'; id: number; index: number }
  | { type: 'save-login'; form: LoginForm; allowAgent: boolean }
  | { type: 'drop-login-draft' }
  /** `address` moves the site, with its accounts, when it is another one. */
  | { type: 'save-site'; site: SiteInfo; address: string }
  | { type: 'remove-login'; id: string }
  /** The person throws away the passwords set aside for one account, as listed at `revision`. */
  | { type: 'clear-set-aside-passwords'; id: string; revision: number }
  /** `id` of an `AgentPermission`. */
  | { type: 'remove-agent-permission'; id: string }
  | { type: 'open-login'; id: string }
  | { type: 'switch-profile'; profileId: string }
  | { type: 'create-profile'; name: string; color: ProfileColor; avatar?: string | null }
  | {
      type: 'update-profile'
      profileId: string
      name?: string
      color?: ProfileColor
      avatar?: string | null
    }
  | { type: 'delete-profile'; profileId: string }
  | { type: 'open-profiles'; x?: number; y?: number; width?: number; height?: number }
  | { type: 'close-profiles'; restoreFocus?: boolean }

export type ImportPasswordsError =
  'too-large' | 'unreadable' | 'no-columns' | 'vault-locked' | 'no-keyring'

/** Outcome of importing accounts from a CSV file; contains counts and error codes only, never secrets. */
export interface ImportPasswordsResult {
  added: number
  skipped: number
  failed: number
  error?: ImportPasswordsError
}

/** Inline UI action requested from a native bookmark context menu. */
export type BookmarkUiAction =
  | { type: 'new-folder' }
  | { type: 'rename-folder'; id: string }
  | { type: 'rename-link'; id: string; folderId?: string }

/** What the browser's own screens send: a command, or what only they know. */
export type UiCommand =
  | BrowserCommand
  /** Where the middle of each tab is on screen, for a tab dragged from another window. */
  | { type: 'tab-strip-layout'; centers: [id: number, x: number][] }

export interface BrowserApi {
  /** Which profile each project folder uses. */
  projects: ProjectsApi
  /** Answers a waiting agent, or moves one. */
  routing: (request: RoutingRequest) => Promise<RoutingResult>
  getState: () => Promise<BrowserState>
  /** Resolves with what a command says back: a `StillAllowed` for `remove-agent-permission`. */
  run: (command: UiCommand) => Promise<unknown>
  /** A small picture of a tab, as a data URL; empty when there is nothing to show. */
  preview: (tabId: number) => Promise<string>
  /** The picture of the site in a tab, as a data URL. */
  icon: (tabId: number) => Promise<string>
  history: (text: string, by: VisitedBy) => Promise<Visit[]>
  bookmarks: () => Promise<Bookmark[]>
  downloads: () => Promise<DownloadItemInfo[]>
  retryDownload: (id: number) => Promise<boolean>
  extensions: () => Promise<ExtensionInfo[]>
  installExtension: (input: string) => Promise<InstallExtensionResult>
  loadUnpackedExtension: (dir?: string) => Promise<InstallExtensionResult | null>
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
  onAgentChime: (listener: () => void) => () => void
  onBookmarkAction: (listener: (action: BookmarkUiAction) => void) => () => void
  onTabGhost: (listener: (ghost: TabGhostState | null) => void) => () => void
}

/** Height of the browser's own toolbar; the page is laid out below it. */
export const TOOLBAR_HEIGHT = 88
/** Height of the optional bookmarks bar below the address bar. */
export const BOOKMARKS_BAR_HEIGHT = 32
/** Total chrome height at the top of the window, including the bookmarks bar when shown. */
export const toolbarHeightOf = (showBookmarksBar: boolean): number =>
  TOOLBAR_HEIGHT + (showBookmarksBar ? BOOKMARKS_BAR_HEIGHT : 0)
/** Its upper row, with the tabs and the buttons of the window. */
export const TAB_ROW_HEIGHT = 42
export const PANEL_WIDTH = 320
/** Room around an agent's page for the frame in its colour. */
export const AGENT_FRAME = 3
