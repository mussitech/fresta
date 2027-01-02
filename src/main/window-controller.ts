import { constants, open, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import {
  app,
  BrowserWindow,
  dialog,
  session,
  shell,
  type BrowserWindowConstructorOptions,
  type Event as ElectronEvent,
  type Input,
  type InputEvent,
  type MouseInputEvent,
  type Rectangle,
  type Session,
  type WebContents,
} from 'electron'
import { hostOf, isLocalHost, parseWebUrl, resolveAddress } from '../shared/address.ts'
import { keptAddress, type BookmarkEditorAnchor } from '../shared/bookmarks.ts'
import type { PopoverAnchor } from '../shared/downloads.ts'
import {
  CHROME_WEB_STORE_URL,
  EXTENSIONS_DISABLED_ERROR,
  EXTENSIONS_ENABLED,
} from '../shared/extensions.ts'
import { isAgentPrompt, type LoginForm, type LoginPrompt } from '../shared/logins.ts'
import { questionOf, type PermissionPrompt, type ShareSource } from '../shared/permissions.ts'
import {
  DEFAULT_PROFILE_ID,
  isPartitionOwnedByProfile,
  isValidAccountId,
  isValidProfileId,
  parsePartitionOwner,
  partitionOfAccount,
  partitionOfProfile,
  type ProfileColor,
  type ProfilesPopoverAnchor,
  type ProfileSummary,
} from '../shared/profiles.ts'
import {
  normalizeAdBlockHost,
  parseAppSettings,
  SEARCH_ENGINES,
  siteHostOf,
} from '../shared/settings.ts'
import {
  activeSettingsSection,
  type SettingsSection,
  settingsSectionOf,
} from '../shared/settings-screens.ts'
import {
  PANEL_WIDTH,
  TAB_ROW_HEIGHT,
  toolbarHeightOf,
  type BrowserCommand,
  type BrowserState,
  type ClockWarning,
  type ExtensionInfo,
  type ImportPasswordsResult,
  type InstallExtensionResult,
  type SettingsTab,
  type TabDropPreview,
} from '../shared/types.ts'
import type { SuggestionList } from '../shared/visits.ts'
import {
  collectWaitingAgentTargets,
  firstQuestions,
  nextRequest,
  requestsOf,
} from './agent-attention.ts'
import type { AgentRouter } from './agent-router.ts'
import type { Agent } from './agents/agents.ts'
import type { AppContext, UpdatesLike } from './app-context.ts'
import {
  askPlace,
  bookmarkEditorPlace,
  bookmarksFolderPlace,
  Cards,
  downloadsPlace,
  findPlace,
  hudArea,
  hudPlace,
  menuPlace,
  profilesPlace,
  securityPlace,
  updatePlace,
} from './cards.ts'
import { isViewingDownloads as checkViewingDownloads } from './downloads.ts'
import { clearBrowsingData, erasuresOf, removeLogin } from './legacy-copies.ts'
import { DropList, heightOf } from './drop-list.ts'
import { ExtensionManager, isEscapeInputEvent } from './extensions.ts'
import { Finder } from './finder.ts'
import { HIDDEN, QUIET, STARTED_BY_AGENT } from './hidden.ts'
import { texts } from './language.ts'
import { installMenu, openBookmarkContextMenu, openTabContextMenu, openTabMenu } from './menu.ts'
import type { ProfileContext } from './profile-context.ts'
import { savedPartitionsForProfile } from './profiles.ts'
import {
  DEFAULT_WINDOW_HEIGHT,
  DEFAULT_WINDOW_WIDTH,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  normalBoundsOf,
  type PastPage,
  type SavedSession,
  type WindowBounds,
} from './saved-tabs.ts'
import { give, listSources, streamsOf } from './screen-share.ts'
import { writeToSupport } from './support.ts'
import type { TabDragStartInput, TabDragTabMeta } from './tab-drag.ts'
import { Tabs, type TransferredTab } from './tabs.ts'
import type { TabTransferDestination } from './window-manager.ts'
import { MAX_CSV_BYTES, parsePasswordCsv } from './vault/csv.ts'
import type { LoginPromptTarget } from './vault/prompt-targets.ts'
import { LoginFiller } from './vault/login-filler.ts'
import { systemCipher } from './vault/system-cipher.ts'

/** Electron 45 clears `view.webContents` to `undefined` once its WebContents is destroyed. */
const pageOfView = (view: { readonly webContents?: WebContents }): WebContents | undefined =>
  view.webContents

/** The browser's own screens never go anywhere else. */
function lockToOwnPage(contents: WebContents): void {
  contents.on('will-navigate', (event) => {
    event.preventDefault()
  })
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
}

const CSV_READ_CHUNK_BYTES = 64 * 1024
/** Delay (ms) before closing a window triggered by a renderer `run` IPC so its cross-process reply finishes cleanly. */
const WINDOW_CLOSE_DEFER_MS = 25

/** Reads a regular CSV file via a single handle with a hard byte cap, avoiding TOCTOU races. */
async function readCsvFile(
  filePath: string,
  maxBytes: number,
): Promise<{ text: string } | { error: 'too-large' | 'unreadable' }> {
  const flags = process.platform === 'win32' ? 'r' : constants.O_RDONLY | constants.O_NONBLOCK
  let handle: FileHandle
  try {
    handle = await open(filePath, flags)
  } catch {
    return { error: 'unreadable' }
  }
  try {
    const info = await handle.stat()
    if (!info.isFile()) return { error: 'unreadable' }
    if (info.size > maxBytes) return { error: 'too-large' }

    const limit = maxBytes + 1
    const scratch = Buffer.allocUnsafe(Math.min(CSV_READ_CHUNK_BYTES, limit))
    const decoder = new StringDecoder('utf8')
    const parts: string[] = []
    let total = 0
    while (total < limit) {
      const toRead = Math.min(scratch.byteLength, limit - total)
      const { bytesRead } = await handle.read(scratch, 0, toRead, null)
      if (bytesRead === 0) break
      total += bytesRead
      if (total > maxBytes) return { error: 'too-large' }
      parts.push(decoder.write(scratch.subarray(0, bytesRead)))
    }
    const tail = decoder.end()
    if (tail !== '') parts.push(tail)
    return { text: parts.join('') }
  } catch {
    return { error: 'unreadable' }
  } finally {
    await handle.close().catch(() => undefined)
  }
}

const LEAVE_SETTINGS: readonly BrowserCommand['type'][] = [
  'new-tab',
  'reopen-tab',
  'select-tab',
  'select-place',
  'step-tab',
  'navigate',
]

/** The person takes the page on screen somewhere, without touching the page itself. */
const PERSON_MOVES: readonly BrowserCommand['type'][] = [
  'navigate',
  'back',
  'forward',
  'reload',
  'allow-certificate',
  'leave-insecure',
]

/** Tab-strip actions that still work on tabs in the strip while settings are on screen. */
const WHILE_SETTINGS: readonly BrowserCommand['type'][] = [
  'close-tab',
  'pin-tab',
  'mute-tab',
  'move-tab',
  'close-other-tabs',
]

const RELEASES = 'https://github.com/mussitech/fresta/releases'
const BACKGROUND = '#0e0e11'
const CHROME_TABSTRIP = '#0d0d10'
/** The tabs are the title bar. Outside macOS the system draws its buttons at their end. */
const FRAME: BrowserWindowConstructorOptions =
  process.platform === 'darwin'
    ? { titleBarStyle: 'hiddenInset' }
    : {
        titleBarStyle: 'hidden',
        titleBarOverlay: { color: CHROME_TABSTRIP, symbolColor: '#ececf0', height: TAB_ROW_HEIGHT },
      }

const isPlainEscape = (input: Input): boolean =>
  (input.type === 'keyDown' || input.type === 'rawKeyDown') &&
  input.key === 'Escape' &&
  !input.alt &&
  !input.control &&
  !input.meta

interface OpenSiteInfo {
  tabId: number
  page: WebContents
  anchor: Rectangle
}

interface OpenBookmarkFolder {
  id: string
  anchor: { x: number; width: number }
  tabId: number | null
  tabUrl: string
  inSettings: boolean
  page: WebContents | null
}

interface OpenBookmarkEditor {
  mode: 'added' | 'edit'
  id: string
  tabId: number
  tabUrl: string
  page: WebContents | null
  anchor: BookmarkEditorAnchor | null
}

interface OpenMenu {
  anchorRight: number | null
  anchorBottom: number | null
  page: WebContents | null
  activeTabId: number | null
  settingsActive: boolean
}

export interface WindowStartOptions {
  readonly restoreSaved?: boolean
  readonly savedSession?: SavedSession
  readonly url?: string
  readonly isPrivate?: boolean
  readonly reopenTab?: boolean
  readonly initialTab?: TransferredTab
}

/** Manager-level coordination callbacks provided to each `WindowController`. */
export interface WindowControllerHost {
  readonly onFocus: (controller: WindowController) => void
  readonly onWillClose: (controller: WindowController) => void
  readonly onClosed: (controller: WindowController) => void
  readonly openNewWindow: (
    profile: ProfileContext,
    options?: { fromWindow?: WindowController; url?: string },
  ) => WindowController | null
  readonly focusWindow: (controller: WindowController) => void
  readonly transferTab: (
    sourceWindowId: number,
    tabId: number,
    destination: TabTransferDestination,
  ) => boolean
  readonly isTransferring: () => boolean
  readonly startTabDrag: (sourceWindowId: number, input: TabDragStartInput) => boolean
  readonly moveTabDrag: (sourceWindowId: number, screenX: number, screenY: number) => void
  readonly endTabDrag: (sourceWindowId: number, screenX: number, screenY: number) => void
  readonly cancelTabDrag: (sourceWindowId: number) => void
  readonly tabDragHasDockCandidate: (windowId: number) => boolean
  readonly tabDragDropPreviewFor: (windowId: number) => TabDropPreview | null
  readonly tabDragTornOffTabIdFor: (windowId: number) => number | null
  readonly onTabRemovedForDrag: (windowId: number, tabId: number) => void
  readonly publishProfile: (profileId: string) => void
  readonly publishAll: () => void
  readonly syncProfileChromeHeight: (profileId: string) => void
  readonly syncAppBadge: () => void
  readonly refreshMenu: () => void
  readonly windowsForProfile: (profileId: string) => readonly WindowController[]
  readonly focusedOrLast: (profileId: string) => WindowController | null
  readonly byPageId: (pageId: number) => WindowController | null
  readonly attachSession: (
    profile: ProfileContext,
    own: Session,
    partition: string,
    isPrivate: boolean,
  ) => void
  readonly watchDownloadsSession: (profile: ProfileContext, own: Session, partition: string) => void
  readonly getProfileSummary: (profileId: string) => ProfileSummary
  readonly listProfiles: () => ProfileSummary[]
  readonly switchProfile: (profileId: string) => void
  readonly createProfile: (input: {
    name: string
    color: ProfileColor
    avatar?: string | null
  }) => void
  readonly updateProfile: (
    profileId: string,
    patch: { name?: string; color?: ProfileColor; avatar?: string | null },
  ) => void
  readonly deleteProfile: (profileId: string) => Promise<void>
  readonly projectRulesVersion: () => number
  readonly agentRouting: () => Pick<AgentRouter<ProfileContext>, 'waiting' | 'routeOf'> | null
  readonly isLastUsedWindow: (windowId: number) => boolean
}

export interface WindowControllerOptions {
  readonly profile: ProfileContext
  readonly appContext: AppContext
  readonly updates: UpdatesLike
  readonly preloadPath: string
  readonly rendererPagePath: string
  readonly devUrl?: string | undefined
  readonly bounds?: WindowBounds | undefined
  readonly userInitiated?: boolean | undefined
  readonly background?: boolean | undefined
  readonly host: WindowControllerHost
}

/**
 * Encapsulates all per-window browser state, overlays, drop-lists, popovers, tab strip,
 * per-window `LoginFiller`/`Finder`, trusted UI sender set, and deterministic teardown.
 */
export class WindowController {
  readonly id: number
  readonly profile: ProfileContext
  readonly window: BrowserWindow
  readonly tabs: Tabs
  readonly filler: LoginFiller

  readonly #appContext: AppContext
  readonly #updates: UpdatesLike
  readonly #preloadPath: string
  readonly #rendererPagePath: string
  readonly #devUrl: string | undefined
  readonly #host: WindowControllerHost
  readonly #ui: WebContents
  readonly #news: Cards
  readonly #hud: Cards
  readonly #ask: Cards
  readonly #find: Cards
  readonly #securityCard: Cards
  readonly #bookmarksFolderCard: Cards
  readonly #bookmarkEditorCard: Cards
  readonly #downloadsCard: Cards
  readonly #menuCard: Cards
  readonly #profilesCard: Cards
  readonly #allCards: readonly Cards[]
  readonly #suggestions: DropList
  readonly #accounts: DropList
  readonly #overPage: Record<string, WebContents>
  readonly #menuDismissOverlays: readonly WebContents[]
  readonly #profilesDismissOverlays: readonly WebContents[]
  readonly #screens: Set<WebContents>
  readonly #popupLists = new Map<Electron.BrowserWindow, DropList>()
  readonly #finder: Finder
  readonly #extensions: ExtensionManager | null

  #panelOpen = false
  #isOffering = false
  #siteInfoOpen: OpenSiteInfo | null = null
  #bookmarkFolderOpen: OpenBookmarkFolder | null = null
  #bookmarkEditorOpen: OpenBookmarkEditor | null = null
  #bookmarkEditorNeedsFocus = false
  #downloadsOpen = false
  #downloadsAnchor: PopoverAnchor | null = null
  #downloadsOpenedTabId: number | null = null
  #downloadsOpenedUrl: string | null = null
  #downloadsOpenedSettings = false
  #downloadsAttachedPage: WebContents | null = null
  #downloadsNeedsFocus = false
  #menuOpen: OpenMenu | null = null
  #menuNeedsFocus = false
  #profilesOpen = false
  #profilesAnchor: ProfilesPopoverAnchor | null = null
  #profilesOpenedTabId: number | null = null
  #profilesOpenedUrl: string | null = null
  #profilesOpenedSettings = false
  #profilesAttachedPage: WebContents | null = null
  #profilesNeedsFocus = false
  #closingMain = false
  #closeTimer: ReturnType<typeof setTimeout> | null = null
  #disposed = false
  #started = false
  #settingsTab: SettingsTab | null = null
  /** What to go back to once the form an agent asked for is dealt with. */
  #beforeDraft: SettingsTab | null = null
  #suggested: SuggestionList | null = null
  #arrival: BrowserState['arrival'] = null
  /** What the cards of the other windows were last told of the tabs here that asked. */
  #askedShown = '[]'
  #clockWarning: ClockWarning | null = null
  #pickingExtension = false
  #importingPasswords = false

  constructor(options: WindowControllerOptions) {
    this.profile = options.profile
    this.#appContext = options.appContext
    this.#updates = options.updates
    this.#preloadPath = options.preloadPath
    this.#rendererPagePath = options.rendererPagePath
    this.#devUrl = options.devUrl
    this.#host = options.host

    const background =
      options.background === true || (STARTED_BY_AGENT && options.userInitiated !== true)
    const showImmediately = !HIDDEN && !background
    const bounds = options.bounds
    const window = new BrowserWindow({
      show: showImmediately,
      ...(bounds !== undefined
        ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
        : { width: DEFAULT_WINDOW_WIDTH, height: DEFAULT_WINDOW_HEIGHT }),
      minWidth: MIN_WINDOW_WIDTH,
      minHeight: MIN_WINDOW_HEIGHT,
      backgroundColor: BACKGROUND,
      ...FRAME,
      webPreferences: {
        preload: this.#preloadPath,
        sandbox: true,
        contextIsolation: true,
        // The toolbar follows the agents also while another window covers this one.
        backgroundThrottling: false,
      },
    })
    // Fixed per-window overlays (Cards, DropLists, Tabs, popover dismiss, extensions) listen on window events.
    window.setMaxListeners(30)
    if (background && !HIDDEN) {
      window.once('ready-to-show', this.#onReadyToShow)
    }
    this.window = window
    this.id = window.id
    this.#ui = window.webContents

    const panelWidth = (): number => (this.#panelOpen ? PANEL_WIDTH : 0)
    const topHeight = (): number => this.#topHeight()
    let hudCard: Cards | null = null
    let findCard: Cards | null = null

    this.#news = new Cards(
      window,
      this.#preloadPath,
      updatePlace((size) => hudCard?.dockedBounds(size) ?? null, topHeight),
    )
    this.#hud = new Cards(
      window,
      this.#preloadPath,
      hudPlace(
        () => this.profile.settings.hudCorner,
        panelWidth,
        () => findCard?.visibleHeight ?? 0,
        topHeight,
      ),
      hudArea(panelWidth, topHeight),
    )
    hudCard = this.#hud
    this.#ask = new Cards(
      window,
      this.#preloadPath,
      askPlace(() => this.#isOffering, panelWidth, topHeight),
    )
    this.#find = new Cards(window, this.#preloadPath, findPlace(panelWidth, topHeight))
    findCard = this.#find
    this.#find.onLayout = () => {
      this.#hud.layout()
    }
    this.#hud.onLayout = () => {
      this.#news.layout()
    }
    this.#hud.onSettle = () => {
      this.publish()
    }
    this.#securityCard = new Cards(
      window,
      this.#preloadPath,
      securityPlace(() => this.#siteInfoOpen?.anchor ?? null),
    )
    this.#securityCard.setAllowed(false)
    this.#bookmarksFolderCard = new Cards(
      window,
      this.#preloadPath,
      bookmarksFolderPlace(() => this.#bookmarkFolderOpen?.anchor ?? null, topHeight),
    )
    this.#bookmarksFolderCard.setAllowed(false)
    this.#bookmarkEditorCard = new Cards(
      window,
      this.#preloadPath,
      bookmarkEditorPlace(() => this.#bookmarkEditorOpen?.anchor ?? null),
    )
    this.#bookmarkEditorCard.setAllowed(false)
    this.#downloadsCard = new Cards(
      window,
      this.#preloadPath,
      downloadsPlace(() => this.#downloadsAnchor),
    )
    this.#downloadsCard.setAllowed(false)
    this.#menuCard = new Cards(
      window,
      this.#preloadPath,
      menuPlace(
        () => this.#menuOpen?.anchorRight ?? null,
        () => this.#menuOpen?.anchorBottom ?? null,
      ),
    )
    this.#menuCard.setAllowed(false)
    this.#profilesCard = new Cards(
      window,
      this.#preloadPath,
      profilesPlace(() => this.#profilesAnchor),
    )
    this.#profilesCard.setAllowed(false)
    this.#allCards = [
      this.#news,
      this.#hud,
      this.#find,
      this.#ask,
      this.#securityCard,
      this.#bookmarksFolderCard,
      this.#bookmarkEditorCard,
      this.#downloadsCard,
      this.#menuCard,
      this.#profilesCard,
    ]
    this.#suggestions = new DropList(window, this.#preloadPath)
    this.#accounts = new DropList(window, this.#preloadPath)

    /** Drawn over the page, each by the part of the interface with that name. */
    this.#overPage = {
      hud: this.#hud.contents,
      update: this.#news.contents,
      ask: this.#ask.contents,
      find: this.#find.contents,
      security: this.#securityCard.contents,
      'bookmarks-folder': this.#bookmarksFolderCard.contents,
      'bookmark-editor': this.#bookmarkEditorCard.contents,
      downloads: this.#downloadsCard.contents,
      menu: this.#menuCard.contents,
      profiles: this.#profilesCard.contents,
      suggestions: this.#suggestions.contents,
      fill: this.#accounts.contents,
    }
    this.#screens = new Set<WebContents>([this.#ui, ...Object.values(this.#overPage)])
    this.#screens.forEach(lockToOwnPage)

    this.tabs = new Tabs(
      window,
      (input) => this.#resolve(input),
      () => {
        this.publish()
        this.#tellOthersOfAsked()
      },
      this.profile.tabServices,
    )
    this.syncChromeHeight()
    this.tabs.isAdBlockAllowlisted = (host) => this.profile.isAdBlockAllowlisted(host)
    this.tabs.overlays = [
      this.#news.view,
      this.#hud.view,
      this.#find.view,
      this.#ask.view,
      this.#securityCard.view,
      this.#bookmarksFolderCard.view,
      this.#bookmarkEditorCard.view,
      this.#downloadsCard.view,
      this.#menuCard.view,
      this.#profilesCard.view,
    ]

    this.filler = new LoginFiller(
      this.profile.vault,
      (page) => this.#listFor(page),
      (page) => {
        // Agents sign in on their own tabs with `login`, which asks the person first.
        const isPersonal = this.tabs.ownerOf(page.id) === undefined
        const host = this.tabs.windowOf(page.id)
        const isHere = HIDDEN || host?.isFocused() === true
        return isPersonal && isHere && this.profile.vault.isOpen ? this.tabs.placeOf(page.id) : null
      },
      () => {
        this.publish()
      },
      (warning) => {
        this.setClockWarning(warning)
      },
    )
    this.#finder = new Finder(window, this.#find, () => {
      this.publish()
    })

    this.#menuDismissOverlays = [
      this.#hud.contents,
      this.#news.contents,
      this.#ask.contents,
      this.#find.contents,
      this.#securityCard.contents,
      this.#bookmarksFolderCard.contents,
      this.#bookmarkEditorCard.contents,
      this.#downloadsCard.contents,
      this.#profilesCard.contents,
      this.#suggestions.contents,
      this.#accounts.contents,
    ]
    this.#profilesDismissOverlays = [
      this.#hud.contents,
      this.#news.contents,
      this.#ask.contents,
      this.#find.contents,
      this.#securityCard.contents,
      this.#bookmarksFolderCard.contents,
      this.#bookmarkEditorCard.contents,
      this.#downloadsCard.contents,
      this.#menuCard.contents,
      this.#suggestions.contents,
      this.#accounts.contents,
    ]

    this.#ui.on('before-input-event', this.#onSiteInfoKey)
    this.#ui.on('before-input-event', this.#onUiExtensionBeforeInput)
    this.#ui.on('input-event', this.#onUiExtensionInput)
    this.#securityCard.contents.on('before-input-event', this.#onSiteInfoKey)
    this.#ui.on('before-input-event', this.#onBookmarkFolderKey)
    this.#ui.on('before-input-event', this.#onBookmarkEditorKey)
    this.#ui.on('before-input-event', this.#onDownloadsKey)
    this.#ui.on('before-input-event', this.#onMenuKey)
    this.#ui.on('before-input-event', this.#onProfilesKey)
    for (const overlay of this.#menuDismissOverlays) {
      overlay.on('before-input-event', this.#onMenuOverlayKey)
      overlay.on('before-mouse-event', this.#onMenuOverlayMouse)
    }
    for (const overlay of this.#profilesDismissOverlays) {
      overlay.on('before-input-event', this.#onProfilesOverlayKey)
      overlay.on('before-mouse-event', this.#onProfilesOverlayMouse)
    }
    this.#ui.on('focus', this.#closeMainFiller)

    window.on('focus', this.#onFocus)
    window.on('enter-full-screen', this.#onFullScreenChange)
    window.on('leave-full-screen', this.#onFullScreenChange)
    window.on('blur', this.#onBlur)
    window.on('move', this.#onMove)
    window.on('resize', this.#onResize)
    window.on('close', this.#onClose)
    window.on('closed', this.#onClosed)

    this.tabs.onPopup = (popup) => {
      const popupPage = popup.webContents
      const closePopupFiller = (): void => {
        this.filler.closeFor(popupPage)
      }
      popup.on('blur', closePopupFiller)
      popup.on('resize', closePopupFiller)
      popup.once('closed', () => {
        closePopupFiller()
        const list = this.#popupLists.get(popup)
        if (!list) return
        this.#popupLists.delete(popup)
        this.#screens.delete(list.contents)
        list.dispose()
      })
    }

    void this.profile.vault.ready.then(() => {
      if (!this.isDestroyed()) this.tabs.nameAccounts(this.profile.vault.list())
    })

    this.#extensions = EXTENSIONS_ENABLED
      ? new ExtensionManager(
          window,
          this.profile.dataDir,
          () => {
            this.publish()
          },
          {
            createTab: (url, partition, activate) => {
              if (activate && this.#settingsTab?.active) this.#leaveSettings()
              const owner = parsePartitionOwner(partition)
              const accountId =
                owner !== null && owner.profileId === this.profile.id ? owner.accountId : null
              const account =
                accountId === null
                  ? undefined
                  : (this.profile.vault.find(accountId) ?? {
                      id: accountId,
                      name: texts().common.account,
                    })
              return this.tabs.openInPartition(url, account, activate)
            },
            selectTab: (tab) => {
              const id = this.tabs.idOf(tab)
              if (id === undefined || this.#settingsTab?.active) return
              this.tabs.run({ type: 'select-tab', id })
            },
            removeTab: (tab) => {
              const id = this.tabs.idOf(tab)
              if (
                id === undefined ||
                this.tabs.isPinned(id) ||
                this.tabs.ownerOf(id) !== undefined
              ) {
                return
              }
              this.tabs.close(id)
            },
            canRemoveTab: (tab) => {
              const id = this.tabs.idOf(tab)
              return (
                id !== undefined && !this.tabs.isPinned(id) && this.tabs.ownerOf(id) === undefined
              )
            },
            blockAgentCertificate: (tabId, url) => this.tabs.blockAgentCertificate(tabId, url),
            openOptions: (url) => {
              this.#leaveSettings()
              this.tabs.open(url)
            },
            openExtensionsSettings: () => {
              void this.handleCommand({ type: 'open-settings', section: 'browser/extensions' })
            },
            isPinnedTab: (tabId) => this.tabs.isPinned(tabId),
          },
          this.profile.id,
        )
      : null

    this.tabs.onVisit = (tab, url, title) => {
      if (this.tabs.isPrivate(tab)) return
      // Some sites repeat the password in the address.
      if (!this.profile.tools?.holdsGiven(`${url} ${title}`)) {
        this.profile.history.add(url, title, this.#agentOf(tab)?.title ?? null)
      }
    }
    this.tabs.onTitle = (tab, url, title) => {
      if (this.tabs.isPrivate(tab)) return
      if (!this.profile.tools?.holdsGiven(title)) {
        this.profile.history.setTitle(url, title, this.#agentOf(tab)?.title ?? null)
      }
    }
    this.tabs.onOpened = (tab, opener) => {
      this.profile.tools?.opened(tab, opener)
    }
    this.tabs.onPassingPageGone = (own) => {
      const windows = this.#host.windowsForProfile(this.profile.id)
      if (windows.some((win) => win.tabs.usesSession(own))) return
      this.#takeBack(own, this.profile.certificates.originsOf(own)).catch((error: unknown) => {
        console.error('A certificate exception was not taken back:', error)
      })
    }
    this.tabs.onPopupClosed = (popup) => {
      // As with a tab: what waits for an answer on its behalf goes with it.
      this.profile.desk.dropForTab(popup)
      this.profile.tools?.closed(popup)
    }
    this.tabs.onTabMoved = (tab) => {
      this.profile.tools?.moved(tab)
    }
    this.tabs.onTabInput = (tab) => {
      const tools = this.profile.tools
      if (!tools || tools.isActing(tab)) return
      tools.touched(tab)
      const agent = this.#agentOf(tab)
      if (!agent) return
      tools.take(tab)
      // Looking around in the page of an agent that is doing nothing is not taking it over.
      if (agent.doing === null || !agent.connected || agent.paused) return
      agent.setPaused(true)
      agent.log('action', texts().log.tookControl, true)
    }
    if (this.#extensions) {
      const extensions = this.#extensions
      this.tabs.beforeFirstLoad = (own) => extensions.pendingSessionLoad(own)
      this.tabs.onTabAdded = (page, win, isActive) => {
        extensions.addTab(page, win, isActive)
        const onBeforeInput = (event: ElectronEvent, input: Input): void => {
          if (
            isEscapeInputEvent(input) &&
            page === this.tabs.onScreen &&
            extensions.hasOpenPopup()
          ) {
            event.preventDefault()
            extensions.closePopup()
          }
        }
        const onInput = (_event: ElectronEvent, inputEvent: InputEvent): void => {
          if (
            isEscapeInputEvent(inputEvent) &&
            page === this.tabs.onScreen &&
            extensions.hasOpenPopup()
          ) {
            extensions.closePopup()
          }
        }
        page.on('before-input-event', onBeforeInput)
        page.on('input-event', onInput)
        return () => {
          if (!page.isDestroyed()) {
            page.off('before-input-event', onBeforeInput)
            page.off('input-event', onInput)
          }
          extensions.removeTab(page)
        }
      }
      this.tabs.onTabSelected = (page) => {
        extensions.selectTab(page)
      }
    }
    this.tabs.onTabRemoved = (tabId, page) => {
      this.#host.onTabRemovedForDrag(this.id, tabId)
      if (page) {
        this.#extensions?.removeTab(page)
        this.filler.closeFor(page)
        this.profile.permissions.dropFor((candidate) => candidate === page)
      }
      this.profile.desk.dropForTab(tabId)
    }
    this.tabs.onSession = (own, partition) => {
      const isPrivate = this.tabs.isPrivateSession(own)
      if (!isPrivate && this.#extensions) this.#extensions.attachSession(own, partition)
      this.#host.attachSession(this.profile, own, partition, isPrivate)
    }
    this.tabs.onLastClosed = () => {
      // The settings are a tab too: they stay until the person closes them.
      if (this.#settingsTab) this.#showSettings({ ...this.#settingsTab, active: true })
      else this.window.close()
    }
  }

  /** Loads the chrome UI, all overlays, and the initial tabs once the window is registered. */
  start(options: WindowStartOptions = {}): boolean {
    if (this.#started || this.isDestroyed()) return false
    this.#started = true
    void (this.#devUrl
      ? this.window.loadURL(this.#devUrl)
      : this.window.loadFile(this.#rendererPagePath))
    for (const [hash, contents] of Object.entries(this.#overPage)) {
      this.#loadOverlay(contents, hash)
    }
    if (options.initialTab !== undefined) {
      return this.adoptTransferredTab(options.initialTab, { activate: true })
    }
    const startUrl =
      options.url ?? (options.restoreSaved ? process.env['FRESTA_START_URL'] : undefined)
    const saved =
      options.savedSession ?? (options.restoreSaved ? this.profile.savedTabs.read() : null)
    if (
      startUrl === undefined &&
      options.isPrivate !== true &&
      saved !== null &&
      this.profile.settings.startWith === 'tabs' &&
      saved.tabs.length > 0
    ) {
      this.tabs.restore(saved)
    } else if (options.reopenTab === true) {
      this.tabs.run({ type: 'reopen-tab' })
      if (this.tabs.isEmpty) {
        this.tabs.open(startUrl ?? this.#resolve(this.profile.settings.homePage))
      }
    } else if (options.isPrivate === true) {
      this.tabs.run({
        type: 'new-tab',
        isPrivate: true,
        ...(startUrl !== undefined ? { url: startUrl } : {}),
      })
    } else {
      this.tabs.open(startUrl ?? this.#resolve(this.profile.settings.homePage))
    }
    return true
  }

  get tabCount(): number {
    return this.tabs.count
  }

  get hasNoTabs(): boolean {
    return this.tabs.isEmpty
  }

  /** Metadata of `tabId` for live tear-off ghost rendering and target drop-zone clamping. */
  tabDragMetaOf(tabId: number): TabDragTabMeta | null {
    if (this.isDestroyed()) return null
    const state = this.tabs.stateOf(tabId)
    if (!state) return null
    const agentColor =
      state.agentId === null ? null : (this.profile.agents.get(state.agentId)?.color ?? null)
    return {
      id: state.id,
      title: state.title,
      icon: this.profile.icons.imageOf(tabId),
      account: state.account,
      isPrivate: state.isPrivate,
      pinned: state.pinned,
      agentId: state.agentId,
      agentColor,
    }
  }

  /** Closes per-window autofill, find bar, and popovers attached to `tabId` before detachment. */
  prepareTabForTransfer(tabId: number): void {
    if (this.isDestroyed()) return
    const page = this.tabs.contentsOf(tabId)
    if (!page) return
    this.filler.closeFor(page)
    this.#finder.closeFor(page)
    this.#detachPopoversForPage(page, tabId)
    if (this.tabs.activeId === tabId) this.#dismissSuggestions()
  }

  detachTabForTransfer(tabId: number): TransferredTab | null {
    if (this.isDestroyed() || this.isClosing()) return null
    return this.tabs.detachForTransfer(tabId)
  }

  adoptTransferredTab(
    tab: TransferredTab,
    options?: { index?: number; activate?: boolean },
  ): boolean {
    if (this.isDestroyed() || this.isClosing()) return false
    const adopted = this.tabs.adoptTransferred(tab, options)
    if (!adopted) return false
    if (options?.activate !== false) {
      this.#dismissToolbarPopovers()
      this.#dismissSuggestions()
      this.#closeMainFiller()
      if (this.#settingsTab?.active) this.#leaveSettings()
    }
    return true
  }

  /** Last-resort cleanup when both target adoption and source rollback fail. */
  discardTransferredTab(tab: TransferredTab): void {
    const page = pageOfView(tab.view)
    try {
      if (page && !page.isDestroyed()) {
        this.filler.closeFor(page)
        this.profile.permissions.dropFor((candidate) => candidate === page)
        page.close()
      }
    } finally {
      this.profile.desk.dropForTab(tab.id)
      this.profile.adBlock.forget(tab.id)
      this.profile.icons.forget(tab.id)
      tab.releasePrivateHold()
    }
  }

  afterTabAdopted(): void {
    if (this.isDestroyed()) return
    this.syncChromeHeight()
    this.#host.focusWindow(this)
    this.tabs.focusActive()
  }

  closeIfEmptyAfterTransfer(): void {
    if (this.isDestroyed() || this.isClosing() || !this.tabs.isEmpty) return
    if (this.#settingsTab) {
      this.#showSettings({ ...this.#settingsTab, active: true })
      return
    }
    this.#scheduleClose(() => this.tabs.isEmpty && !this.#settingsTab)
  }

  /** True strictly for this window's own trusted UI screens (never web-page `WebContents`). */
  ownsUiSender(sender: WebContents): boolean {
    return (
      !this.#disposed &&
      !this.window.isDestroyed() &&
      !sender.isDestroyed() &&
      this.#screens.has(sender)
    )
  }

  /** True when `sender` is an open tab or popup `WebContents` inside this window. */
  ownsPageSender(sender: WebContents): boolean {
    return !this.#disposed && !this.window.isDestroyed() && this.tabs.ownsPage(sender)
  }

  get profileId(): string {
    return this.profile.id
  }

  hasPageId(pageId: number): boolean {
    return !this.#disposed && !this.window.isDestroyed() && this.tabs.hasPage(pageId)
  }

  hasTab(tabId: number): boolean {
    return !this.#disposed && this.tabs.contentsOf(tabId) !== undefined
  }

  ownedTabIds(agentId: string): readonly number[] {
    return this.#disposed ? [] : this.tabs.ownedBy(agentId)
  }

  ownerOfTab(tabId: number): string | undefined {
    return this.#disposed ? undefined : this.tabs.ownerOf(tabId)
  }

  isDestroyed(): boolean {
    return this.#disposed || this.window.isDestroyed()
  }

  isClosing(): boolean {
    return this.#closingMain
  }

  isFocused(): boolean {
    return !this.isDestroyed() && this.window.isFocused()
  }

  isViewingDownloads(): boolean {
    if (this.isDestroyed() || this.isClosing()) return false
    return checkViewingDownloads({
      hidden: HIDDEN,
      window: this.window,
      downloadsOpen: this.#downloadsOpen,
      settingsDownloadsActive:
        this.#settingsTab?.active === true && this.#settingsTab.section === 'library/downloads',
    })
  }

  getState(): BrowserState {
    const { agents, bookmarks, downloads, history, permissions, vault } = this.profile
    const tabDropPreview = this.#host.tabDragDropPreviewFor(this.id)
    const hasOtherProfileWindow = this.#host.tabDragHasDockCandidate(this.id)
    const appSettings = this.#appContext.settings
    const targets = this.#waitingTargets()
    const questions = firstQuestions(targets)
    for (const agent of agents.all()) {
      agent.setQuestion(questions.get(agent.id) ?? null)
    }
    const requests = requestsOf(targets)
    return {
      ...this.tabs.state,
      settings: this.profile.settingsWith(appSettings),
      agentAttention: appSettings.agentAttention,
      agentAlertSound: appSettings.agentAlertSound,
      language: this.#appContext.language,
      settingsTab: this.#settingsTab,
      prompt: this.#permissionPrompt(),
      siteRules: permissions.rules,
      certificateExceptions: this.profile.certificates.listed(),
      logins: vault.list(),
      agentPermissions: vault.permissions(),
      sites: vault.sites(),
      accountsOpen: vault.isOpen,
      accountsReadable: vault.isReadable,
      accountsNeedKeyring: vault.isKeyringClosed,
      accountsExposed: vault.isExposed,
      loginPrompt: this.#loginPrompt(),
      loginDraft: this.#loginDraft(),
      agents: agents.state.map((state) => {
        const route = this.#host.agentRouting()?.routeOf(state.id)
        const agent = route ? { ...state, route } : state
        const request = requests.get(agent.id)
        const tabId = request?.askedTabId ?? null
        const asked = tabId === null ? undefined : request?.window.tabs.stateOf(tabId)
        return asked ? { ...agent, asked } : agent
      }),
      arrival: this.#arrival,
      suggestions: this.#suggested,
      fill: this.filler.offer,
      find: this.#finder.state,
      siteInfo: this.#siteInfoOpen ? this.tabs.siteInfoFor(this.#siteInfoOpen.tabId) : null,
      menuOpen: this.#menuOpen !== null,
      historyVersion: history.version,
      bookmarksVersion: bookmarks.version,
      projectRulesVersion: this.#host.projectRulesVersion(),
      waitingForProfile: this.#host.agentRouting()?.waiting ?? [],
      profileCardHere: this.#host.isLastUsedWindow(this.id),
      bookmarkItems: [...bookmarks.items],
      openBookmarkFolder: this.#bookmarkFolderOpen
        ? bookmarks.findFolder(this.#bookmarkFolderOpen.id)
        : null,
      bookmarkEditor: (() => {
        if (!this.#bookmarkEditorOpen) return null
        const loc = bookmarks.findLocation(this.#bookmarkEditorOpen.id)
        if (!loc) return null
        return {
          mode: this.#bookmarkEditorOpen.mode,
          id: loc.link.id,
          url: loc.link.url,
          title: loc.link.title,
          ...(loc.link.icon !== undefined ? { icon: loc.link.icon } : {}),
          folderId: loc.folderId,
          tabId: this.#bookmarkEditorOpen.tabId,
        }
      })(),
      downloadsVersion: downloads.version,
      downloadsSummary: downloads.summary(),
      downloadsOpen: this.#downloadsOpen,
      extensionsVersion: this.#extensions?.version ?? 0,
      extensionActions: this.#extensions
        ? this.#extensions.actionsFor(
            this.tabs.activeId === null ? undefined : this.tabs.contentsOf(this.tabs.activeId),
            this.#settingsTab?.active === true,
          )
        : [],
      panelOpen: this.#panelOpen,
      isFullScreen: !this.window.isDestroyed() && this.window.isFullScreen(),
      update: this.#updates.state,
      clockWarning: this.#clockWarning,
      hudBounds: this.#hud.visibleBounds,
      hasOtherProfileWindow,
      tabDropIndex: tabDropPreview?.index ?? null,
      tabDropPreview,
      tornOffTabId: this.#host.tabDragTornOffTabIdFor(this.id),
      profile: this.#host.getProfileSummary(this.profile.id),
      profiles: this.#host.listProfiles(),
      profilesOpen: this.#profilesOpen,
    }
  }

  /** A card in another window names a tab that asked here: told only when what it says changes. */
  #tellOthersOfAsked(): void {
    if (this.isDestroyed()) return
    const asked = [...requestsOf(this.#waitingTargets()).values()].flatMap((request) => {
      if (request.window !== this || request.askedTabId === null) return []
      const tab = this.tabs.stateOf(request.askedTabId)
      return tab ? [[tab.id, tab.title, tab.icon, tab.account, hostOf(tab.url)]] : []
    })
    const shown = JSON.stringify(asked)
    if (shown === this.#askedShown) return
    this.#askedShown = shown
    for (const other of this.#host.windowsForProfile(this.profile.id)) {
      if (other !== this) other.publish()
    }
  }

  publish(): void {
    // Closing takes the pages away one by one, and each may still have something to tell.
    if (this.isDestroyed()) return
    const { agents, bookmarks, savedTabs } = this.profile
    const permissionPrompt = this.#permissionPrompt()
    const loginPrompt = this.#loginPrompt()
    const nextOffering =
      loginPrompt !== null && !isAgentPrompt(loginPrompt) && permissionPrompt === null
    const offeringChanged = nextOffering !== this.#isOffering
    this.#isOffering = nextOffering
    if (offeringChanged) this.#ask.layout()
    if (!this.#host.isTransferring()) {
      agents.prune((id) =>
        this.#host
          .windowsForProfile(this.profile.id)
          .some((win) => win.tabs.ownedBy(id).length > 0),
      )
    }
    this.#host.syncAppBadge()
    this.filler.check()
    this.#finder.check(this.tabs.onScreen)
    if (
      this.#siteInfoOpen &&
      (this.#settingsTab?.active ||
        this.tabs.activeId !== this.#siteInfoOpen.tabId ||
        this.#siteInfoOpen.page.isDestroyed() ||
        (this.tabs.onScreen !== undefined && this.tabs.onScreen !== this.#siteInfoOpen.page) ||
        this.tabs.siteInfoFor(this.#siteInfoOpen.tabId) === null)
    ) {
      this.#detachSiteInfo()
    }
    if (
      this.#bookmarkFolderOpen &&
      (!this.profile.settings.showBookmarksBar ||
        bookmarks.findFolder(this.#bookmarkFolderOpen.id) === null ||
        this.#bookmarkFolderOpen.tabId !== this.tabs.activeId ||
        this.#bookmarkFolderOpen.tabUrl !==
          (this.tabs.activeId !== null ? (this.tabs.stateOf(this.tabs.activeId)?.url ?? '') : '') ||
        this.#bookmarkFolderOpen.inSettings !== (this.#settingsTab?.active === true) ||
        (this.#bookmarkFolderOpen.page !== null &&
          (this.#bookmarkFolderOpen.page.isDestroyed() ||
            (this.tabs.onScreen !== undefined &&
              this.tabs.onScreen !== this.#bookmarkFolderOpen.page))))
    ) {
      this.#detachBookmarkFolder()
    }
    if (
      this.#bookmarkEditorOpen &&
      (this.#settingsTab?.active ||
        this.tabs.activeId !== this.#bookmarkEditorOpen.tabId ||
        (this.tabs.stateOf(this.#bookmarkEditorOpen.tabId)?.url ?? '') !==
          this.#bookmarkEditorOpen.tabUrl ||
        bookmarks.findLocation(this.#bookmarkEditorOpen.id) === null ||
        (this.#bookmarkEditorOpen.page !== null &&
          (this.#bookmarkEditorOpen.page.isDestroyed() ||
            (this.tabs.onScreen !== undefined &&
              this.tabs.onScreen !== this.#bookmarkEditorOpen.page))))
    ) {
      this.#detachBookmarkEditor()
    }
    if (this.#downloadsOpen) {
      const currentSettings = this.#settingsTab?.active === true
      const activeId = this.tabs.activeId
      const activePage = activeId !== null ? this.tabs.contentsOf(activeId) : undefined
      const activeUrl = activeId !== null ? (this.tabs.stateOf(activeId)?.url ?? null) : null
      if (
        currentSettings !== this.#downloadsOpenedSettings ||
        (!this.#downloadsOpenedSettings &&
          (activeId !== this.#downloadsOpenedTabId ||
            activeUrl !== this.#downloadsOpenedUrl ||
            (this.#downloadsAttachedPage !== null &&
              (this.#downloadsAttachedPage.isDestroyed() ||
                activePage !== this.#downloadsAttachedPage ||
                (this.tabs.onScreen !== undefined &&
                  this.tabs.onScreen !== this.#downloadsAttachedPage)))))
      ) {
        this.#detachDownloadsPopover()
      }
    }
    if (
      this.#menuOpen &&
      ((this.#settingsTab?.active === true) !== this.#menuOpen.settingsActive ||
        this.tabs.activeId !== this.#menuOpen.activeTabId ||
        (this.#menuOpen.page !== null && this.#menuOpen.page.isDestroyed()))
    ) {
      this.#detachMenu()
    }
    if (this.#profilesOpen) {
      const currentSettings = this.#settingsTab?.active === true
      const activeId = this.tabs.activeId
      const activePage = activeId !== null ? this.tabs.contentsOf(activeId) : undefined
      const activeUrl = activeId !== null ? (this.tabs.stateOf(activeId)?.url ?? null) : null
      if (
        currentSettings !== this.#profilesOpenedSettings ||
        (!this.#profilesOpenedSettings &&
          (activeId !== this.#profilesOpenedTabId ||
            activeUrl !== this.#profilesOpenedUrl ||
            (this.#profilesAttachedPage !== null &&
              (this.#profilesAttachedPage.isDestroyed() ||
                activePage !== this.#profilesAttachedPage ||
                (this.tabs.onScreen !== undefined &&
                  this.tabs.onScreen !== this.#profilesAttachedPage)))))
      ) {
        this.#detachProfilesPopover()
      }
    }
    savedTabs.touch()
    const snapshot = this.getState()
    for (const screen of this.#screens) {
      if (!screen.isDestroyed()) screen.send('state', snapshot)
    }
  }

  syncChromeHeight(): void {
    if (this.isDestroyed()) return
    if (!this.profile.settings.showBookmarksBar) this.#detachBookmarkFolder()
    this.tabs.setTopHeight(this.#topHeight())
    for (const card of this.#allCards) card.layout()
  }

  showMenu(): void {
    installMenu({
      run: (command) => {
        this.handleCommand(command).catch((error: unknown) => {
          console.error(`${command.type} failed:`, error)
        })
      },
      newWindow: () => {
        if (!this.isDestroyed()) {
          this.handleCommand({ type: 'new-window' }).catch((error: unknown) => {
            console.error('new-window failed:', error)
          })
        }
      },
      closeTab: () => {
        void this.handleCommand({ type: 'close-active-tab' })
      },
      focusAddress: () => {
        this.focusAddress()
      },
      showBookmarksBar: this.profile.settings.showBookmarksBar,
      profiles: this.#host.listProfiles(),
      activeProfileId: this.profile.id,
    })
  }

  focusAddress(): void {
    if (this.isDestroyed() || this.#ui.isDestroyed()) return
    if (this.#dismissToolbarPopovers()) this.publish()
    this.#ui.focus()
    this.#ui.send('focus-address')
  }

  setClockWarning(warning: ClockWarning | null): void {
    if (
      this.#clockWarning?.offsetMs === warning?.offsetMs &&
      this.#clockWarning?.host === warning?.host
    ) {
      return
    }
    this.#clockWarning = warning
    this.publish()
  }

  showPanel(open: boolean): void {
    if (this.isDestroyed()) return
    this.#dismissToolbarPopovers()
    this.#panelOpen = open
    this.#hud.setAllowed(!open)
    this.tabs.setPanelWidth(open ? PANEL_WIDTH : 0)
    this.#find.layout()
    this.publish()
  }

  /** True when this window is focused and actively displaying `tabId` (not Settings). */
  isViewingTarget(tabId: number | null): boolean {
    if (this.isDestroyed() || !this.window.isFocused()) return false
    if (this.#settingsTab?.active === true) return false
    return tabId === null || this.tabs.activeId === tabId
  }

  /** True when this window is showing Settings with an active agent `request_login` draft. */
  hasActiveSettingsLoginDraft(): boolean {
    if (this.isDestroyed() || this.isClosing()) return false
    return this.#settingsTab?.active === true && this.profile.desk.hasDraft(this.id)
  }

  /**
   * Switches this window cleanly to `tabId`, closing blocking menus/popovers. Settings stays behind
   * it as it was left, with the account an agent asked for, half typed or not.
   */
  focusTabForAttention(tabId: number | null, options?: { readonly automatic?: boolean }): boolean {
    if (this.isDestroyed() || this.isClosing()) return false
    if (options?.automatic === true && this.hasActiveSettingsLoginDraft()) {
      return false
    }
    const closedMenu = this.#menuOpen !== null
    const closedOthers = this.#dismissToolbarPopovers('menu')
    this.#closeMenu(false)
    this.filler.close()
    if (tabId !== null && this.tabs.contentsOf(tabId) !== undefined) {
      if (this.#settingsTab?.active) this.#leaveSettings({ keepDraft: true })
      const wasActive = this.tabs.activeId === tabId
      this.#arrival = { tabId, nth: (this.#arrival?.nth ?? 0) + 1 }
      this.tabs.run({ type: 'select-tab', id: tabId })
      // A change of tab is sent by itself.
      if (wasActive) this.publish()
      return true
    }
    if (closedMenu || closedOthers) this.publish()
    return true
  }

  /** Plays a gentle in-app attention chime once in this window's chrome renderer. */
  playAgentChime(): void {
    if (QUIET || HIDDEN || this.isDestroyed() || this.#ui.isDestroyed()) return
    this.#ui.send('agent-chime')
  }

  /** Filtered open tabs for session persistence (excluding agent tabs and leaked passwords). */
  savedSession(): SavedSession {
    const { tabs: open, active } = this.tabs.session
    const holdsGiven = ({ url, title }: PastPage): boolean =>
      this.profile.tools?.holdsGiven(`${url} ${title}`) === true
    // Turned off, nothing is kept. Some sites repeat the password in the address.
    const kept = open.filter(
      (tab) => this.profile.settings.startWith === 'tabs' && !holdsGiven(tab),
    )
    const bounds = normalBoundsOf(this.window)
    return {
      tabs: kept.map((tab) => ({
        ...tab,
        back: tab.back.filter((page) => !holdsGiven(page)),
        forward: tab.forward.filter((page) => !holdsGiven(page)),
      })),
      active: Math.max(
        0,
        kept.findIndex((tab) => tab === open[active]),
      ),
      ...(bounds !== undefined ? { bounds } : {}),
    }
  }

  async handlePreview(tab: number): Promise<string> {
    if (this.isDestroyed()) return ''
    const picture = await this.tabs.contentsOf(tab)?.capturePage()
    if (!picture || picture.isEmpty()) return ''
    const small = picture.resize({ width: 592, quality: 'good' })
    return `data:image/jpeg;base64,${small.toJPEG(70).toString('base64')}`
  }

  handleIcon(tab: number): string {
    return this.profile.icons.imageOf(tab)
  }

  handleShareSources(): Promise<ShareSource[] | null> {
    return listSources()
  }

  handleRetryDownload(id: number): boolean {
    return this.profile.downloads.retry(id, (partition) => {
      const target =
        partition !== null && isPartitionOwnedByProfile(partition, this.profile.id)
          ? partition
          : partitionOfProfile(this.profile.id)
      const own = session.fromPartition(target)
      this.#host.watchDownloadsSession(this.profile, own, target)
      return own
    })
  }

  handleExtensions(): ExtensionInfo[] {
    return this.#extensions ? this.#extensions.list() : []
  }

  /** Detaches a removed account session from this window's extension manager. */
  forgetExtensionSession(own: Session): void {
    this.#extensions?.forgetSession(own)
  }

  handleInstallExtension(input: unknown): InstallExtensionResult | Promise<InstallExtensionResult> {
    if (!this.#extensions) return { ok: false, error: EXTENSIONS_DISABLED_ERROR }
    return this.#extensions.installFromStore(input)
  }

  async handleLoadUnpackedExtension(dir?: unknown): Promise<InstallExtensionResult | null> {
    if (!this.#extensions) return { ok: false, error: EXTENSIONS_DISABLED_ERROR }
    if (this.isDestroyed() || this.#pickingExtension) return null
    this.#pickingExtension = true
    try {
      if (QUIET) {
        if (process.env['FRESTA_TEST_UNPACKED_EXT'] !== '1') return null
        if (typeof dir !== 'string' || dir.trim() === '') return null
        return await this.#extensions.loadUnpacked(dir)
      }
      const chosen = await dialog.showOpenDialog(this.window, {
        properties: ['openDirectory'],
      })
      if (this.isDestroyed()) return null
      const [folderPath] = chosen.filePaths
      if (chosen.canceled || folderPath === undefined) return null
      return await this.#extensions.loadUnpacked(folderPath)
    } finally {
      this.#pickingExtension = false
    }
  }

  async handleImportPasswords(): Promise<ImportPasswordsResult | null> {
    if (this.isDestroyed() || this.#importingPasswords) return null
    this.#importingPasswords = true
    try {
      const chosen = await dialog.showOpenDialog(this.window, {
        properties: ['openFile'],
        filters: [{ name: 'CSV', extensions: ['csv'] }],
      })
      const [filePath] = chosen.filePaths
      if (chosen.canceled || filePath === undefined) return null
      const read = await readCsvFile(filePath, MAX_CSV_BYTES)
      if ('error' in read) {
        return { added: 0, skipped: 0, failed: 0, error: read.error }
      }
      const parsed = parsePasswordCsv(read.text)
      if (!parsed.hasColumns) {
        return { added: 0, skipped: 0, failed: 0, error: 'no-columns' }
      }
      await this.profile.vault.ready
      // On Linux it is the keyring, and no question of the system is on the screen to answer.
      const lockedAs = process.platform === 'linux' ? 'no-keyring' : 'vault-locked'
      if ((await systemCipher.problem()) !== null) {
        return { added: 0, skipped: 0, failed: 0, error: lockedAs }
      }
      try {
        const imported = await this.profile.vault.importLogins(parsed.rows)
        this.#host.publishProfile(this.profile.id)
        return {
          added: imported.added,
          skipped: imported.skipped,
          failed: parsed.invalid + imported.failed,
        }
      } catch {
        const locked = (await systemCipher.problem().catch(() => null)) !== null
        return {
          added: 0,
          skipped: 0,
          failed: 0,
          error: locked ? lockedAs : 'unreadable',
        }
      }
    } finally {
      this.#importingPasswords = false
    }
  }

  /**
   * The page that asked goes with its own profile, so a dialog says that it stayed: on the window
   * that asked, or on another one when that is gone.
   */
  #tellNotDeleted(): void {
    if (HIDDEN || QUIET) return
    const others = this.#host
      .listProfiles()
      .flatMap((profile) => this.#host.windowsForProfile(profile.id))
    const open = [this, ...others].find((win) => !win.isDestroyed() && !win.isClosing())
    if (open === undefined) {
      console.error('No window is open to tell that the profile was not deleted')
      return
    }
    const words = texts()
    dialog
      .showMessageBox(open.window, {
        type: 'warning',
        message: words.profiles.errorDeleteFailed,
        buttons: [words.common.close],
        noLink: true,
      })
      .catch((error: unknown) => {
        console.error('Could not tell that the profile was not deleted:', error)
      })
  }

  /** What the person erased also goes from the old files. They are told of what is still there. */
  #erased(command: BrowserCommand['type'], url?: string): void {
    const { oldCopies } = this.profile
    if (!oldCopies) return
    const left = erasuresOf(command, url).flatMap((erasure) => oldCopies.erase(erasure))
    const [first] = left
    if (first === undefined) return
    if (HIDDEN || QUIET || this.window.isDestroyed()) {
      oldCopies.untell(left)
      console.warn(`Old copies still in the user data folder: ${left.join(', ')}`)
      return
    }
    const words = texts()
    const folder = this.#appContext.userDataDir
    dialog
      .showMessageBox(this.window, {
        type: 'warning',
        message: words.privacy.oldCopy,
        detail: words.privacy.oldCopyText(left.join(', '), folder),
        buttons: [words.common.close, words.downloads.showInFolder],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      .then(({ response }) => {
        // Only shows where it is: the file is never opened or removed here.
        if (response !== 1) return
        try {
          shell.showItemInFolder(join(folder, first))
        } catch (error: unknown) {
          // The person was told: only the folder did not open.
          console.error('The old copy could not be shown in its folder:', error)
        }
      })
      .catch((error: unknown) => {
        oldCopies.untell(left)
        console.error('The old copy could not be reported:', error)
      })
  }

  /**
   * The one way an exception is taken back: the connections of this profile close, its tabs on the
   * site ask again, and no agent goes near the site until that is done. It rejects when the
   * connections could not be closed, and the exception stays listed, to be taken back again.
   */
  async #takeBack(
    own: Session,
    origins: ReadonlySet<string>,
    awaitedTabId?: number,
  ): Promise<void> {
    if (origins.size === 0) return
    await this.profile.certificates.takeBack(
      own,
      origins,
      // Closed first, so that what loads again is checked again.
      () => own.closeAllConnections(),
      async () => {
        // Each window on its own: one that fails does not spare the others.
        await Promise.all(
          this.#host.windowsForProfile(this.profile.id).map((win) =>
            Promise.resolve().then(() => {
              win.tabs.askAgain(own, origins, win === this ? awaitedTabId : undefined)
            }),
          ),
        )
      },
    )
  }

  async handleCommand(command: BrowserCommand, sender?: WebContents): Promise<unknown> {
    if (this.isDestroyed()) return
    const { agents, bookmarks, desk, downloads, history, permissions, vault } = this.profile
    switch (command.type) {
      case 'open-settings':
        this.#dismissToolbarPopovers()
        this.filler.close()
        this.#openSettings(
          activeSettingsSection(command.section ?? this.#settingsTab?.section ?? 'accounts'),
        )
        if (!HIDDEN && !this.window.isFocused()) {
          this.window.show()
          this.window.focus()
        }
        return
      case 'suggest':
        if (command.list) this.#dismissToolbarPopovers()
        this.#suggested = command.list
        if (command.list) {
          this.#suggestions.show(command.field, heightOf(command.list.items.length))
        } else {
          this.#suggestions.hide()
        }
        this.publish()
        return
      case 'open-menu': {
        if (this.#menuOpen !== null) {
          this.#closeMenu()
          return
        }
        const { x, y, width, height } = command
        const anchorRight =
          typeof x === 'number' && Number.isFinite(x)
            ? typeof width === 'number' && Number.isFinite(width) && width >= 0
              ? x + width
              : x
            : null
        const anchorBottom =
          typeof y === 'number' &&
          Number.isFinite(y) &&
          typeof height === 'number' &&
          Number.isFinite(height) &&
          height >= 0
            ? y + height
            : null
        this.#openMenuOverlay(anchorRight, anchorBottom)
        return
      }
      case 'close-menu':
        this.#closeMenu(command.restoreFocus !== false)
        return
      case 'menu-size':
        this.#menuCard.setHeight(command.height)
        this.#focusMenuIfReady()
        return
      case 'toggle-full-screen':
        this.#closeMenu()
        if (!this.window.isDestroyed()) this.window.setFullScreen(!this.window.isFullScreen())
        return
      case 'new-window': {
        this.#closeMenu(false)
        this.#dismissToolbarPopovers()
        const url = parseWebUrl(command.url)
        this.#host.openNewWindow(this.profile, {
          fromWindow: this,
          ...(url !== null ? { url } : {}),
        })
        return
      }
      case 'close-window':
        this.#closeMenu(false)
        this.#scheduleClose(() => true)
        return
      case 'move-tab-to-new-window': {
        if (
          typeof command.id !== 'number' ||
          !Number.isInteger(command.id) ||
          this.tabs.contentsOf(command.id) === undefined ||
          this.tabs.count <= 1
        ) {
          return
        }
        this.#host.transferTab(this.id, command.id, { kind: 'new' })
        return
      }
      case 'move-tab-to-window': {
        if (
          typeof command.id !== 'number' ||
          !Number.isInteger(command.id) ||
          typeof command.targetWindowId !== 'number' ||
          !Number.isInteger(command.targetWindowId) ||
          command.targetWindowId === this.id ||
          this.tabs.contentsOf(command.id) === undefined
        ) {
          return
        }
        if (
          command.index !== undefined &&
          (typeof command.index !== 'number' ||
            !Number.isInteger(command.index) ||
            command.index < 0)
        ) {
          return
        }
        const sameProfileTarget = this.#host
          .windowsForProfile(this.profile.id)
          .some(
            (win) => win.id === command.targetWindowId && !win.isDestroyed() && !win.isClosing(),
          )
        if (!sameProfileTarget) return
        this.#host.transferTab(this.id, command.id, {
          kind: 'window',
          windowId: command.targetWindowId,
          ...(command.index !== undefined ? { index: command.index } : {}),
        })
        return
      }
      case 'tab-drag-start': {
        if (
          typeof command.id !== 'number' ||
          !Number.isInteger(command.id) ||
          command.id <= 0 ||
          typeof command.screenX !== 'number' ||
          typeof command.screenY !== 'number' ||
          !Number.isFinite(command.screenX) ||
          !Number.isFinite(command.screenY) ||
          this.tabs.contentsOf(command.id) === undefined
        ) {
          return
        }
        const grabOffsetX =
          typeof command.grabOffsetX === 'number' && Number.isFinite(command.grabOffsetX)
            ? command.grabOffsetX
            : undefined
        const grabOffsetY =
          typeof command.grabOffsetY === 'number' && Number.isFinite(command.grabOffsetY)
            ? command.grabOffsetY
            : undefined
        const started = this.#host.startTabDrag(this.id, {
          tabId: command.id,
          screenX: command.screenX,
          screenY: command.screenY,
          ...(grabOffsetX !== undefined ? { grabOffsetX } : {}),
          ...(grabOffsetY !== undefined ? { grabOffsetY } : {}),
        })
        if (!started) return
        const dismissedPopovers = this.#dismissToolbarPopovers()
        const hadSuggestions = this.#suggested !== null
        this.#dismissSuggestions()
        this.#closeMainFiller()
        if (dismissedPopovers || hadSuggestions) this.publish()
        return
      }
      case 'tab-drag-move': {
        if (
          typeof command.screenX !== 'number' ||
          typeof command.screenY !== 'number' ||
          !Number.isFinite(command.screenX) ||
          !Number.isFinite(command.screenY)
        ) {
          return
        }
        this.#host.moveTabDrag(this.id, command.screenX, command.screenY)
        return
      }
      case 'tab-drag-end': {
        if (
          typeof command.screenX !== 'number' ||
          typeof command.screenY !== 'number' ||
          !Number.isFinite(command.screenX) ||
          !Number.isFinite(command.screenY)
        ) {
          this.#host.cancelTabDrag(this.id)
          return
        }
        this.#host.endTabDrag(this.id, command.screenX, command.screenY)
        return
      }
      case 'tab-drag-cancel':
        this.#host.cancelTabDrag(this.id)
        return
      case 'quit':
        this.#closeMenu(false)
        app.quit()
        return
      case 'open-tab-menu':
        if (this.#dismissToolbarPopovers()) this.publish()
        openTabMenu(this.window, command.x, command.y, (isPrivate) => {
          void this.handleCommand({ type: 'new-tab', isPrivate })
        })
        return
      case 'open-tab-context-menu': {
        if (this.#dismissToolbarPopovers()) this.publish()
        if (this.window.isDestroyed()) return
        const tab = this.tabs.stateOf(command.id)
        if (!tab || ![command.x, command.y].every(Number.isFinite)) return
        const [width = 0, height = 0] = this.window.getContentSize()
        const x = Math.min(Math.max(0, Math.round(command.x)), Math.max(0, width - 1))
        const y = Math.min(Math.max(0, Math.round(command.y)), Math.max(0, height - 1))
        openTabContextMenu(
          this.window,
          tab,
          { x, y },
          {
            onPin: (pinned) => {
              void this.handleCommand({ type: 'pin-tab', id: tab.id, pinned })
            },
            onMute: (muted) => {
              void this.handleCommand({ type: 'mute-tab', id: tab.id, muted })
            },
            onDuplicate: () => {
              void this.handleCommand({ type: 'duplicate-tab', id: tab.id })
            },
            onMoveToNewWindow: () => {
              void this.handleCommand({ type: 'move-tab-to-new-window', id: tab.id })
            },
            canMoveToNewWindow: this.tabs.count > 1,
            onClose: () => {
              void this.handleCommand({ type: 'close-tab', id: tab.id })
            },
            onCloseOthers: () => {
              void this.handleCommand({ type: 'close-other-tabs', id: tab.id })
            },
            hasClosableOthers: this.tabs.closableOtherTabs(tab.id).length > 0,
          },
        )
        return
      }
      case 'duplicate-tab': {
        const wasInSettings = this.#settingsTab?.active === true
        if (this.tabs.duplicateTab(command.id) && wasInSettings) {
          this.#leaveSettings()
          this.tabs.focusActive()
        }
        return
      }
      case 'close-active-tab':
        if (this.#settingsTab?.active) await this.handleCommand({ type: 'close-settings' })
        else this.tabs.closeActive()
        return
      case 'toggle-site-info': {
        const closedOthers = this.#dismissToolbarPopovers('security')
        const activeId = this.tabs.activeId
        if (
          activeId === null ||
          this.#settingsTab?.active ||
          (this.#siteInfoOpen !== null && this.#siteInfoOpen.tabId === activeId)
        ) {
          const closedSiteInfo = this.#detachSiteInfo()
          if (closedSiteInfo || closedOthers) this.publish()
          return
        }
        const page = this.tabs.contentsOf(activeId)
        if (
          !page ||
          page.isDestroyed() ||
          this.tabs.siteInfoFor(activeId) === null ||
          ![command.x, command.y, command.width, command.height].every(Number.isFinite)
        ) {
          const closedSiteInfo = this.#detachSiteInfo()
          if (closedSiteInfo || closedOthers) this.publish()
          return
        }
        this.#openSiteInfo(activeId, page, {
          x: command.x,
          y: command.y,
          width: Math.max(0, command.width),
          height: Math.max(0, command.height),
        })
        return
      }
      case 'close-site-info':
        this.#closeSiteInfo()
        return
      case 'revoke-certificate': {
        this.#closeSiteInfo()
        const taken = this.tabs.exceptionOf(command.tabId)
        if (taken) await this.#takeBack(taken.session, new Set([taken.origin]), command.tabId)
        return
      }
      case 'revoke-certificate-origin': {
        // Only an origin this profile lists has sessions here: anything else does nothing.
        const sessions = this.profile.certificates.listedWith(command.origin)
        await Promise.all(sessions.map((own) => this.#takeBack(own, new Set([command.origin]))))
        return
      }
      case 'security-size':
        this.#securityCard.setHeight(command.height)
        return
      case 'fill-login':
        this.filler.fill(command.id)
        return
      case 'find-open':
        if (this.#dismissToolbarPopovers()) this.publish()
        this.#finder.open(this.tabs.onScreen)
        return
      case 'find':
        this.#finder.search(command.text)
        return
      case 'find-step':
        this.#finder.step(command.forward)
        return
      case 'find-close':
        this.#finder.close()
        this.tabs.focusActive()
        return
      case 'find-size':
        this.#find.setHeight(command.height)
        return
      case 'remove-visit': {
        const url = history.remove(command.id)
        if (url !== undefined) {
          for (const win of this.#host.windowsForProfile(this.profile.id)) {
            win.tabs.forgetPast(url)
          }
          this.#erased(command.type, url)
        }
        return
      }
      case 'clear-history':
        this.#erased(command.type)
        for (const win of this.#host.windowsForProfile(this.profile.id)) {
          win.tabs.forgetPast()
        }
        history.clear()
        return
      case 'toggle-bookmark': {
        this.#closeMenu()
        const tab = this.tabs.activeId === null ? undefined : this.tabs.stateOf(this.tabs.activeId)
        if (!tab || this.#settingsTab?.active) return
        const wasMarked = bookmarks.has(tab.url)
        bookmarks.toggle({
          url: tab.url,
          title: tab.title,
          icon: this.tabs.icons.keptOf(tab.id),
        })
        if (wasMarked) this.#erased(command.type)
        return
      }
      case 'open-bookmark-editor': {
        if (this.#bookmarkEditorOpen !== null) {
          this.#closeBookmarkEditor()
          return
        }
        const activeId = this.tabs.activeId
        const tab = activeId === null ? undefined : this.tabs.stateOf(activeId)
        if (!tab || this.#settingsTab?.active || keptAddress(tab.url) === null) return
        const existing = bookmarks.findByUrl(tab.url)
        let mode: 'added' | 'edit'
        let bookmarkId: string
        if (existing) {
          mode = 'edit'
          bookmarkId = existing.link.id
        } else {
          const added = bookmarks.add({
            url: tab.url,
            title: tab.title,
            icon: this.tabs.icons.keptOf(tab.id),
          })
          if (!added) return
          mode = 'added'
          bookmarkId = added.id
        }
        const anchor: BookmarkEditorAnchor = {}
        if (typeof command.x === 'number' && Number.isFinite(command.x)) anchor.x = command.x
        if (typeof command.y === 'number' && Number.isFinite(command.y)) anchor.y = command.y
        if (typeof command.width === 'number' && Number.isFinite(command.width)) {
          anchor.width = Math.max(0, command.width)
        }
        if (typeof command.height === 'number' && Number.isFinite(command.height)) {
          anchor.height = Math.max(0, command.height)
        }
        const page = this.tabs.onScreen ?? this.tabs.contentsOf(tab.id) ?? null
        this.#openBookmarkEditor(
          mode,
          bookmarkId,
          tab.id,
          tab.url,
          page,
          Object.keys(anchor).length > 0 ? anchor : null,
        )
        return
      }
      case 'close-bookmark-editor':
        this.#closeBookmarkEditor(command.restoreFocus !== false)
        return
      case 'bookmark-editor-size':
        this.#bookmarkEditorCard.setHeight(command.height)
        this.#focusBookmarkEditorIfReady()
        return
      case 'update-bookmark':
        bookmarks.updateBookmark(command.id, command.title, command.folderId, command.newFolderName)
        return
      case 'rename-bookmark':
        if ('id' in command) bookmarks.renameById(command.id, command.title)
        else bookmarks.rename(command.url, command.title)
        return
      case 'remove-bookmark':
        bookmarks.remove(command.url)
        this.#erased(command.type)
        return
      case 'set-bookmarks-bar': {
        if (typeof command.show !== 'boolean') return
        if (!this.profile.setBookmarksBar(command.show)) return
        if (!command.show) this.#detachBookmarkFolder()
        this.#dismissSuggestions()
        this.#closeMainFiller()
        this.#host.syncProfileChromeHeight(this.profile.id)
        this.#host.refreshMenu()
        this.#host.publishProfile(this.profile.id)
        return
      }
      case 'create-bookmark-folder':
        bookmarks.createFolder(command.name, command.moveBookmarkId)
        return
      case 'rename-bookmark-folder':
        bookmarks.renameFolder(command.id, command.name)
        return
      case 'delete-bookmark-item': {
        const wasEditorTarget = this.#bookmarkEditorOpen?.id === command.id
        const deleted = bookmarks.deleteItem(command.id, command.folderId)
        if (deleted) this.#erased(command.type)
        if (
          command.folderId === undefined &&
          this.#bookmarkFolderOpen?.id === command.id &&
          bookmarks.findFolder(command.id) === null
        ) {
          this.#closeBookmarkFolder()
        }
        if (wasEditorTarget && (deleted || bookmarks.findLocation(command.id) === null)) {
          if (this.#detachBookmarkEditor()) this.publish()
          if (!this.window.isDestroyed() && (this.window.isFocused() || HIDDEN)) {
            this.tabs.focusActive()
          }
        }
        return
      }
      case 'move-bookmark-item':
        bookmarks.moveItem({
          id: command.id,
          ...(command.fromFolderId !== undefined ? { fromFolderId: command.fromFolderId } : {}),
          ...(command.toFolderId !== undefined ? { toFolderId: command.toFolderId } : {}),
          ...(command.targetId !== undefined ? { targetId: command.targetId } : {}),
          ...(command.position !== undefined ? { position: command.position } : {}),
        })
        return
      case 'open-bookmark-folder': {
        if (typeof command.id !== 'string' || ![command.x, command.width].every(Number.isFinite)) {
          this.#closeBookmarkFolder()
          return
        }
        if (this.#bookmarkFolderOpen?.id === command.id) {
          this.#closeBookmarkFolder()
          return
        }
        this.#openBookmarkFolder(command.id, { x: command.x, width: Math.max(0, command.width) })
        return
      }
      case 'close-bookmark-folder':
        this.#closeBookmarkFolder()
        return
      case 'bookmarks-folder-size':
        this.#bookmarksFolderCard.setHeight(command.height)
        return
      case 'open-bookmark-menu': {
        if (this.window.isDestroyed() || ![command.x, command.y].every(Number.isFinite)) return
        let offsetX = 0
        let offsetY = 0
        if (sender === this.#bookmarksFolderCard.contents) {
          const overlayBounds = this.#bookmarksFolderCard.visibleBounds
          if (overlayBounds === null) return
          offsetX = overlayBounds.x
          offsetY = overlayBounds.y
        }
        if (this.#dismissToolbarPopovers('bookmarks-folder')) this.publish()
        const x = command.x + offsetX
        const y = command.y + offsetY
        const triggerNewFolder = (): void => {
          this.#closeBookmarkFolder()
          if (this.window.isDestroyed() || this.#ui.isDestroyed()) return
          if (this.window.isFocused()) this.#ui.focus()
          this.#ui.send('bookmark-action', { type: 'new-folder' })
        }
        if (command.id === undefined) {
          this.#closeBookmarkFolder()
          openBookmarkContextMenu(
            this.window,
            { x, y },
            { kind: 'bar', onNewFolder: triggerNewFolder },
          )
          return
        }
        if (command.folderId !== undefined) {
          const link = bookmarks.findLink(command.id, command.folderId)
          if (!link) return
          const folderId = command.folderId
          openBookmarkContextMenu(
            this.window,
            { x, y },
            {
              kind: 'folder-link',
              onOpenInNewTab: () => {
                this.#closeBookmarkFolder()
                void this.handleCommand({ type: 'new-tab', url: link.url })
              },
              onRenameLink: () => {
                if (
                  this.window.isDestroyed() ||
                  this.#bookmarksFolderCard.contents.isDestroyed() ||
                  this.#bookmarkFolderOpen?.id !== folderId
                ) {
                  return
                }
                if (this.window.isFocused()) this.#bookmarksFolderCard.contents.focus()
                this.#bookmarksFolderCard.contents.send('bookmark-action', {
                  type: 'rename-link',
                  id: link.id,
                  folderId,
                })
              },
              onMoveToBar: () => {
                void this.handleCommand({
                  type: 'move-bookmark-item',
                  id: link.id,
                  fromFolderId: folderId,
                })
              },
              onDelete: () => {
                void this.handleCommand({
                  type: 'delete-bookmark-item',
                  id: link.id,
                  folderId,
                })
              },
            },
          )
          return
        }
        this.#closeBookmarkFolder()
        const folder = bookmarks.findFolder(command.id)
        if (folder) {
          openBookmarkContextMenu(
            this.window,
            { x, y },
            {
              kind: 'folder',
              onRenameFolder: () => {
                if (this.window.isDestroyed() || this.#ui.isDestroyed()) return
                if (this.window.isFocused()) this.#ui.focus()
                this.#ui.send('bookmark-action', { type: 'rename-folder', id: folder.id })
              },
              onNewFolder: triggerNewFolder,
              onDelete: () => {
                void this.handleCommand({ type: 'delete-bookmark-item', id: folder.id })
              },
            },
          )
          return
        }
        const link = bookmarks.findLink(command.id)
        if (!link) return
        openBookmarkContextMenu(
          this.window,
          { x, y },
          {
            kind: 'link',
            onOpenInNewTab: () => {
              void this.handleCommand({ type: 'new-tab', url: link.url })
            },
            onRenameLink: () => {
              if (this.window.isDestroyed() || this.#ui.isDestroyed()) return
              if (this.window.isFocused()) this.#ui.focus()
              this.#ui.send('bookmark-action', { type: 'rename-link', id: link.id })
            },
            onNewFolder: triggerNewFolder,
            onDelete: () => {
              void this.handleCommand({ type: 'delete-bookmark-item', id: link.id })
            },
          },
        )
        return
      }
      case 'pause-download':
        downloads.pause(command.id)
        return
      case 'resume-download':
        downloads.resume(command.id)
        return
      case 'cancel-download':
        downloads.cancel(command.id)
        return
      case 'open-download':
        await downloads.open(command.id)
        return
      case 'show-download':
        downloads.showInFolder(command.id)
        return
      case 'copy-download-link':
        await downloads.copyLink(command.id)
        return
      case 'remove-download':
        downloads.remove(command.id)
        this.#erased(command.type)
        return
      case 'clear-downloads':
        downloads.clearFinished()
        this.#erased(command.type)
        return
      case 'mark-downloads-seen':
        if (this.isViewingDownloads()) downloads.markAllSeen()
        return
      case 'open-downloads-popover': {
        if (this.#downloadsOpen) {
          this.#closeDownloadsPopover()
          return
        }
        const anchor: PopoverAnchor = {}
        if (typeof command.x === 'number' && Number.isFinite(command.x)) anchor.x = command.x
        if (typeof command.y === 'number' && Number.isFinite(command.y)) anchor.y = command.y
        if (typeof command.width === 'number' && Number.isFinite(command.width)) {
          anchor.width = Math.max(0, command.width)
        }
        if (typeof command.height === 'number' && Number.isFinite(command.height)) {
          anchor.height = Math.max(0, command.height)
        }
        this.#openDownloadsPopover(Object.keys(anchor).length > 0 ? anchor : null)
        return
      }
      case 'close-downloads-popover':
        this.#closeDownloadsPopover(command.restoreFocus !== false)
        return
      case 'downloads-popover-size':
        this.#downloadsCard.setHeight(command.height)
        if (
          this.#downloadsNeedsFocus &&
          this.#downloadsOpen &&
          command.height > 0 &&
          !this.window.isDestroyed() &&
          this.window.isFocused()
        ) {
          this.#downloadsNeedsFocus = false
          this.#downloadsCard.contents.focus()
        }
        return
      case 'toggle-extension': {
        if (!this.#extensions) return
        const enabled: unknown = command.enabled
        if (typeof enabled !== 'boolean') return
        await this.#extensions.setEnabled(command.id, enabled)
        return
      }
      case 'remove-extension':
        if (!this.#extensions) return
        await this.#extensions.remove(command.id)
        this.#erased(command.type)
        return
      case 'open-extension-options': {
        if (!this.#extensions) return
        const optionsUrl = this.#extensions.optionsUrlOf(command.id)
        if (optionsUrl !== null) {
          this.#extensions.closePopup()
          this.#leaveSettings()
          this.tabs.open(optionsUrl)
        }
        return
      }
      case 'activate-extension': {
        if (!this.#extensions) return
        const activeId = this.tabs.activeId
        const page = activeId === null ? undefined : this.tabs.contentsOf(activeId)
        const button: unknown = command.button
        if (
          !page ||
          page.isDestroyed() ||
          this.#settingsTab?.active ||
          (button !== 'left' && button !== 'right') ||
          ![command.x, command.y, command.width, command.height].every(Number.isFinite)
        ) {
          return
        }
        this.#closeMainFiller()
        if (this.#dismissToolbarPopovers('extensions')) this.publish()
        this.#extensions.activateAction(
          command.id,
          page,
          {
            x: command.x,
            y: command.y,
            width: Math.max(0, command.width),
            height: Math.max(0, command.height),
          },
          button,
        )
        return
      }
      case 'open-web-store':
        if (!this.#extensions) return
        this.#extensions.closePopup()
        this.#leaveSettings()
        this.tabs.open(CHROME_WEB_STORE_URL)
        return
      case 'close-settings':
        if (this.tabs.isEmpty) this.window.close()
        else this.#showSettings(null)
        return
      case 'save-settings': {
        const prevApp = this.#appContext.settings
        const nextApp = parseAppSettings(command.settings, prevApp)
        const appChanged =
          nextApp.language !== prevApp.language ||
          nextApp.updates !== prevApp.updates ||
          nextApp.agentAttention !== prevApp.agentAttention ||
          nextApp.agentAlertSound !== prevApp.agentAlertSound
        let appSaved = false
        try {
          if (appChanged) {
            this.#appContext.saveSettings(nextApp)
            appSaved = true
          }
          this.profile.savePreferences(command.settings)
        } catch (error: unknown) {
          if (appSaved) {
            try {
              this.#appContext.saveSettings(prevApp)
            } catch (rollbackError: unknown) {
              console.error('Could not roll back app settings:', rollbackError)
            }
          }
          throw error
        } finally {
          this.#host.syncProfileChromeHeight(this.profile.id)
          this.#host.refreshMenu()
          if (appChanged) this.#host.publishAll()
          else this.#host.publishProfile(this.profile.id)
        }
        return
      }
      case 'set-agent-attention': {
        if (this.#appContext.setAgentAttention(command.mode).changed) {
          this.#host.publishAll()
        }
        return
      }
      case 'set-agent-alert-sound': {
        if (this.#appContext.setAgentAlertSound(command.enabled).changed) {
          this.#host.publishAll()
        }
        return
      }
      case 'set-ask-where-to-save': {
        if (typeof command.ask !== 'boolean' || !this.profile.setAskWhereToSave(command.ask)) {
          return
        }
        this.#host.publishProfile(this.profile.id)
        return
      }
      case 'toggle-ad-block-site': {
        if (!this.profile.settings.adBlock || this.#settingsTab?.active) return
        const host = normalizeAdBlockHost(command.host)
        if (host === '' || isLocalHost(host)) return
        const activeId = this.tabs.activeId
        if (activeId === null) return
        const page = this.tabs.contentsOf(activeId)
        const activeTab = this.tabs.stateOf(activeId)
        if (
          !page ||
          page.isDestroyed() ||
          !activeTab ||
          activeTab.certificateError !== null ||
          activeTab.error !== null ||
          siteHostOf(activeTab.url) !== host
        ) {
          return
        }
        if (this.tabs.isPrivate(activeId)) {
          if (this.profile.privateAdBlock.toggle(page.session, host) === null) return
          this.publish()
        } else {
          const wasPaused = this.profile.adBlockAllowlist.has(host)
          if (!this.profile.toggleAdBlockHost(host)) return
          if (wasPaused) this.#erased(command.type)
          this.#host.publishProfile(this.profile.id)
        }
        const agent = this.#agentOf(activeId)
        const isRunningAgent =
          agent !== undefined &&
          (this.profile.tools?.isActing(activeId) === true ||
            (agent.connected && !agent.paused && agent.doing !== null))
        if (!isRunningAgent) this.tabs.reloadActiveSite(host)
        return
      }
      case 'remove-ad-block-allow': {
        if (!this.profile.removeAdBlockHost(command.host)) return
        this.#erased(command.type)
        this.#host.publishProfile(this.profile.id)
        return
      }
      case 'clear-data': {
        // First, so that what fails below does not leave them behind.
        this.#erased(command.type)
        const records = [
          () => {
            permissions.forgetAll()
          },
          () => {
            for (const win of this.#host.windowsForProfile(this.profile.id)) {
              win.tabs.forgetPast()
            }
          },
          () => {
            history.clear()
          },
        ]
        await clearBrowsingData(records, async (keep) => {
          const accountIds = vault.list().map((item) => item.id)
          const partitions = await savedPartitionsForProfile(
            this.#appContext.userDataDir,
            this.profile.id,
            accountIds,
          )
          await Promise.all(
            partitions.map(async (partition) => {
              const own = session.fromPartition(partition)
              this.profile.siteCerts.forgetSession(own)
              await own.clearData().catch(keep)
              // Also when the data stayed: the exceptions do not.
              await this.#takeBack(own, this.profile.certificates.originsOf(own)).catch(keep)
            }),
          )
          if (this.#extensions) await this.#extensions.restartWorkers()
        })
        return
      }
      case 'answer-permission':
        await permissions.answer(command.id, command.answer, (page) => this.tabs.ownsPage(page))
        return
      case 'share': {
        const owns = (candidate: WebContents): boolean => this.tabs.ownsPage(candidate)
        const page = permissions.sharingWith(command.id, owns)
        if (!page) return
        const streams = await streamsOf(command.choice, (tab) => {
          const owner = this.#host.byPageId(tab)
          return owner && owner.profile.id === this.profile.id
            ? owner.tabs.openedPage(tab)
            : Promise.resolve(undefined)
        })
        // The page may have left while the person was choosing.
        if (!streams || permissions.sharingWith(command.id, owns) !== page) return
        give(page, streams, () => {
          permissions.share(command.id)
        })
        return
      }
      case 'forget-permission':
        permissions.forget(command.rule)
        this.#erased(command.type)
        return
      case 'toggle-panel':
        this.showPanel(!this.#panelOpen)
        return
      case 'ask-size':
        this.#ask.setHeight(command.height)
        return
      case 'hud-size':
        this.#hud.setSize(command.height, command.width)
        return
      case 'hud-compact':
        if (!this.profile.setHudCompact(command.compact)) return
        this.#host.publishProfile(this.profile.id)
        return
      case 'hud-drag':
        this.#hud.dragBy(command.dx, command.dy)
        return
      case 'hud-drop':
        this.#hud.dropToCorner((corner) => {
          if (this.profile.setHudCorner(corner)) {
            for (const win of this.#host.windowsForProfile(this.profile.id)) {
              if (win !== this) {
                win.syncChromeHeight()
                win.publish()
              }
            }
          }
        }, command.instant === true)
        return
      case 'hud-drag-cancel':
        this.#hud.cancelDrag(command.instant === true)
        return
      case 'update-size':
        this.#news.setHeight(command.height)
        return
      case 'check-updates':
        await this.#updates.check()
        return
      case 'install-update':
        this.#updates.install()
        return
      case 'put-away-update':
        this.#updates.putAway()
        return
      case 'dismiss-clock-warning':
        this.setClockWarning(null)
        return
      case 'open-release':
        if (!('version' in this.#updates.state)) return
        // Reading about a version that is ready must not take its button away.
        if (this.#updates.state.step === 'by-hand') this.#updates.putAway()
        this.#leaveSettings()
        this.tabs.open(`${RELEASES}/tag/v${this.#updates.state.version}`)
        return
      case 'write-to-support':
        await writeToSupport()
        return
      case 'pause-agent':
        if (!command.paused) this.profile.tools?.giveBack(command.id)
        agents.get(command.id)?.setPaused(command.paused)
        return
      case 'release-tabs':
        for (const win of this.#host.windowsForProfile(this.profile.id)) {
          for (const id of win.tabs.ownedBy(command.agentId)) {
            this.profile.tools?.release(id, agents.get(command.agentId))
          }
        }
        agents.get(command.agentId)?.setPaused(false)
        return
      case 'show-asked-file':
        desk.showFile(command.id, command.index, {
          windowId: this.id,
          resolveOwner: this.#resolveLoginTargetOwner,
          fallbackWindowId: this.#fallbackWindowId(),
        })
        return
      case 'answer-login': {
        if (this.isClosing()) return
        const formBefore = this.#loginDraft()?.asked
        const answered = await desk.answer(command.id, command.answer, {
          windowId: this.id,
          resolveOwner: this.#resolveLoginTargetOwner,
          fallbackWindowId: this.#fallbackWindowId(),
        })
        const form = this.#loginDraft()?.asked
        // A new form, also over one left behind; a plain yes makes none.
        if (answered && form !== undefined && form !== formBefore) {
          // Over another form, what to go back to is still what was there before the first.
          // A form left behind means the person is on a tab now: they are not sent into Settings.
          if (formBefore === undefined) this.#beforeDraft = this.#settingsTab
          else if (this.#settingsTab?.active !== true && this.#beforeDraft !== null) {
            this.#beforeDraft = { ...this.#beforeDraft, active: false }
          }
          this.#openSettings('accounts')
        }
        return
      }
      case 'save-login':
        // The form came up by itself for an agent, so it also goes away by itself.
        if (this.#loginDraft() !== null) {
          const consumed = await desk.save(command.form, command.allowAgent, {
            consumeDraft: true,
            windowId: this.id,
          })
          if (consumed && !this.isDestroyed() && !this.isClosing() && this.#loginDraft() === null) {
            this.#showSettings(this.#beforeDraft)
          }
        } else {
          await desk.save(command.form, false, { consumeDraft: false, windowId: this.id })
        }
        return
      case 'drop-login-draft':
        if (this.#loginDraft() !== null) {
          desk.dropDraft({ windowId: this.id })
          this.#showSettings(this.#beforeDraft)
        }
        return
      case 'save-site':
        await desk.saveSite(command.site, command.address)
        this.#host.publishProfile(this.profile.id)
        return
      case 'remove-login': {
        await removeLogin(desk, command.id, (type) => {
          this.#erased(type)
        })
        for (const win of this.#host.windowsForProfile(this.profile.id)) {
          win.tabs.closeAccount(command.id)
        }
        try {
          if (isValidAccountId(command.id)) {
            let partition: string | null = null
            try {
              partition = partitionOfAccount(this.profile.id, command.id)
            } catch {
              partition = null
            }
            if (partition !== null) {
              const own = session.fromPartition(partition)
              this.profile.siteCerts.forgetSession(own)
              this.profile.certificates.forgetSession(own)
              for (const win of this.#host.windowsForProfile(this.profile.id)) {
                win.forgetExtensionSession(own)
              }
              await own.clearData()
            }
          }
        } finally {
          this.#host.publishProfile(this.profile.id)
        }
        return
      }
      case 'clear-set-aside-passwords':
        await vault.clearSetAside(command.id, command.revision)
        this.#erased(command.type)
        this.#host.publishProfile(this.profile.id)
        return
      case 'remove-agent-permission': {
        const still = await desk.removePermission(command.id)
        this.#erased(command.type)
        this.#host.publishProfile(this.profile.id)
        return still
      }
      case 'open-login': {
        const login = vault.find(command.id)
        if (!login) return
        this.#leaveSettings()
        this.tabs.open(login.origin, login)
        return
      }
      case 'resolve-agent': {
        const agent = agents.get(command.id)
        this.profile.tools?.giveBack(command.id)
        agent?.setPaused(false)
        agent?.resolveNeed()
        return
      }
      case 'focus-waiting-agent': {
        const requests = requestsOf(this.#waitingTargets(command.agentId))
        const target = nextRequest([...requests.values()], agents.shownRequest, (request) => {
          if (request.window.id !== this.id) return false
          if (request.tabId === null && request.openPanel) return this.#panelOpen
          if (this.#settingsTab?.active) return false
          return request.tabId === null || this.tabs.activeId === request.tabId
        })
        if (!target) {
          this.showPanel(command.fromCard === true || !this.#panelOpen)
          return
        }
        agents.shownRequest = target.agentId
        if (target.window.id !== this.id) {
          this.#host.focusWindow(target.window)
        }
        target.window.focusTabForAttention(target.tabId, { automatic: false })
        if (target.tabId === null && target.openPanel) {
          target.window.showPanel(true)
        }
        return
      }
      case 'open-profiles': {
        if (this.#profilesOpen) {
          this.#closeProfilesPopover()
          return
        }
        const anchor: ProfilesPopoverAnchor = {}
        if (typeof command.x === 'number' && Number.isFinite(command.x)) anchor.x = command.x
        if (typeof command.y === 'number' && Number.isFinite(command.y)) anchor.y = command.y
        if (typeof command.width === 'number' && Number.isFinite(command.width)) {
          anchor.width = Math.max(0, command.width)
        }
        if (typeof command.height === 'number' && Number.isFinite(command.height)) {
          anchor.height = Math.max(0, command.height)
        }
        this.#openProfilesPopover(Object.keys(anchor).length > 0 ? anchor : null)
        return
      }
      case 'close-profiles':
        this.#closeProfilesPopover(command.restoreFocus !== false)
        return
      case 'profiles-size':
        this.#profilesCard.setHeight(command.height)
        this.#focusProfilesIfReady()
        return
      case 'switch-profile': {
        if (!isValidProfileId(command.profileId)) return
        if (this.#dismissToolbarPopovers()) this.publish()
        this.#host.switchProfile(command.profileId)
        return
      }
      case 'create-profile': {
        this.#host.createProfile({
          name: command.name,
          color: command.color,
          ...(command.avatar !== undefined ? { avatar: command.avatar } : {}),
        })
        if (this.#dismissToolbarPopovers()) this.publish()
        return
      }
      case 'update-profile': {
        if (!isValidProfileId(command.profileId)) return
        this.#host.updateProfile(command.profileId, {
          ...(command.name !== undefined ? { name: command.name } : {}),
          ...(command.color !== undefined ? { color: command.color } : {}),
          ...(command.avatar !== undefined ? { avatar: command.avatar } : {}),
        })
        return
      }
      case 'delete-profile': {
        if (!isValidProfileId(command.profileId)) return
        if (command.profileId === DEFAULT_PROFILE_ID) {
          throw new Error('Cannot delete the default profile')
        }
        if (command.profileId === this.profile.id) {
          if (this.#dismissToolbarPopovers()) this.publish()
          setImmediate(() => {
            this.#host.deleteProfile(command.profileId).catch((error: unknown) => {
              console.error(`Could not delete profile "${command.profileId}":`, error)
              this.#tellNotDeleted()
            })
          })
          return
        }
        await this.#host.deleteProfile(command.profileId)
        if (!this.isDestroyed() && this.#dismissToolbarPopovers()) this.publish()
        return
      }
      default: {
        const settingsSection =
          command.type === 'navigate' ? settingsSectionOf(command.input) : null
        if (LEAVE_SETTINGS.includes(command.type)) {
          const closedMenu = this.#menuOpen !== null
          const closedOthers = this.#dismissToolbarPopovers('menu')
          this.#closeMenu(settingsSection === null)
          if (!closedMenu && closedOthers) this.publish()
        } else if (command.type === 'devtools' || command.type === 'print') {
          if (this.#dismissToolbarPopovers()) this.publish()
        }
        if (command.type === 'navigate') {
          if (settingsSection) {
            this.#openSettings(settingsSection)
            return
          }
          // The page behind the settings is not the one the person means to replace.
          if (this.#settingsTab?.active) this.tabs.run({ type: 'new-tab' })
        }
        if (LEAVE_SETTINGS.includes(command.type)) this.#leaveSettings()
        // Going back, reloading or zooming is for the page on screen, not for one behind.
        else if (this.#settingsTab?.active && !WHILE_SETTINGS.includes(command.type)) return
        // Only now: a command that moved nothing leaves the tab as the agent moved it.
        if (PERSON_MOVES.includes(command.type) && this.tabs.activeId !== null) {
          this.profile.tools?.moved(this.tabs.activeId)
        }
        this.tabs.run(command)
        // Nothing to reopen or to go to: the settings do not leave the window without a tab.
        if (this.tabs.isEmpty && this.#settingsTab?.active === false) this.tabs.open()
      }
    }
  }

  /**
   * Idempotently disposes every per-window view, drop-list, overlay card, listener, timer,
   * popup list, filler, finder, extension bridge, and tab collection.
   */
  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    this.#closingMain = true
    if (this.#closeTimer !== null) {
      clearTimeout(this.#closeTimer)
      this.#closeTimer = null
    }

    if (!this.window.isDestroyed()) {
      this.window.off('ready-to-show', this.#onReadyToShow)
      this.window.off('focus', this.#onFocus)
      this.window.off('enter-full-screen', this.#onFullScreenChange)
      this.window.off('leave-full-screen', this.#onFullScreenChange)
      this.window.off('blur', this.#onBlur)
      this.window.off('move', this.#onMove)
      this.window.off('resize', this.#onResize)
      this.window.off('close', this.#onClose)
      this.window.off('closed', this.#onClosed)
    }
    if (!this.#ui.isDestroyed()) {
      this.#ui.off('before-input-event', this.#onSiteInfoKey)
      this.#ui.off('before-input-event', this.#onUiExtensionBeforeInput)
      this.#ui.off('input-event', this.#onUiExtensionInput)
      this.#ui.off('before-input-event', this.#onBookmarkFolderKey)
      this.#ui.off('before-input-event', this.#onBookmarkEditorKey)
      this.#ui.off('before-input-event', this.#onDownloadsKey)
      this.#ui.off('before-input-event', this.#onMenuKey)
      this.#ui.off('before-input-event', this.#onProfilesKey)
      this.#ui.off('focus', this.#closeMainFiller)
    }
    if (!this.#securityCard.contents.isDestroyed()) {
      this.#securityCard.contents.off('before-input-event', this.#onSiteInfoKey)
    }
    for (const overlay of this.#menuDismissOverlays) {
      if (!overlay.isDestroyed()) {
        overlay.off('before-input-event', this.#onMenuOverlayKey)
        overlay.off('before-mouse-event', this.#onMenuOverlayMouse)
      }
    }
    for (const overlay of this.#profilesDismissOverlays) {
      if (!overlay.isDestroyed()) {
        overlay.off('before-input-event', this.#onProfilesOverlayKey)
        overlay.off('before-mouse-event', this.#onProfilesOverlayMouse)
      }
    }

    this.#host.cancelTabDrag(this.id)
    this.#dismissToolbarPopovers()
    this.#suggested = null
    this.#finder.close()
    this.filler.dispose()
    this.profile.permissions.dropFor((page) => this.tabs.ownsPage(page))
    this.profile.desk.dropForWindow(this.id, (tabId) => this.tabs.hasPage(tabId))
    this.tabs.closePopups()
    for (const [popup, list] of [...this.#popupLists]) {
      this.#popupLists.delete(popup)
      this.#screens.delete(list.contents)
      list.dispose()
    }
    this.#suggestions.dispose()
    this.#accounts.dispose()
    for (const card of this.#allCards) card.dispose()
    this.tabs.dispose()
    this.#extensions?.dispose()
    this.#screens.clear()
    if (!this.window.isDestroyed()) this.window.destroy()
  }

  #topHeight(): number {
    return toolbarHeightOf(this.profile.settings.showBookmarksBar)
  }

  #resolve(input: string): string {
    return resolveAddress(input, SEARCH_ENGINES[this.profile.settings.searchEngine].url)
  }

  #agentOf(tab: number): Agent | undefined {
    return this.profile.agents.get(this.tabs.ownerOf(tab) ?? null)
  }

  readonly #resolveLoginTargetOwner = (target: LoginPromptTarget): number | null => {
    if (target.tabId !== undefined) {
      const owner = this.#host.byPageId(target.tabId)
      if (
        !owner ||
        owner.isDestroyed() ||
        owner.isClosing() ||
        owner.profile.id !== this.profile.id
      ) {
        return null
      }
      return owner.id
    }
    if (target.windowId !== undefined) {
      const owner = this.#host
        .windowsForProfile(this.profile.id)
        .find((win) => win.id === target.windowId && !win.isDestroyed() && !win.isClosing())
      return owner?.id ?? null
    }
    return null
  }

  #fallbackWindowId(): number | null {
    return this.#host.focusedOrLast(this.profile.id)?.id ?? null
  }

  #permissionPrompt(): PermissionPrompt | null {
    if (this.isDestroyed() || this.isClosing()) return null
    return this.profile.permissions.promptFor(
      (page) => this.tabs.ownsPage(page),
      (page) => {
        const agent = this.#agentOf(page.id)
        return agent?.connected ? agent : undefined
      },
    )
  }

  /** Everything that waits for the person in this profile, in any of its windows. */
  #waitingTargets(preferredAgentId?: string) {
    const { agents, desk, permissions } = this.profile
    return collectWaitingAgentTargets({
      profileId: this.profile.id,
      agents: agents.all(),
      loginPrompts: desk.pendingAgentPrompts(),
      permissionEntries: permissions.pendingEntries().map((entry) => ({
        id: entry.id,
        pageId: entry.page.id,
        body: questionOf(entry.permissions, texts(), entry.origin),
      })),
      windows: this.#host.windowsForProfile(this.profile.id),
      byPageId: (pageId) => this.#host.byPageId(pageId),
      fallbackWindow: () => this,
      ...(preferredAgentId !== undefined ? { preferredAgentId } : {}),
    })
  }

  #loginPrompt(): LoginPrompt | null {
    if (this.isDestroyed() || this.isClosing()) return null
    return this.profile.desk.promptFor(
      this.id,
      this.#resolveLoginTargetOwner,
      this.#fallbackWindowId(),
    )
  }

  #loginDraft(): LoginForm | null {
    if (this.isDestroyed() || this.isClosing()) return null
    return this.profile.desk.draftFor(this.id)
  }

  #loadOverlay(contents: WebContents, hash: string): void {
    const load = this.#devUrl
      ? contents.loadURL(`${this.#devUrl}#${hash}`)
      : contents.loadFile(this.#rendererPagePath, { hash })
    void load.catch(() => undefined)
  }

  #listFor(page: WebContents): DropList | null {
    if (this.#closingMain || this.isDestroyed() || page.isDestroyed()) return null
    const host = this.tabs.windowOf(page.id)
    if (!host || host.isDestroyed()) return null
    if (host === this.window) return this.#accounts
    const existing = this.#popupLists.get(host)
    if (existing) return existing
    const list = new DropList(host, this.#preloadPath)
    lockToOwnPage(list.contents)
    this.#screens.add(list.contents)
    list.contents.on('did-finish-load', () => {
      if (!this.#closingMain && !this.isDestroyed() && !list.contents.isDestroyed()) {
        list.contents.send('state', this.getState())
      }
    })
    this.#loadOverlay(list.contents, 'fill')
    this.#popupLists.set(host, list)
    return list
  }

  #scheduleClose(shouldClose: () => boolean): void {
    if (this.isDestroyed() || this.isClosing()) return
    if (this.#closeTimer !== null) clearTimeout(this.#closeTimer)
    this.#closeTimer = setTimeout(() => {
      this.#closeTimer = null
      if (!this.isDestroyed() && !this.isClosing() && shouldClose()) {
        this.window.close()
      }
    }, WINDOW_CLOSE_DEFER_MS)
    this.#closeTimer.unref()
  }

  #dismissSuggestions(): void {
    this.#suggested = null
    this.#suggestions.hide()
  }

  #showSettings(next: SettingsTab | null, { keepDraft = false } = {}): void {
    this.#dismissToolbarPopovers()
    // Dropped by closing Settings or by walking away from it, not by what is done while behind.
    const isLeft = next === null || (!next.active && this.#settingsTab?.active === true)
    if (isLeft && !keepDraft && this.#loginDraft() !== null) {
      this.profile.desk.dropDraft({ windowId: this.id })
    }
    this.#settingsTab = next
    this.tabs.setCovered(next?.active ?? false)
    if (!next && this.tabs.isEmpty) this.tabs.open()
  }

  #openSettings(section: SettingsSection): void {
    const asked = (this.#settingsTab?.asked ?? 0) + 1
    this.#showSettings({ section, active: true, asked })
  }

  #leaveSettings(options?: { keepDraft: boolean }): void {
    this.#showSettings(this.#settingsTab && { ...this.#settingsTab, active: false }, options)
  }

  #detachSiteInfo(): boolean {
    const open = this.#siteInfoOpen
    if (!open) return false
    this.#siteInfoOpen = null
    if (!open.page.isDestroyed()) {
      open.page.off('did-navigate', this.#closeSiteInfo)
      open.page.off('focus', this.#closeSiteInfo)
      open.page.off('before-input-event', this.#onSiteInfoKey)
    }
    this.#securityCard.setAllowed(false)
    return true
  }

  readonly #closeSiteInfo = (): void => {
    if (this.#detachSiteInfo()) this.publish()
  }

  #detachBookmarkFolder(): boolean {
    const open = this.#bookmarkFolderOpen
    if (!open) return false
    this.#bookmarkFolderOpen = null
    if (open.page && !open.page.isDestroyed()) {
      open.page.off('did-navigate', this.#closeBookmarkFolder)
      open.page.off('focus', this.#closeBookmarkFolder)
      open.page.off('before-input-event', this.#onBookmarkFolderKey)
    }
    this.#bookmarksFolderCard.setAllowed(false)
    return true
  }

  readonly #closeBookmarkFolder = (): void => {
    if (this.#detachBookmarkFolder()) this.publish()
  }

  #detachBookmarkEditor(): boolean {
    const open = this.#bookmarkEditorOpen
    if (!open) return false
    this.#bookmarkEditorOpen = null
    this.#bookmarkEditorNeedsFocus = false
    if (open.page && !open.page.isDestroyed()) {
      open.page.off('did-navigate', this.#onBookmarkEditorPageNavigate)
      open.page.off('did-navigate-in-page', this.#onBookmarkEditorInPageNavigate)
      open.page.off('focus', this.#onBookmarkEditorPageFocus)
      open.page.off('before-mouse-event', this.#onBookmarkEditorPageMouse)
      open.page.off('before-input-event', this.#onBookmarkEditorKey)
    }
    this.#bookmarkEditorCard.setAllowed(false)
    return true
  }

  #closeBookmarkEditor(restoreFocus = true): void {
    if (!this.#detachBookmarkEditor()) return
    this.publish()
    if (restoreFocus && !this.window.isDestroyed() && (this.window.isFocused() || HIDDEN)) {
      this.tabs.focusActive()
    }
  }

  #focusBookmarkEditorIfReady(): void {
    if (
      !this.#bookmarkEditorOpen ||
      !this.#bookmarkEditorNeedsFocus ||
      this.#bookmarkEditorCard.visibleHeight <= 0
    ) {
      return
    }
    this.#bookmarkEditorNeedsFocus = false
    if (
      !this.window.isDestroyed() &&
      this.window.isFocused() &&
      !this.#bookmarkEditorCard.contents.isDestroyed()
    ) {
      this.#bookmarkEditorCard.contents.focus()
    }
  }

  #detachDownloadsPopover(): boolean {
    if (!this.#downloadsOpen) return false
    this.#downloadsOpen = false
    this.#downloadsAnchor = null
    this.#downloadsOpenedTabId = null
    this.#downloadsOpenedUrl = null
    this.#downloadsOpenedSettings = false
    this.#downloadsNeedsFocus = false
    const attached = this.#downloadsAttachedPage
    this.#downloadsAttachedPage = null
    if (attached && !attached.isDestroyed()) {
      attached.off('did-navigate', this.#onDownloadsPageNavigate)
      attached.off('did-navigate-in-page', this.#onDownloadsInPageNavigate)
      attached.off('focus', this.#onDownloadsPageFocus)
      attached.off('before-mouse-event', this.#onDownloadsPageMouse)
      attached.off('before-input-event', this.#onDownloadsKey)
    }
    this.#downloadsCard.setAllowed(false)
    return true
  }

  #closeDownloadsPopover(restoreFocus = true): void {
    if (!this.#detachDownloadsPopover()) return
    this.publish()
    if (restoreFocus && !this.window.isDestroyed() && this.window.isFocused()) {
      this.tabs.focusActive()
    }
  }

  #detachMenu(): boolean {
    const open = this.#menuOpen
    if (!open) return false
    this.#menuOpen = null
    this.#menuNeedsFocus = false
    if (open.page && !open.page.isDestroyed()) {
      open.page.off('did-navigate', this.#onMenuPageNavigate)
      open.page.off('did-navigate-in-page', this.#onMenuInPageNavigate)
      open.page.off('focus', this.#onMenuPageFocus)
      open.page.off('before-mouse-event', this.#onMenuPageMouse)
      open.page.off('before-input-event', this.#onMenuKey)
    }
    this.#menuCard.setAllowed(false)
    return true
  }

  #closeMenu(restoreFocus = true): void {
    if (!this.#detachMenu()) return
    this.publish()
    if (restoreFocus && !this.window.isDestroyed() && (this.window.isFocused() || HIDDEN)) {
      this.tabs.focusActive()
    }
  }

  #focusMenuIfReady(): void {
    if (!this.#menuOpen || !this.#menuNeedsFocus || this.#menuCard.visibleHeight <= 0) return
    this.#menuNeedsFocus = false
    if (
      !this.window.isDestroyed() &&
      this.window.isFocused() &&
      !this.#menuCard.contents.isDestroyed()
    ) {
      this.#menuCard.contents.focus()
    }
  }

  #detachPopoversForPage(page: WebContents, tabId: number): void {
    if (
      this.#siteInfoOpen &&
      (this.#siteInfoOpen.tabId === tabId || this.#siteInfoOpen.page === page)
    ) {
      this.#detachSiteInfo()
    }
    if (
      this.#bookmarkFolderOpen &&
      (this.#bookmarkFolderOpen.tabId === tabId || this.#bookmarkFolderOpen.page === page)
    ) {
      this.#detachBookmarkFolder()
    }
    if (
      this.#bookmarkEditorOpen &&
      (this.#bookmarkEditorOpen.tabId === tabId || this.#bookmarkEditorOpen.page === page)
    ) {
      this.#detachBookmarkEditor()
    }
    if (
      this.#downloadsOpen &&
      (this.#downloadsOpenedTabId === tabId || this.#downloadsAttachedPage === page)
    ) {
      this.#detachDownloadsPopover()
    }
    if (this.#menuOpen && (this.#menuOpen.activeTabId === tabId || this.#menuOpen.page === page)) {
      this.#detachMenu()
    }
    if (
      this.#profilesOpen &&
      (this.#profilesOpenedTabId === tabId || this.#profilesAttachedPage === page)
    ) {
      this.#detachProfilesPopover()
    }
    if (this.tabs.activeId === tabId) this.#extensions?.closePopup()
  }

  #detachProfilesPopover(): boolean {
    if (!this.#profilesOpen) return false
    this.#profilesOpen = false
    this.#profilesAnchor = null
    this.#profilesOpenedTabId = null
    this.#profilesOpenedUrl = null
    this.#profilesOpenedSettings = false
    this.#profilesNeedsFocus = false
    const attached = this.#profilesAttachedPage
    this.#profilesAttachedPage = null
    if (attached && !attached.isDestroyed()) {
      attached.off('did-navigate', this.#onProfilesPageNavigate)
      attached.off('did-navigate-in-page', this.#onProfilesInPageNavigate)
      attached.off('focus', this.#onProfilesPageFocus)
      attached.off('before-mouse-event', this.#onProfilesPageMouse)
      attached.off('before-input-event', this.#onProfilesKey)
    }
    this.#profilesCard.setAllowed(false)
    return true
  }

  #closeProfilesPopover(restoreFocus = true): void {
    if (!this.#detachProfilesPopover()) return
    this.publish()
    if (restoreFocus && !this.window.isDestroyed() && (this.window.isFocused() || HIDDEN)) {
      this.tabs.focusActive()
    }
  }

  #focusProfilesIfReady(): void {
    if (!this.#profilesOpen || !this.#profilesNeedsFocus || this.#profilesCard.visibleHeight <= 0) {
      return
    }
    this.#profilesNeedsFocus = false
    if (
      !this.window.isDestroyed() &&
      this.window.isFocused() &&
      !this.#profilesCard.contents.isDestroyed()
    ) {
      this.#profilesCard.contents.focus()
    }
  }

  #dismissToolbarPopovers(
    except?:
      | 'security'
      | 'bookmarks-folder'
      | 'bookmark-editor'
      | 'downloads'
      | 'menu'
      | 'profiles'
      | 'extensions',
  ): boolean {
    let closed = false
    if (except !== 'security') closed = this.#detachSiteInfo() || closed
    if (except !== 'bookmarks-folder') closed = this.#detachBookmarkFolder() || closed
    if (except !== 'bookmark-editor') closed = this.#detachBookmarkEditor() || closed
    if (except !== 'downloads') closed = this.#detachDownloadsPopover() || closed
    if (except !== 'menu') closed = this.#detachMenu() || closed
    if (except !== 'profiles') closed = this.#detachProfilesPopover() || closed
    if (except !== 'extensions') this.#extensions?.closePopup()
    return closed
  }

  #openSiteInfo(tabId: number, page: WebContents, anchor: Rectangle): void {
    if (this.window.isDestroyed()) return
    this.#dismissToolbarPopovers()
    this.#dismissSuggestions()
    this.#closeMainFiller()
    this.#siteInfoOpen = { tabId, page, anchor }
    page.on('did-navigate', this.#closeSiteInfo)
    page.on('focus', this.#closeSiteInfo)
    page.on('before-input-event', this.#onSiteInfoKey)
    this.window.contentView.addChildView(this.#securityCard.view)
    this.#securityCard.setAllowed(true)
    this.publish()
  }

  #openBookmarkFolder(id: string, anchor: { x: number; width: number }): void {
    if (this.window.isDestroyed() || !this.profile.settings.showBookmarksBar) return
    if (!this.profile.bookmarks.findFolder(id)) {
      this.#closeBookmarkFolder()
      return
    }
    this.#dismissToolbarPopovers()
    this.#dismissSuggestions()
    this.#closeMainFiller()
    const activeId = this.tabs.activeId
    const page =
      this.tabs.onScreen ?? (activeId !== null ? (this.tabs.contentsOf(activeId) ?? null) : null)
    this.#bookmarkFolderOpen = {
      id,
      anchor,
      tabId: activeId,
      tabUrl: activeId !== null ? (this.tabs.stateOf(activeId)?.url ?? '') : '',
      inSettings: this.#settingsTab?.active === true,
      page,
    }
    if (page && !page.isDestroyed()) {
      page.on('did-navigate', this.#closeBookmarkFolder)
      page.on('focus', this.#closeBookmarkFolder)
      page.on('before-input-event', this.#onBookmarkFolderKey)
    }
    this.window.contentView.addChildView(this.#bookmarksFolderCard.view)
    this.#bookmarksFolderCard.setAllowed(true)
    this.#bookmarksFolderCard.layout()
    this.publish()
  }

  #openBookmarkEditor(
    mode: 'added' | 'edit',
    id: string,
    tabId: number,
    tabUrl: string,
    page: WebContents | null,
    anchor: BookmarkEditorAnchor | null,
  ): void {
    if (this.window.isDestroyed()) return
    this.#dismissToolbarPopovers()
    this.#dismissSuggestions()
    this.#closeMainFiller()
    this.#bookmarkEditorOpen = { mode, id, tabId, tabUrl, page, anchor }
    this.#bookmarkEditorNeedsFocus = true
    if (page && !page.isDestroyed()) {
      page.on('did-navigate', this.#onBookmarkEditorPageNavigate)
      page.on('did-navigate-in-page', this.#onBookmarkEditorInPageNavigate)
      page.on('focus', this.#onBookmarkEditorPageFocus)
      page.on('before-mouse-event', this.#onBookmarkEditorPageMouse)
      page.on('before-input-event', this.#onBookmarkEditorKey)
    }
    this.window.contentView.addChildView(this.#bookmarkEditorCard.view)
    this.#bookmarkEditorCard.setAllowed(true)
    this.#bookmarkEditorCard.layout()
    this.publish()
    this.#focusBookmarkEditorIfReady()
  }

  #openDownloadsPopover(anchor: PopoverAnchor | null): void {
    if (this.window.isDestroyed()) return
    this.#dismissToolbarPopovers()
    this.#dismissSuggestions()
    this.#closeMainFiller()
    this.#downloadsOpen = true
    this.#downloadsAnchor = anchor
    const activeId = this.tabs.activeId
    this.#downloadsOpenedTabId = activeId
    this.#downloadsOpenedSettings = this.#settingsTab?.active === true
    this.#downloadsOpenedUrl =
      !this.#downloadsOpenedSettings && activeId !== null
        ? (this.tabs.stateOf(activeId)?.url ?? null)
        : null
    this.#downloadsNeedsFocus = true
    const page = !this.#downloadsOpenedSettings
      ? (this.tabs.onScreen ?? (activeId !== null ? this.tabs.contentsOf(activeId) : undefined))
      : undefined
    if (page && !page.isDestroyed()) {
      this.#downloadsAttachedPage = page
      page.on('did-navigate', this.#onDownloadsPageNavigate)
      page.on('did-navigate-in-page', this.#onDownloadsInPageNavigate)
      page.on('focus', this.#onDownloadsPageFocus)
      page.on('before-mouse-event', this.#onDownloadsPageMouse)
      page.on('before-input-event', this.#onDownloadsKey)
    }
    this.window.contentView.addChildView(this.#downloadsCard.view)
    this.#downloadsCard.setAllowed(true)
    this.publish()
    if (this.#downloadsCard.visibleHeight > 0 && this.window.isFocused()) {
      this.#downloadsNeedsFocus = false
      this.#downloadsCard.contents.focus()
    }
  }

  #openMenuOverlay(anchorRight: number | null, anchorBottom: number | null): void {
    if (this.window.isDestroyed()) return
    this.#dismissToolbarPopovers()
    this.#dismissSuggestions()
    this.#closeMainFiller()
    const settingsActive = this.#settingsTab?.active === true
    const activeTabId = this.tabs.activeId
    const page =
      !settingsActive && activeTabId !== null ? (this.tabs.contentsOf(activeTabId) ?? null) : null
    this.#menuOpen = { anchorRight, anchorBottom, page, activeTabId, settingsActive }
    this.#menuNeedsFocus = true
    if (page && !page.isDestroyed()) {
      page.on('did-navigate', this.#onMenuPageNavigate)
      page.on('did-navigate-in-page', this.#onMenuInPageNavigate)
      page.on('focus', this.#onMenuPageFocus)
      page.on('before-mouse-event', this.#onMenuPageMouse)
      page.on('before-input-event', this.#onMenuKey)
    }
    this.window.contentView.addChildView(this.#menuCard.view)
    this.#menuCard.setAllowed(true)
    this.publish()
    this.#focusMenuIfReady()
  }

  #openProfilesPopover(anchor: ProfilesPopoverAnchor | null): void {
    if (this.window.isDestroyed()) return
    this.#dismissToolbarPopovers()
    this.#dismissSuggestions()
    this.#closeMainFiller()
    this.#profilesOpen = true
    this.#profilesAnchor = anchor
    const activeId = this.tabs.activeId
    this.#profilesOpenedTabId = activeId
    this.#profilesOpenedSettings = this.#settingsTab?.active === true
    this.#profilesOpenedUrl =
      !this.#profilesOpenedSettings && activeId !== null
        ? (this.tabs.stateOf(activeId)?.url ?? null)
        : null
    this.#profilesNeedsFocus = true
    const page = !this.#profilesOpenedSettings
      ? (this.tabs.onScreen ?? (activeId !== null ? this.tabs.contentsOf(activeId) : undefined))
      : undefined
    if (page && !page.isDestroyed()) {
      this.#profilesAttachedPage = page
      page.on('did-navigate', this.#onProfilesPageNavigate)
      page.on('did-navigate-in-page', this.#onProfilesInPageNavigate)
      page.on('focus', this.#onProfilesPageFocus)
      page.on('before-mouse-event', this.#onProfilesPageMouse)
      page.on('before-input-event', this.#onProfilesKey)
    }
    this.window.contentView.addChildView(this.#profilesCard.view)
    this.#profilesCard.setAllowed(true)
    this.#profilesCard.layout()
    this.publish()
    this.#focusProfilesIfReady()
  }

  #closePopovers(restoreFocus = false): void {
    this.#closeMainFiller()
    const closedSiteInfo = this.#detachSiteInfo()
    const closedBookmarkFolder = this.#detachBookmarkFolder()
    const closedBookmarkEditor = this.#detachBookmarkEditor()
    const closedDownloads = this.#detachDownloadsPopover()
    const closedMenu = this.#detachMenu()
    const closedProfiles = this.#detachProfilesPopover()
    if (
      closedSiteInfo ||
      closedBookmarkFolder ||
      closedBookmarkEditor ||
      closedDownloads ||
      closedMenu ||
      closedProfiles
    ) {
      this.publish()
      if (
        restoreFocus &&
        (closedMenu || closedDownloads || closedBookmarkEditor || closedProfiles) &&
        !this.window.isDestroyed() &&
        (this.window.isFocused() || HIDDEN)
      ) {
        this.tabs.focusActive()
      }
    }
  }

  readonly #closeMainFiller = (): void => {
    this.filler.closeWhere(
      (page) => page.isDestroyed() || this.tabs.windowOf(page.id) === this.window,
    )
  }

  readonly #onReadyToShow = (): void => {
    if (!this.#disposed && !this.window.isDestroyed()) this.window.showInactive()
  }

  readonly #onFocus = (): void => {
    if (this.#disposed) return
    if (process.platform !== 'darwin' && !HIDDEN && !QUIET && !this.window.isDestroyed()) {
      this.window.flashFrame(false)
    }
    this.#host.onFocus(this)
    if (this.isViewingDownloads()) this.profile.downloads.markAllSeen()
  }

  readonly #onFullScreenChange = (): void => {
    const wasMenuOpen = this.#menuOpen !== null
    this.#closeMenu()
    if (!wasMenuOpen) this.publish()
  }

  readonly #onBlur = (): void => {
    this.#host.cancelTabDrag(this.id)
    this.#closePopovers(false)
    this.#extensions?.scheduleBlurClose()
  }

  readonly #onMove = (): void => {
    this.#closePopovers(false)
    this.#extensions?.closePopup()
    if (!this.#closingMain && !this.#disposed) this.profile.savedTabs.touch()
  }

  readonly #onResize = (): void => {
    this.#closePopovers(true)
    this.#extensions?.closePopup()
    if (!this.#closingMain && !this.#disposed) this.profile.savedTabs.touch()
  }

  readonly #onClose = (): void => {
    this.#closingMain = true
    this.#host.cancelTabDrag(this.id)
    this.filler.close()
    this.profile.permissions.dropFor((page) => this.tabs.ownsPage(page))
    this.profile.desk.dropForWindow(this.id, (tabId) => this.tabs.hasPage(tabId))
    this.tabs.closePopups()
    for (const [popup, list] of [...this.#popupLists]) {
      this.#popupLists.delete(popup)
      this.#screens.delete(list.contents)
      list.dispose()
    }
    this.#host.onWillClose(this)
  }

  readonly #onClosed = (): void => {
    this.dispose()
    this.#host.onClosed(this)
  }

  readonly #onUiExtensionBeforeInput = (event: ElectronEvent, input: Input): void => {
    if (this.#extensions && isEscapeInputEvent(input) && this.#extensions.hasOpenPopup()) {
      event.preventDefault()
      this.#extensions.closePopup()
    }
  }

  readonly #onUiExtensionInput = (_event: ElectronEvent, inputEvent: InputEvent): void => {
    if (this.#extensions && isEscapeInputEvent(inputEvent) && this.#extensions.hasOpenPopup()) {
      this.#extensions.closePopup()
    }
  }

  readonly #onSiteInfoKey = (event: { preventDefault: () => void }, input: Input): void => {
    if (!this.#siteInfoOpen || !isPlainEscape(input)) return
    event.preventDefault()
    this.#closeSiteInfo()
  }

  readonly #onBookmarkFolderKey = (event: { preventDefault: () => void }, input: Input): void => {
    if (!this.#bookmarkFolderOpen || !isPlainEscape(input)) return
    event.preventDefault()
    this.#closeBookmarkFolder()
  }

  readonly #onBookmarkEditorKey = (event: { preventDefault: () => void }, input: Input): void => {
    if (!this.#bookmarkEditorOpen || !isPlainEscape(input)) return
    event.preventDefault()
    this.#closeBookmarkEditor()
  }

  readonly #onBookmarkEditorPageMouse = (
    _event: ElectronEvent,
    { type }: MouseInputEvent,
  ): void => {
    if (this.#bookmarkEditorOpen && type === 'mouseDown') this.#closeBookmarkEditor(false)
  }

  readonly #onBookmarkEditorPageFocus = (): void => {
    this.#closeBookmarkEditor(false)
  }

  readonly #onBookmarkEditorPageNavigate = (): void => {
    this.#closeBookmarkEditor()
  }

  readonly #onBookmarkEditorInPageNavigate = (
    _event: ElectronEvent,
    _url: string,
    isMainFrame: boolean,
  ): void => {
    if (isMainFrame) this.#closeBookmarkEditor()
  }

  readonly #onDownloadsKey = (event: { preventDefault: () => void }, input: Input): void => {
    if (!this.#downloadsOpen || !isPlainEscape(input)) return
    event.preventDefault()
    this.#closeDownloadsPopover()
  }

  readonly #onDownloadsPageMouse = (_event: ElectronEvent, { type }: MouseInputEvent): void => {
    if (this.#downloadsOpen && type === 'mouseDown') this.#closeDownloadsPopover(false)
  }

  readonly #onDownloadsPageFocus = (): void => {
    this.#closeDownloadsPopover(false)
  }

  readonly #onDownloadsPageNavigate = (): void => {
    this.#closeDownloadsPopover()
  }

  readonly #onDownloadsInPageNavigate = (
    _event: ElectronEvent,
    _url: string,
    isMainFrame: boolean,
  ): void => {
    if (isMainFrame) this.#closeDownloadsPopover()
  }

  readonly #onMenuKey = (event: { preventDefault: () => void }, input: Input): void => {
    if (!this.#menuOpen || !isPlainEscape(input)) return
    event.preventDefault()
    this.#closeMenu()
  }

  readonly #onMenuOverlayKey = (event: { preventDefault: () => void }, input: Input): void => {
    if (!this.#menuOpen || !isPlainEscape(input)) return
    event.preventDefault()
    this.#closeMenu(false)
  }

  readonly #onMenuPageMouse = (_event: ElectronEvent, { type }: MouseInputEvent): void => {
    if (type === 'mouseDown') this.#closeMenu(false)
  }

  readonly #onMenuOverlayMouse = (_event: ElectronEvent, { type }: MouseInputEvent): void => {
    if (this.#menuOpen && type === 'mouseDown') this.#closeMenu(false)
  }

  readonly #onMenuPageFocus = (): void => {
    this.#closeMenu(false)
  }

  readonly #onMenuPageNavigate = (): void => {
    this.#closeMenu()
  }

  readonly #onMenuInPageNavigate = (
    _event: ElectronEvent,
    _url: string,
    isMainFrame: boolean,
  ): void => {
    if (isMainFrame) this.#closeMenu()
  }

  readonly #onProfilesKey = (event: { preventDefault: () => void }, input: Input): void => {
    if (!this.#profilesOpen || !isPlainEscape(input)) return
    event.preventDefault()
    this.#closeProfilesPopover()
  }

  readonly #onProfilesOverlayKey = (event: { preventDefault: () => void }, input: Input): void => {
    if (!this.#profilesOpen || !isPlainEscape(input)) return
    event.preventDefault()
    this.#closeProfilesPopover(false)
  }

  readonly #onProfilesOverlayMouse = (_event: ElectronEvent, { type }: MouseInputEvent): void => {
    if (this.#profilesOpen && type === 'mouseDown') this.#closeProfilesPopover(false)
  }

  readonly #onProfilesPageMouse = (_event: ElectronEvent, { type }: MouseInputEvent): void => {
    if (this.#profilesOpen && type === 'mouseDown') this.#closeProfilesPopover(false)
  }

  readonly #onProfilesPageFocus = (): void => {
    this.#closeProfilesPopover(false)
  }

  readonly #onProfilesPageNavigate = (): void => {
    this.#closeProfilesPopover()
  }

  readonly #onProfilesInPageNavigate = (
    _event: ElectronEvent,
    _url: string,
    isMainFrame: boolean,
  ): void => {
    if (isMainFrame) this.#closeProfilesPopover()
  }
}
