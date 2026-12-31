import { constants, open, readdir, type FileHandle } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import SKILL from '../../skills/fresta/SKILL.md?raw'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Notification,
  session,
  shell,
  type BrowserWindowConstructorOptions,
  type Certificate,
  type Event as ElectronEvent,
  type Input,
  type IpcMainInvokeEvent,
  type MouseInputEvent,
  type Rectangle,
  type WebContents,
} from 'electron'
import { keptAddress, type BookmarkEditorAnchor } from '../shared/bookmarks.ts'
import type { PopoverAnchor } from '../shared/downloads.ts'
import { isLocalHost, resolveAddress } from '../shared/address.ts'
import {
  CHROME_WEB_STORE_URL,
  EXTENSIONS_DISABLED_ERROR,
  EXTENSIONS_ENABLED,
} from '../shared/extensions.ts'
import { languageFrom, type Language } from '../shared/i18n/languages.ts'
import { isAgentPrompt } from '../shared/logins.ts'
import {
  activeSettingsSection,
  normalizeAdBlockHost,
  parseAdBlockAllow,
  parseSettings,
  SEARCH_ENGINES,
  settingsSectionOf,
  siteHostOf,
  type Settings,
} from '../shared/settings.ts'
import {
  PANEL_WIDTH,
  TAB_ROW_HEIGHT,
  toolbarHeightOf,
  type BrowserCommand,
  type BrowserState,
  type ClockWarning,
  type ImportPasswordsResult,
  type InstallExtensionResult,
  type SettingsTab,
} from '../shared/types.ts'
import type { SuggestionList, VisitedBy } from '../shared/visits.ts'
import { decideBeforeRequest } from './ad-block.ts'
import { Agents, type Agent } from './agents/agents.ts'
import { AgentApps } from './agents/apps.ts'
import { ToolRunner } from './agents/run-tool.ts'
import { socketPathFor } from './agents/address.ts'
import { listenForAgents } from './agents/server.ts'
import { Bookmarks } from './bookmarks.ts'
import { toSiteCertificate } from './certificates.ts'
import { Downloads, isViewingDownloads as checkViewingDownloads } from './downloads.ts'
import { ExtensionManager, isEscapeInputEvent } from './extensions.ts'
import { History } from './history.ts'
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
  securityPlace,
  updatePlace,
} from './cards.ts'
import { DropList, heightOf } from './drop-list.ts'
import { Finder } from './finder.ts'
import { language, setLanguage, texts } from './language.ts'
import { installMenu, openBookmarkContextMenu, openTabContextMenu, openTabMenu } from './menu.ts'
import { refusePasskeys } from './passkeys.ts'
import { Permissions } from './permissions.ts'
import { give, listSources, streamsOf } from './screen-share.ts'
import { SavedTabs, type PastPage } from './saved-tabs.ts'
import { readSettings, writeSettings } from './settings-file.ts'
import { watchForErrors, writeToSupport } from './support.ts'
import { partitionOf, PROFILE, Tabs } from './tabs.ts'
import { Updates } from './updates.ts'
import { MAX_CSV_BYTES, parsePasswordCsv } from './vault/csv.ts'
import { LoginDesk } from './vault/login-desk.ts'
import { LoginFiller } from './vault/login-filler.ts'
import { PasswordViewer } from './vault/password-viewer.ts'
import { isOwner } from './vault/person-check.ts'
import { systemCipher } from './vault/system-cipher.ts'
import { hearTypedLogins } from './vault/typed-logins.ts'
import { Vault } from './vault/vault.ts'
import { HIDDEN, QUIET, STARTED_BY_AGENT } from './hidden.ts'

/** The browser's own screens never go anywhere else. */
function lockToOwnPage(contents: WebContents): void {
  contents.on('will-navigate', (event) => {
    event.preventDefault()
  })
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
}

const CSV_READ_CHUNK_BYTES = 64 * 1024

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

/** Also those of accounts, even while the accounts themselves cannot be read. */
async function savedPartitions(): Promise<string[]> {
  const folder = join(app.getPath('userData'), 'Partitions')
  const names = await readdir(folder).catch(() => [])
  return [...new Set([PROFILE, ...names.map((name) => `persist:${name}`)])]
}

/** `getLocale` is the language of the system, or the one of `--lang`, as in any Chromium. */
const languageOf = ({ language: chosen }: Settings): Language =>
  chosen === 'system' ? languageFrom(app.getLocale()) : chosen

const LEAVE_SETTINGS: readonly BrowserCommand['type'][] = [
  'new-tab',
  'reopen-tab',
  'select-tab',
  'select-place',
  'step-tab',
  'navigate',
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

function createWindow(): void {
  const preload = join(__dirname, '../preload/index.js')
  const window = new BrowserWindow({
    show: !HIDDEN && !STARTED_BY_AGENT,
    width: 1360,
    height: 880,
    minWidth: 640,
    minHeight: 480,
    backgroundColor: BACKGROUND,
    ...FRAME,
    webPreferences: {
      preload,
      sandbox: true,
      contextIsolation: true,
      // The toolbar follows the agents also while another window covers this one.
      backgroundThrottling: false,
    },
  })
  // Fixed per-window overlays (Cards, DropLists, Tabs, popover dismiss, extensions) listen on window events.
  window.setMaxListeners(28)
  if (STARTED_BY_AGENT && !HIDDEN) {
    window.once('ready-to-show', () => {
      window.showInactive()
    })
  }
  const ui = window.webContents
  const settingsPath = join(app.getPath('userData'), 'settings.json')
  let settings = readSettings(settingsPath)
  let adBlockAllowSet = new Set(settings.adBlockAllow)
  setLanguage(languageOf(settings))
  let panelOpen = false
  const panelWidth = (): number => (panelOpen ? PANEL_WIDTH : 0)
  const topHeight = (): number => toolbarHeightOf(settings.showBookmarksBar)
  let hudCard: Cards | null = null
  let findCard: Cards | null = null
  const news = new Cards(
    window,
    preload,
    updatePlace((size) => hudCard?.dockedBounds(size) ?? null, topHeight),
  )
  const hud = new Cards(
    window,
    preload,
    hudPlace(
      () => settings.hudCorner,
      panelWidth,
      () => findCard?.visibleHeight ?? 0,
      topHeight,
    ),
    hudArea(panelWidth, topHeight),
  )
  hudCard = hud
  /** The card on screen only offers to save an account. */
  let isOffering = false
  const ask = new Cards(
    window,
    preload,
    askPlace(() => isOffering, panelWidth, topHeight),
  )
  const find = new Cards(window, preload, findPlace(panelWidth, topHeight))
  findCard = find
  find.onLayout = () => {
    hud.layout()
  }
  hud.onLayout = () => {
    news.layout()
  }
  let siteInfoOpen: OpenSiteInfo | null = null
  const securityCard = new Cards(
    window,
    preload,
    securityPlace(() => siteInfoOpen?.anchor ?? null),
  )
  securityCard.setAllowed(false)
  let bookmarkFolderOpen: OpenBookmarkFolder | null = null
  const bookmarksFolderCard = new Cards(
    window,
    preload,
    bookmarksFolderPlace(() => bookmarkFolderOpen?.anchor ?? null, topHeight),
  )
  bookmarksFolderCard.setAllowed(false)
  let bookmarkEditorOpen: OpenBookmarkEditor | null = null
  let bookmarkEditorNeedsFocus = false
  const bookmarkEditorCard = new Cards(
    window,
    preload,
    bookmarkEditorPlace(() => bookmarkEditorOpen?.anchor ?? null),
  )
  bookmarkEditorCard.setAllowed(false)
  let downloadsOpen = false
  let downloadsAnchor: PopoverAnchor | null = null
  let downloadsOpenedTabId: number | null = null
  let downloadsOpenedUrl: string | null = null
  let downloadsOpenedSettings = false
  let downloadsAttachedPage: WebContents | null = null
  let downloadsNeedsFocus = false
  const downloadsCard = new Cards(
    window,
    preload,
    downloadsPlace(() => downloadsAnchor),
  )
  downloadsCard.setAllowed(false)
  let menuOpen: OpenMenu | null = null
  let menuNeedsFocus = false
  const menuCard = new Cards(
    window,
    preload,
    menuPlace(
      () => menuOpen?.anchorRight ?? null,
      () => menuOpen?.anchorBottom ?? null,
    ),
  )
  menuCard.setAllowed(false)
  const suggestions = new DropList(window, preload)
  const accounts = new DropList(window, preload)
  /** Drawn over the page, each by the part of the interface with that name. */
  const overPage = {
    hud: hud.contents,
    update: news.contents,
    ask: ask.contents,
    find: find.contents,
    security: securityCard.contents,
    'bookmarks-folder': bookmarksFolderCard.contents,
    'bookmark-editor': bookmarkEditorCard.contents,
    downloads: downloadsCard.contents,
    menu: menuCard.contents,
    suggestions: suggestions.contents,
    fill: accounts.contents,
  }
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  const rendererPage = join(__dirname, '../renderer/index.html')
  const loadOverlay = (contents: WebContents, hash: string): void => {
    const load = devUrl
      ? contents.loadURL(`${devUrl}#${hash}`)
      : contents.loadFile(rendererPage, { hash })
    void load.catch(() => undefined)
  }
  const screens = new Set<WebContents>([ui, ...Object.values(overPage)])
  screens.forEach(lockToOwnPage)
  const popupLists = new Map<Electron.BrowserWindow, DropList>()
  let closingMain = false

  let settingsTab: SettingsTab | null = null
  /** What to go back to once the form an agent asked for is dealt with. */
  let beforeDraft: SettingsTab | null = null
  let suggested: SuggestionList | null = null
  let clockWarning: ClockWarning | null = null

  const resolve = (input: string): string =>
    resolveAddress(input, SEARCH_ENGINES[settings.searchEngine].url)
  const state = (): BrowserState => ({
    ...tabs.state,
    settings,
    language: language(),
    settingsTab,
    prompt: permissions.prompt,
    siteRules: permissions.rules,
    logins: vault.list(),
    sites: vault.sites(),
    accountsOpen: vault.isOpen,
    loginPrompt: desk.prompt,
    loginDraft: desk.draft,
    agents: agents.state.map((agent) =>
      desk.askedBy === agent.id ? { ...agent, doing: texts().status.waitingForOk } : agent,
    ),
    suggestions: suggested,
    fill: filler.offer,
    find: finder.state,
    siteInfo: siteInfoOpen ? tabs.siteInfoFor(siteInfoOpen.tabId) : null,
    menuOpen: menuOpen !== null,
    historyVersion: history.version,
    bookmarksVersion: bookmarks.version,
    bookmarkItems: [...bookmarks.items],
    openBookmarkFolder: bookmarkFolderOpen ? bookmarks.findFolder(bookmarkFolderOpen.id) : null,
    bookmarkEditor: (() => {
      if (!bookmarkEditorOpen) return null
      const loc = bookmarks.findLocation(bookmarkEditorOpen.id)
      if (!loc) return null
      return {
        mode: bookmarkEditorOpen.mode,
        id: loc.link.id,
        url: loc.link.url,
        title: loc.link.title,
        ...(loc.link.icon !== undefined ? { icon: loc.link.icon } : {}),
        folderId: loc.folderId,
        tabId: bookmarkEditorOpen.tabId,
      }
    })(),
    downloadsVersion: downloads.version,
    downloadsSummary: downloads.summary(),
    downloadsOpen,
    extensionsVersion: extensions?.version ?? 0,
    extensionActions: extensions
      ? extensions.actionsFor(
          tabs.activeId === null ? undefined : tabs.contentsOf(tabs.activeId),
          settingsTab?.active === true,
        )
      : [],
    panelOpen,
    isFullScreen: window.isFullScreen(),
    update: updates.state,
    clockWarning,
    hudBounds: hud.visibleBounds,
  })
  const publish = (): void => {
    // Closing takes the pages away one by one, and each may still have something to tell.
    if (window.isDestroyed()) return
    const { prompt } = desk
    isOffering = prompt !== null && !isAgentPrompt(prompt) && permissions.prompt === null
    agents.prune((id) => tabs.ownedBy(id).length > 0)
    app.dock?.setBadge(desk.askedBy === null ? '' : '1')
    filler.check()
    finder.check(tabs.onScreen)
    if (
      siteInfoOpen &&
      (settingsTab?.active ||
        tabs.activeId !== siteInfoOpen.tabId ||
        siteInfoOpen.page.isDestroyed() ||
        (tabs.onScreen !== undefined && tabs.onScreen !== siteInfoOpen.page) ||
        tabs.siteInfoFor(siteInfoOpen.tabId) === null)
    ) {
      detachSiteInfo()
    }
    if (
      bookmarkFolderOpen &&
      (!settings.showBookmarksBar ||
        bookmarks.findFolder(bookmarkFolderOpen.id) === null ||
        bookmarkFolderOpen.tabId !== tabs.activeId ||
        bookmarkFolderOpen.tabUrl !==
          (tabs.activeId !== null ? (tabs.stateOf(tabs.activeId)?.url ?? '') : '') ||
        bookmarkFolderOpen.inSettings !== (settingsTab?.active === true) ||
        (bookmarkFolderOpen.page !== null &&
          (bookmarkFolderOpen.page.isDestroyed() ||
            (tabs.onScreen !== undefined && tabs.onScreen !== bookmarkFolderOpen.page))))
    ) {
      detachBookmarkFolder()
    }
    if (
      bookmarkEditorOpen &&
      (settingsTab?.active ||
        tabs.activeId !== bookmarkEditorOpen.tabId ||
        (tabs.stateOf(bookmarkEditorOpen.tabId)?.url ?? '') !== bookmarkEditorOpen.tabUrl ||
        bookmarks.findLocation(bookmarkEditorOpen.id) === null ||
        (bookmarkEditorOpen.page !== null &&
          (bookmarkEditorOpen.page.isDestroyed() ||
            (tabs.onScreen !== undefined && tabs.onScreen !== bookmarkEditorOpen.page))))
    ) {
      detachBookmarkEditor()
    }
    if (downloadsOpen) {
      const currentSettings = settingsTab?.active === true
      const activeId = tabs.activeId
      const activePage = activeId !== null ? tabs.contentsOf(activeId) : undefined
      const activeUrl = activeId !== null ? (tabs.stateOf(activeId)?.url ?? null) : null
      if (
        currentSettings !== downloadsOpenedSettings ||
        (!downloadsOpenedSettings &&
          (activeId !== downloadsOpenedTabId ||
            activeUrl !== downloadsOpenedUrl ||
            (downloadsAttachedPage !== null &&
              (downloadsAttachedPage.isDestroyed() ||
                activePage !== downloadsAttachedPage ||
                (tabs.onScreen !== undefined && tabs.onScreen !== downloadsAttachedPage)))))
      ) {
        detachDownloadsPopover()
      }
    }
    if (
      menuOpen &&
      ((settingsTab?.active === true) !== menuOpen.settingsActive ||
        tabs.activeId !== menuOpen.activeTabId ||
        (menuOpen.page !== null && menuOpen.page.isDestroyed()))
    ) {
      detachMenu()
    }
    savedTabs.touch()
    for (const screen of screens) {
      if (!screen.isDestroyed()) screen.send('state', state())
    }
  }
  hud.onSettle = () => {
    publish()
  }
  const setClockWarning = (warning: ClockWarning | null): void => {
    if (clockWarning?.offsetMs === warning?.offsetMs && clockWarning?.host === warning?.host) {
      return
    }
    clockWarning = warning
    publish()
  }
  const agents = new Agents(publish)
  const updates = new Updates(publish)
  // A test or an agent's own browser never changes what is installed by itself.
  if (!HIDDEN && !QUIET) updates.watch(() => settings.updates === 'auto')
  const tabs = new Tabs(window, resolve, publish)
  const syncChromeHeight = (): void => {
    tabs.setTopHeight(topHeight())
    hud.layout()
    find.layout()
    ask.layout()
    securityCard.layout()
    news.layout()
    bookmarksFolderCard.layout()
    bookmarkEditorCard.layout()
    downloadsCard.layout()
    menuCard.layout()
  }
  syncChromeHeight()
  tabs.isAdBlockAllowlisted = (host) => adBlockAllowSet.has(host)
  const onCertificateError = (
    event: ElectronEvent,
    webContents: WebContents,
    url: string,
    error: string,
    certificate: Certificate,
    callback: (isTrusted: boolean) => void,
    isMainFrame: boolean,
  ): void => {
    event.preventDefault()
    let allowed = false
    try {
      allowed = tabs.handleCertificateError(webContents, url, error, certificate, isMainFrame)
    } finally {
      callback(allowed)
    }
  }
  app.on('certificate-error', onCertificateError)
  window.on('closed', () => {
    hud.dispose()
    bookmarksFolderCard.dispose()
    bookmarkEditorCard.dispose()
    downloadsCard.dispose()
    menuCard.dispose()
    dismissToolbarPopovers()
    extensions?.dispose()
    tabs.adBlock.dispose()
    app.off('certificate-error', onCertificateError)
  })
  const savedTabs = new SavedTabs(join(app.getPath('userData'), 'tabs.json'), () => {
    const { tabs: open, active } = tabs.session
    const holdsGiven = ({ url, title }: PastPage): boolean => tools.holdsGiven(`${url} ${title}`)
    // Turned off, nothing is kept. Some sites repeat the password in the address.
    const kept = open.filter((tab) => settings.startWith === 'tabs' && !holdsGiven(tab))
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
    }
  })
  tabs.overlays = [
    news.view,
    hud.view,
    find.view,
    ask.view,
    securityCard.view,
    bookmarksFolderCard.view,
    bookmarkEditorCard.view,
    downloadsCard.view,
    menuCard.view,
  ]
  const permissions = new Permissions(
    join(app.getPath('userData'), 'permissions.json'),
    (page) => tabs.contentsOf(page.id) !== undefined && !tabs.isOnScreen(page.id),
    publish,
  )
  const vault = new Vault(join(app.getPath('userData'), 'accounts'), systemCipher)
  const listFor = (page: WebContents): DropList | null => {
    if (closingMain || window.isDestroyed() || page.isDestroyed()) return null
    const host = tabs.windowOf(page.id)
    if (!host || host.isDestroyed()) return null
    if (host === window) return accounts
    const existing = popupLists.get(host)
    if (existing) return existing
    const list = new DropList(host, preload)
    lockToOwnPage(list.contents)
    screens.add(list.contents)
    list.contents.on('did-finish-load', () => {
      if (!closingMain && !window.isDestroyed() && !list.contents.isDestroyed()) {
        list.contents.send('state', state())
      }
    })
    loadOverlay(list.contents, 'fill')
    popupLists.set(host, list)
    return list
  }
  const filler = new LoginFiller(
    vault,
    listFor,
    (page) => {
      // Agents sign in on their own tabs with `login`, which asks the person first.
      const isPersonal = tabs.ownerOf(page.id) === undefined
      const host = tabs.windowOf(page.id)
      const isHere = HIDDEN || host?.isFocused() === true
      return isPersonal && isHere && vault.isOpen ? tabs.placeOf(page.id) : null
    },
    publish,
    setClockWarning,
  )
  const finder = new Finder(window, find, publish)
  const isPlainEscape = (input: Input): boolean =>
    (input.type === 'keyDown' || input.type === 'rawKeyDown') &&
    input.key === 'Escape' &&
    !input.alt &&
    !input.control &&
    !input.meta
  const dismissSuggestions = (): void => {
    suggested = null
    suggestions.hide()
  }
  const onSiteInfoKey = (event: { preventDefault: () => void }, input: Input): void => {
    if (!siteInfoOpen || !isPlainEscape(input)) return
    event.preventDefault()
    closeSiteInfo()
  }
  const detachSiteInfo = (): boolean => {
    const open = siteInfoOpen
    if (!open) return false
    siteInfoOpen = null
    if (!open.page.isDestroyed()) {
      open.page.off('did-navigate', closeSiteInfo)
      open.page.off('focus', closeSiteInfo)
      open.page.off('before-input-event', onSiteInfoKey)
    }
    securityCard.setAllowed(false)
    return true
  }
  const closeSiteInfo = (): void => {
    if (detachSiteInfo()) publish()
  }
  const onBookmarkFolderKey = (event: { preventDefault: () => void }, input: Input): void => {
    if (!bookmarkFolderOpen || !isPlainEscape(input)) return
    event.preventDefault()
    closeBookmarkFolder()
  }
  const detachBookmarkFolder = (): boolean => {
    const open = bookmarkFolderOpen
    if (!open) return false
    bookmarkFolderOpen = null
    if (open.page && !open.page.isDestroyed()) {
      open.page.off('did-navigate', closeBookmarkFolder)
      open.page.off('focus', closeBookmarkFolder)
      open.page.off('before-input-event', onBookmarkFolderKey)
    }
    bookmarksFolderCard.setAllowed(false)
    return true
  }
  const closeBookmarkFolder = (): void => {
    if (detachBookmarkFolder()) publish()
  }
  const onBookmarkEditorKey = (event: { preventDefault: () => void }, input: Input): void => {
    if (!bookmarkEditorOpen || !isPlainEscape(input)) return
    event.preventDefault()
    closeBookmarkEditor()
  }
  const onBookmarkEditorPageMouse = (_event: ElectronEvent, { type }: MouseInputEvent): void => {
    if (bookmarkEditorOpen && type === 'mouseDown') closeBookmarkEditor(false)
  }
  const onBookmarkEditorPageFocus = (): void => {
    closeBookmarkEditor(false)
  }
  const onBookmarkEditorPageNavigate = (): void => {
    closeBookmarkEditor()
  }
  const onBookmarkEditorInPageNavigate = (
    _event: ElectronEvent,
    _url: string,
    isMainFrame: boolean,
  ): void => {
    if (isMainFrame) closeBookmarkEditor()
  }
  const detachBookmarkEditor = (): boolean => {
    const open = bookmarkEditorOpen
    if (!open) return false
    bookmarkEditorOpen = null
    bookmarkEditorNeedsFocus = false
    if (open.page && !open.page.isDestroyed()) {
      open.page.off('did-navigate', onBookmarkEditorPageNavigate)
      open.page.off('did-navigate-in-page', onBookmarkEditorInPageNavigate)
      open.page.off('focus', onBookmarkEditorPageFocus)
      open.page.off('before-mouse-event', onBookmarkEditorPageMouse)
      open.page.off('before-input-event', onBookmarkEditorKey)
    }
    bookmarkEditorCard.setAllowed(false)
    return true
  }
  const closeBookmarkEditor = (restoreFocus = true): void => {
    if (!detachBookmarkEditor()) return
    publish()
    if (restoreFocus && !window.isDestroyed() && (window.isFocused() || HIDDEN)) {
      tabs.focusActive()
    }
  }
  const focusBookmarkEditorIfReady = (): void => {
    if (!bookmarkEditorOpen || !bookmarkEditorNeedsFocus || bookmarkEditorCard.visibleHeight <= 0) {
      return
    }
    bookmarkEditorNeedsFocus = false
    if (!window.isDestroyed() && window.isFocused() && !bookmarkEditorCard.contents.isDestroyed()) {
      bookmarkEditorCard.contents.focus()
    }
  }
  const onDownloadsKey = (event: { preventDefault: () => void }, input: Input): void => {
    if (!downloadsOpen || !isPlainEscape(input)) return
    event.preventDefault()
    closeDownloadsPopover()
  }
  const onDownloadsPageMouse = (_event: ElectronEvent, { type }: MouseInputEvent): void => {
    if (downloadsOpen && type === 'mouseDown') closeDownloadsPopover(false)
  }
  const onDownloadsPageFocus = (): void => {
    closeDownloadsPopover(false)
  }
  const onDownloadsPageNavigate = (): void => {
    closeDownloadsPopover()
  }
  const onDownloadsInPageNavigate = (
    _event: ElectronEvent,
    _url: string,
    isMainFrame: boolean,
  ): void => {
    if (isMainFrame) closeDownloadsPopover()
  }
  const detachDownloadsPopover = (): boolean => {
    if (!downloadsOpen) return false
    downloadsOpen = false
    downloadsAnchor = null
    downloadsOpenedTabId = null
    downloadsOpenedUrl = null
    downloadsOpenedSettings = false
    downloadsNeedsFocus = false
    const attached = downloadsAttachedPage
    downloadsAttachedPage = null
    if (attached && !attached.isDestroyed()) {
      attached.off('did-navigate', onDownloadsPageNavigate)
      attached.off('did-navigate-in-page', onDownloadsInPageNavigate)
      attached.off('focus', onDownloadsPageFocus)
      attached.off('before-mouse-event', onDownloadsPageMouse)
      attached.off('before-input-event', onDownloadsKey)
    }
    downloadsCard.setAllowed(false)
    return true
  }
  const closeDownloadsPopover = (restoreFocus = true): void => {
    if (!detachDownloadsPopover()) return
    publish()
    if (restoreFocus && !window.isDestroyed() && window.isFocused()) {
      tabs.focusActive()
    }
  }
  const onMenuKey = (event: { preventDefault: () => void }, input: Input): void => {
    if (!menuOpen || !isPlainEscape(input)) return
    event.preventDefault()
    closeMenu()
  }
  const onMenuOverlayKey = (event: { preventDefault: () => void }, input: Input): void => {
    if (!menuOpen || !isPlainEscape(input)) return
    event.preventDefault()
    closeMenu(false)
  }
  const onMenuPageMouse = (_event: ElectronEvent, { type }: MouseInputEvent): void => {
    if (type === 'mouseDown') closeMenu(false)
  }
  const onMenuOverlayMouse = (_event: ElectronEvent, { type }: MouseInputEvent): void => {
    if (menuOpen && type === 'mouseDown') closeMenu(false)
  }
  const onMenuPageFocus = (): void => {
    closeMenu(false)
  }
  const onMenuPageNavigate = (): void => {
    closeMenu()
  }
  const onMenuInPageNavigate = (
    _event: ElectronEvent,
    _url: string,
    isMainFrame: boolean,
  ): void => {
    if (isMainFrame) closeMenu()
  }
  const detachMenu = (): boolean => {
    const open = menuOpen
    if (!open) return false
    menuOpen = null
    menuNeedsFocus = false
    if (open.page && !open.page.isDestroyed()) {
      open.page.off('did-navigate', onMenuPageNavigate)
      open.page.off('did-navigate-in-page', onMenuInPageNavigate)
      open.page.off('focus', onMenuPageFocus)
      open.page.off('before-mouse-event', onMenuPageMouse)
      open.page.off('before-input-event', onMenuKey)
    }
    menuCard.setAllowed(false)
    return true
  }
  const closeMenu = (restoreFocus = true): void => {
    if (!detachMenu()) return
    publish()
    if (restoreFocus && !window.isDestroyed() && (window.isFocused() || HIDDEN)) {
      tabs.focusActive()
    }
  }
  const focusMenuIfReady = (): void => {
    if (!menuOpen || !menuNeedsFocus || menuCard.visibleHeight <= 0) return
    menuNeedsFocus = false
    if (!window.isDestroyed() && window.isFocused() && !menuCard.contents.isDestroyed()) {
      menuCard.contents.focus()
    }
  }
  const dismissToolbarPopovers = (
    except?:
      'security' | 'bookmarks-folder' | 'bookmark-editor' | 'downloads' | 'menu' | 'extensions',
  ): boolean => {
    let closed = false
    if (except !== 'security') closed = detachSiteInfo() || closed
    if (except !== 'bookmarks-folder') closed = detachBookmarkFolder() || closed
    if (except !== 'bookmark-editor') closed = detachBookmarkEditor() || closed
    if (except !== 'downloads') closed = detachDownloadsPopover() || closed
    if (except !== 'menu') closed = detachMenu() || closed
    if (except !== 'extensions') extensions?.closePopup()
    return closed
  }
  const closeMainFiller = (): void => {
    filler.closeWhere((page) => page.isDestroyed() || tabs.windowOf(page.id) === window)
  }
  const openSiteInfo = (tabId: number, page: WebContents, anchor: Rectangle): void => {
    if (window.isDestroyed()) return
    dismissToolbarPopovers()
    dismissSuggestions()
    closeMainFiller()
    siteInfoOpen = { tabId, page, anchor }
    page.on('did-navigate', closeSiteInfo)
    page.on('focus', closeSiteInfo)
    page.on('before-input-event', onSiteInfoKey)
    window.contentView.addChildView(securityCard.view)
    securityCard.setAllowed(true)
    publish()
  }
  const openBookmarkFolder = (id: string, anchor: { x: number; width: number }): void => {
    if (window.isDestroyed() || !settings.showBookmarksBar) return
    if (!bookmarks.findFolder(id)) {
      closeBookmarkFolder()
      return
    }
    dismissToolbarPopovers()
    dismissSuggestions()
    closeMainFiller()
    const activeId = tabs.activeId
    const page = tabs.onScreen ?? (activeId !== null ? (tabs.contentsOf(activeId) ?? null) : null)
    bookmarkFolderOpen = {
      id,
      anchor,
      tabId: activeId,
      tabUrl: activeId !== null ? (tabs.stateOf(activeId)?.url ?? '') : '',
      inSettings: settingsTab?.active === true,
      page,
    }
    if (page && !page.isDestroyed()) {
      page.on('did-navigate', closeBookmarkFolder)
      page.on('focus', closeBookmarkFolder)
      page.on('before-input-event', onBookmarkFolderKey)
    }
    window.contentView.addChildView(bookmarksFolderCard.view)
    bookmarksFolderCard.setAllowed(true)
    bookmarksFolderCard.layout()
    publish()
  }
  const openBookmarkEditor = (
    mode: 'added' | 'edit',
    id: string,
    tabId: number,
    tabUrl: string,
    page: WebContents | null,
    anchor: BookmarkEditorAnchor | null,
  ): void => {
    if (window.isDestroyed()) return
    dismissToolbarPopovers()
    dismissSuggestions()
    closeMainFiller()
    bookmarkEditorOpen = { mode, id, tabId, tabUrl, page, anchor }
    bookmarkEditorNeedsFocus = true
    if (page && !page.isDestroyed()) {
      page.on('did-navigate', onBookmarkEditorPageNavigate)
      page.on('did-navigate-in-page', onBookmarkEditorInPageNavigate)
      page.on('focus', onBookmarkEditorPageFocus)
      page.on('before-mouse-event', onBookmarkEditorPageMouse)
      page.on('before-input-event', onBookmarkEditorKey)
    }
    window.contentView.addChildView(bookmarkEditorCard.view)
    bookmarkEditorCard.setAllowed(true)
    bookmarkEditorCard.layout()
    publish()
    focusBookmarkEditorIfReady()
  }
  const openDownloadsPopover = (anchor: PopoverAnchor | null): void => {
    if (window.isDestroyed()) return
    dismissToolbarPopovers()
    dismissSuggestions()
    closeMainFiller()
    downloadsOpen = true
    downloadsAnchor = anchor
    const activeId = tabs.activeId
    downloadsOpenedTabId = activeId
    downloadsOpenedSettings = settingsTab?.active === true
    downloadsOpenedUrl =
      !downloadsOpenedSettings && activeId !== null ? (tabs.stateOf(activeId)?.url ?? null) : null
    downloadsNeedsFocus = true
    const page = !downloadsOpenedSettings
      ? (tabs.onScreen ?? (activeId !== null ? tabs.contentsOf(activeId) : undefined))
      : undefined
    if (page && !page.isDestroyed()) {
      downloadsAttachedPage = page
      page.on('did-navigate', onDownloadsPageNavigate)
      page.on('did-navigate-in-page', onDownloadsInPageNavigate)
      page.on('focus', onDownloadsPageFocus)
      page.on('before-mouse-event', onDownloadsPageMouse)
      page.on('before-input-event', onDownloadsKey)
    }
    window.contentView.addChildView(downloadsCard.view)
    downloadsCard.setAllowed(true)
    publish()
    if (downloadsCard.visibleHeight > 0 && window.isFocused()) {
      downloadsNeedsFocus = false
      downloadsCard.contents.focus()
    }
  }
  const openMenuOverlay = (anchorRight: number | null, anchorBottom: number | null): void => {
    if (window.isDestroyed()) return
    dismissToolbarPopovers()
    dismissSuggestions()
    closeMainFiller()
    const settingsActive = settingsTab?.active === true
    const activeTabId = tabs.activeId
    const page =
      !settingsActive && activeTabId !== null ? (tabs.contentsOf(activeTabId) ?? null) : null
    menuOpen = { anchorRight, anchorBottom, page, activeTabId, settingsActive }
    menuNeedsFocus = true
    if (page && !page.isDestroyed()) {
      page.on('did-navigate', onMenuPageNavigate)
      page.on('did-navigate-in-page', onMenuInPageNavigate)
      page.on('focus', onMenuPageFocus)
      page.on('before-mouse-event', onMenuPageMouse)
      page.on('before-input-event', onMenuKey)
    }
    window.contentView.addChildView(menuCard.view)
    menuCard.setAllowed(true)
    publish()
    focusMenuIfReady()
  }
  ui.on('before-input-event', onSiteInfoKey)
  ui.on('before-input-event', (event, input) => {
    if (extensions && isEscapeInputEvent(input) && extensions.hasOpenPopup()) {
      event.preventDefault()
      extensions.closePopup()
    }
  })
  ui.on('input-event', (_event, inputEvent) => {
    if (extensions && isEscapeInputEvent(inputEvent) && extensions.hasOpenPopup()) {
      extensions.closePopup()
    }
  })
  securityCard.contents.on('before-input-event', onSiteInfoKey)
  ui.on('before-input-event', onBookmarkFolderKey)
  ui.on('before-input-event', onBookmarkEditorKey)
  ui.on('before-input-event', onDownloadsKey)
  ui.on('before-input-event', onMenuKey)
  for (const overlay of [
    hud.contents,
    news.contents,
    ask.contents,
    find.contents,
    securityCard.contents,
    bookmarksFolderCard.contents,
    bookmarkEditorCard.contents,
    downloadsCard.contents,
    suggestions.contents,
    accounts.contents,
  ]) {
    overlay.on('before-input-event', onMenuOverlayKey)
    overlay.on('before-mouse-event', onMenuOverlayMouse)
  }
  const closePopovers = (restoreFocus = false): void => {
    closeMainFiller()
    const closedSiteInfo = detachSiteInfo()
    const closedBookmarkFolder = detachBookmarkFolder()
    const closedBookmarkEditor = detachBookmarkEditor()
    const closedDownloads = detachDownloadsPopover()
    const closedMenu = detachMenu()
    if (
      closedSiteInfo ||
      closedBookmarkFolder ||
      closedBookmarkEditor ||
      closedDownloads ||
      closedMenu
    ) {
      publish()
      if (
        restoreFocus &&
        (closedMenu || closedDownloads || closedBookmarkEditor) &&
        !window.isDestroyed() &&
        (window.isFocused() || HIDDEN)
      ) {
        tabs.focusActive()
      }
    }
  }
  const onFullScreenChange = (): void => {
    const wasMenuOpen = menuOpen !== null
    closeMenu()
    if (!wasMenuOpen) publish()
  }
  ui.on('focus', closeMainFiller)
  window.on('enter-full-screen', onFullScreenChange)
  window.on('leave-full-screen', onFullScreenChange)
  window.on('blur', () => {
    closePopovers(false)
    extensions?.scheduleBlurClose()
  })
  window.on('move', () => {
    closePopovers(false)
    extensions?.closePopup()
  })
  window.on('resize', () => {
    closePopovers(true)
    extensions?.closePopup()
  })
  tabs.onPopup = (popup) => {
    const popupPage = popup.webContents
    const closePopupFiller = (): void => {
      filler.closeFor(popupPage)
    }
    popup.on('blur', closePopupFiller)
    popup.on('resize', closePopupFiller)
    popup.once('closed', () => {
      closePopupFiller()
      const list = popupLists.get(popup)
      if (!list) return
      popupLists.delete(popup)
      screens.delete(list.contents)
      list.dispose()
    })
  }
  void vault.ready.then(() => {
    tabs.nameAccounts(vault.list())
  })

  const history = new History(join(app.getPath('userData'), 'history.json'), publish)
  const bookmarks = new Bookmarks(join(app.getPath('userData'), 'bookmarks.json'), publish)
  const downloadsRoot = (): string => {
    const override = QUIET ? process.env['FRESTA_TEST_DOWNLOADS_DIR']?.trim() : undefined
    if (override !== undefined && override !== '' && isAbsolute(override)) return override
    return app.getPath('downloads')
  }
  const isViewingDownloads = (): boolean =>
    checkViewingDownloads({
      hidden: HIDDEN,
      window,
      downloadsOpen,
      settingsDownloadsActive: settingsTab?.active === true && settingsTab.section === 'downloads',
    })
  const downloads = new Downloads(join(app.getPath('userData'), 'downloads.json'), publish, {
    agentFolder: () => join(downloadsRoot(), 'Fresta'),
    userDownloadsFolder: () => downloadsRoot(),
    askWhereToSave: () => settings.askWhereToSave,
    isViewingDownloads,
    onHumanDownloadStart: (pageId) => {
      tabs.closeBlankDownloadTab(pageId)
    },
    openPath: (path) => shell.openPath(path),
    showItemInFolder: (path) => {
      shell.showItemInFolder(path)
    },
    writeClipboard: (text) => clipboard.writeText(text),
  })
  const extensions = EXTENSIONS_ENABLED
    ? new ExtensionManager(window, app.getPath('userData'), publish, {
        createTab: (url, partition, activate) => {
          if (activate && settingsTab?.active) leaveSettings()
          const accountId = partition.startsWith('persist:account-')
            ? partition.slice('persist:account-'.length)
            : null
          const account =
            accountId === null
              ? undefined
              : (vault.list().find((item) => item.id === accountId) ?? {
                  id: accountId,
                  name: texts().common.account,
                })
          return tabs.openInPartition(url, account, activate)
        },
        selectTab: (tab) => {
          const id = tabs.idOf(tab)
          if (id === undefined || settingsTab?.active) return
          tabs.run({ type: 'select-tab', id })
        },
        removeTab: (tab) => {
          const id = tabs.idOf(tab)
          if (id === undefined || tabs.isPinned(id) || tabs.ownerOf(id) !== undefined) return
          tabs.close(id)
        },
        canRemoveTab: (tab) => {
          const id = tabs.idOf(tab)
          return id !== undefined && !tabs.isPinned(id) && tabs.ownerOf(id) === undefined
        },
        blockAgentCertificate: (tabId, url) => tabs.blockAgentCertificate(tabId, url),
        openOptions: (url) => {
          leaveSettings()
          tabs.open(url)
        },
        openExtensionsSettings: () => {
          void run({ type: 'open-settings', section: 'extensions' })
        },
        isPinnedTab: (tabId) => tabs.isPinned(tabId),
      })
    : null
  window.on('close', () => {
    closingMain = true
    filler.close()
    tabs.closePopups()
    for (const [popup, list] of [...popupLists]) {
      popupLists.delete(popup)
      screens.delete(list.contents)
      list.dispose()
    }
    history.save()
    downloads.flush()
    savedTabs.finish()
  })
  tabs.onVisit = (tab, url, title) => {
    if (tabs.isPrivate(tab)) return
    // Some sites repeat the password in the address.
    if (!tools.holdsGiven(`${url} ${title}`)) history.add(url, title, agentOf(tab)?.title ?? null)
  }
  tabs.onTitle = (tab, url, title) => {
    if (tabs.isPrivate(tab)) return
    if (!tools.holdsGiven(title)) history.setTitle(url, title, agentOf(tab)?.title ?? null)
  }

  const agentOf = (tab: number): Agent | undefined => agents.get(tabs.ownerOf(tab) ?? null)
  const showPanel = (open: boolean): void => {
    dismissToolbarPopovers()
    panelOpen = open
    hud.setAllowed(!open)
    tabs.setPanelWidth(open ? PANEL_WIDTH : 0)
    find.layout()
    publish()
  }
  const notify = (agent: { title: string }, request: string, onClick: () => void): void => {
    if (QUIET) return
    const notification = new Notification({
      title: texts().status.agentNeedsYou(agent.title),
      body: request,
    })
    notification.on('click', () => {
      window.show()
      onClick()
    })
    notification.show()
  }
  // The question itself is a card above whatever page is open.
  const callPerson = (agent: { title: string }, request: string): void => {
    if (window.isFocused() || QUIET) return
    notify(agent, request, () => undefined)
    // Asks for attention without coming to the front.
    if (process.platform === 'darwin') app.dock?.bounce('informational')
    else window.flashFrame(true)
  }
  const desk = new LoginDesk(
    vault,
    publish,
    callPerson,
    () => settings.agentAccounts === 'allow',
    permissions,
  )
  const tools = new ToolRunner(
    tabs,
    {
      vault,
      desk,
      onClockSkew: setClockWarning,
      isAdBlockEnabled: () => settings.adBlock,
    },
    (agent, request, tab) => {
      notify(agent, request, () => {
        showPanel(true)
        if (tab !== null) void run({ type: 'select-tab', id: tab })
      })
    },
  )
  hearTypedLogins(
    (page) => tabs.hasPage(page) && tools.isPersonTyping(page),
    (login, page) => {
      tools.learn(login)
      if (tabs.isPrivate(page)) return
      void vault.ready.then(() => {
        desk.offer(login)
      })
    },
    ipcMain,
  )
  tabs.onAgentTabInput = (tab) => {
    const agent = agentOf(tab)
    if (!agent || tools.isActing(tab)) return
    tools.take(tab)
    // Looking around in the page of an agent that is doing nothing is not taking it over.
    if (agent.doing === null || !agent.connected || agent.paused) return
    agent.setPaused(true)
    agent.log('action', texts().log.tookControl)
  }
  if (extensions) {
    tabs.beforeFirstLoad = (own) => extensions.pendingSessionLoad(own)
    tabs.onTabAdded = (page, win, isActive) => {
      extensions.addTab(page, win, isActive)
      page.on('before-input-event', (event, input) => {
        if (isEscapeInputEvent(input) && page === tabs.onScreen && extensions.hasOpenPopup()) {
          event.preventDefault()
          extensions.closePopup()
        }
      })
      page.on('input-event', (_event, inputEvent) => {
        if (isEscapeInputEvent(inputEvent) && page === tabs.onScreen && extensions.hasOpenPopup()) {
          extensions.closePopup()
        }
      })
    }
    tabs.onTabSelected = (page) => {
      extensions.selectTab(page)
    }
    tabs.onTabRemoved = (page) => {
      extensions.removeTab(page)
    }
  }
  tabs.onSession = (own, partition) => {
    const isPrivate = tabs.isPrivateSession(own)
    if (!isPrivate && extensions) extensions.attachSession(own, partition)
    permissions.watch(own)
    refusePasskeys(own)
    downloads.watch(own, agentOf, partition)
    own.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (details, callback) => {
        let cancel = false
        try {
          const tabId = details.webContentsId
          const trackedPage = tabId !== undefined ? tabs.contentsOf(tabId) : undefined
          let pageUrl: string | undefined
          try {
            pageUrl = trackedPage && !trackedPage.isDestroyed() ? trackedPage.getURL() : undefined
          } catch {
            pageUrl = undefined
          }
          let topUrl: string | undefined
          try {
            topUrl = details.frame?.top?.url
          } catch {
            topUrl = undefined
          }
          const decision = decideBeforeRequest({
            url: details.url,
            resourceType: details.resourceType,
            webContentsId: tabId,
            topUrl,
            pageUrl,
            initiatorOrigin: details.initiatorOrigin,
            referrer: details.referrer,
            isAgentCertBlocked: (id, targetUrl) => tabs.isAgentCertBlocked(id, targetUrl),
            adBlockEnabled: settings.adBlock,
            adBlockAllowlist: isPrivate ? tabs.privateAdBlock.allowlistOf(own) : adBlockAllowSet,
          })
          if (decision.action === 'block-agent-cert') {
            cancel = true
            if (decision.stageMainFrame && tabId !== undefined) {
              tabs.blockAgentCertificate(tabId, details.url)
            }
          } else if (decision.action === 'block-ad') {
            cancel = true
            if (
              decision.creditTabId !== null &&
              trackedPage !== undefined &&
              !trackedPage.isDestroyed()
            ) {
              tabs.adBlock.record(decision.creditTabId)
            }
          }
        } catch {
          // Never allow unexpected getter/handler errors to escape webRequest.onBeforeRequest.
        } finally {
          callback(cancel ? { cancel: true } : {})
        }
      },
    )
    own.setCertificateVerifyProc((request, callback) => {
      try {
        if (request.errorCode === 0) {
          tabs.siteCerts.record(own, request.hostname, toSiteCertificate(request.certificate))
        }
      } finally {
        callback(-3)
      }
    })
  }
  tabs.onSessionEnd = (own) => {
    downloads.forgetSession(own)
    tabs.certificates.forgetSession(own)
    tabs.siteCerts.forgetSession(own)
    tabs.privateAdBlock.forgetSession(own)
  }
  const socketPath = socketPathFor(app.getPath('userData'))
  listenForAgents(
    socketPath,
    agents,
    (agent, tool, input) => tools.run(agent, tool, input),
    (agent) => {
      tools.arrive(agent)
    },
    (agent) => {
      if (window.isDestroyed()) return
      tools.leave(agent)
      desk.forget(agent.id)
    },
  )
  const agentApps = new AgentApps(
    [process.execPath, join(__dirname, 'connector.js'), socketPath],
    SKILL,
  )
  agentApps.refresh().catch((error: unknown) => {
    console.error('The skill was not updated:', error)
  })

  const showSettings = (next: SettingsTab | null): void => {
    dismissToolbarPopovers()
    if (!next?.active) desk.dropDraft()
    settingsTab = next
    tabs.setCovered(next?.active ?? false)
    if (!next && tabs.isEmpty) tabs.open()
  }
  tabs.onLastClosed = () => {
    // The settings are a tab too: they stay until the person closes them.
    if (settingsTab) showSettings({ ...settingsTab, active: true })
    else window.close()
  }
  const leaveSettings = (): void => {
    showSettings(settingsTab && { ...settingsTab, active: false })
  }
  const run = async (command: BrowserCommand, sender?: WebContents): Promise<void> => {
    switch (command.type) {
      case 'open-settings':
        dismissToolbarPopovers()
        filler.close()
        showSettings({
          section: activeSettingsSection(command.section ?? settingsTab?.section ?? 'accounts'),
          active: true,
        })
        if (!HIDDEN && !window.isFocused()) {
          window.show()
          window.focus()
        }
        return
      case 'suggest':
        if (command.list) dismissToolbarPopovers()
        suggested = command.list
        if (command.list) suggestions.show(command.field, heightOf(command.list.items.length))
        else suggestions.hide()
        publish()
        return
      case 'open-menu': {
        if (menuOpen !== null) {
          closeMenu()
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
        openMenuOverlay(anchorRight, anchorBottom)
        return
      }
      case 'close-menu':
        closeMenu(command.restoreFocus !== false)
        return
      case 'menu-size':
        menuCard.setHeight(command.height)
        focusMenuIfReady()
        return
      case 'toggle-full-screen':
        closeMenu()
        if (!window.isDestroyed()) window.setFullScreen(!window.isFullScreen())
        return
      case 'close-window':
        closeMenu(false)
        if (!window.isDestroyed()) window.close()
        return
      case 'quit':
        closeMenu(false)
        app.quit()
        return
      case 'open-tab-menu':
        if (dismissToolbarPopovers()) publish()
        openTabMenu(window, command.x, command.y, (isPrivate) => {
          void run({ type: 'new-tab', isPrivate })
        })
        return
      case 'open-tab-context-menu': {
        if (dismissToolbarPopovers()) publish()
        if (window.isDestroyed()) return
        const tab = tabs.stateOf(command.id)
        if (!tab || ![command.x, command.y].every(Number.isFinite)) return
        const [width = 0, height = 0] = window.getContentSize()
        const x = Math.min(Math.max(0, Math.round(command.x)), Math.max(0, width - 1))
        const y = Math.min(Math.max(0, Math.round(command.y)), Math.max(0, height - 1))
        openTabContextMenu(
          window,
          tab,
          { x, y },
          {
            onPin: (pinned) => {
              void run({ type: 'pin-tab', id: tab.id, pinned })
            },
            onMute: (muted) => {
              void run({ type: 'mute-tab', id: tab.id, muted })
            },
            onDuplicate: () => {
              void run({ type: 'duplicate-tab', id: tab.id })
            },
            onClose: () => {
              void run({ type: 'close-tab', id: tab.id })
            },
            onCloseOthers: () => {
              void run({ type: 'close-other-tabs', id: tab.id })
            },
            hasClosableOthers: tabs.closableOtherTabs(tab.id).length > 0,
          },
        )
        return
      }
      case 'duplicate-tab': {
        const wasInSettings = settingsTab?.active === true
        if (tabs.duplicateTab(command.id) && wasInSettings) {
          leaveSettings()
          tabs.focusActive()
        }
        return
      }
      case 'close-active-tab':
        if (settingsTab?.active) await run({ type: 'close-settings' })
        else tabs.closeActive()
        return
      case 'toggle-site-info': {
        const closedOthers = dismissToolbarPopovers('security')
        const activeId = tabs.activeId
        if (
          activeId === null ||
          settingsTab?.active ||
          (siteInfoOpen !== null && siteInfoOpen.tabId === activeId)
        ) {
          const closedSiteInfo = detachSiteInfo()
          if (closedSiteInfo || closedOthers) publish()
          return
        }
        const page = tabs.contentsOf(activeId)
        if (
          !page ||
          page.isDestroyed() ||
          tabs.siteInfoFor(activeId) === null ||
          ![command.x, command.y, command.width, command.height].every(Number.isFinite)
        ) {
          const closedSiteInfo = detachSiteInfo()
          if (closedSiteInfo || closedOthers) publish()
          return
        }
        openSiteInfo(activeId, page, {
          x: command.x,
          y: command.y,
          width: Math.max(0, command.width),
          height: Math.max(0, command.height),
        })
        return
      }
      case 'close-site-info':
        closeSiteInfo()
        return
      case 'revoke-certificate':
        closeSiteInfo()
        await tabs.revokeCertificate(command.tabId)
        return
      case 'security-size':
        securityCard.setHeight(command.height)
        return
      case 'fill-login':
        filler.fill(command.id)
        return
      case 'find-open':
        if (dismissToolbarPopovers()) publish()
        finder.open(tabs.onScreen)
        return
      case 'find':
        finder.search(command.text)
        return
      case 'find-step':
        finder.step(command.forward)
        return
      case 'find-close':
        finder.close()
        tabs.focusActive()
        return
      case 'find-size':
        find.setHeight(command.height)
        return
      case 'remove-visit': {
        const url = history.remove(command.id)
        if (url !== undefined) tabs.forgetPast(url)
        return
      }
      case 'clear-history':
        tabs.forgetPast()
        history.clear()
        return
      case 'toggle-bookmark': {
        closeMenu()
        const tab = tabs.activeId === null ? undefined : tabs.stateOf(tabs.activeId)
        if (!tab || settingsTab?.active) return
        bookmarks.toggle({ url: tab.url, title: tab.title, icon: tabs.icons.keptOf(tab.id) })
        return
      }
      case 'open-bookmark-editor': {
        if (bookmarkEditorOpen !== null) {
          closeBookmarkEditor()
          return
        }
        const activeId = tabs.activeId
        const tab = activeId === null ? undefined : tabs.stateOf(activeId)
        if (!tab || settingsTab?.active || keptAddress(tab.url) === null) return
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
            icon: tabs.icons.keptOf(tab.id),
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
        const page = tabs.onScreen ?? tabs.contentsOf(tab.id) ?? null
        openBookmarkEditor(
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
        closeBookmarkEditor(command.restoreFocus !== false)
        return
      case 'bookmark-editor-size':
        bookmarkEditorCard.setHeight(command.height)
        focusBookmarkEditorIfReady()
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
        return
      case 'set-bookmarks-bar': {
        if (typeof command.show !== 'boolean') return
        if (settings.showBookmarksBar === command.show) return
        if (!command.show) detachBookmarkFolder()
        dismissSuggestions()
        settings = parseSettings({ ...settings, showBookmarksBar: command.show }, settings)
        try {
          writeSettings(settingsPath, settings)
        } catch (error) {
          console.error('Could not save bookmarks bar setting:', error)
        }
        closeMainFiller()
        syncChromeHeight()
        showMenu()
        publish()
        return
      }
      case 'create-bookmark-folder':
        bookmarks.createFolder(command.name, command.moveBookmarkId)
        return
      case 'rename-bookmark-folder':
        bookmarks.renameFolder(command.id, command.name)
        return
      case 'delete-bookmark-item': {
        const wasEditorTarget = bookmarkEditorOpen?.id === command.id
        const deleted = bookmarks.deleteItem(command.id, command.folderId)
        if (
          command.folderId === undefined &&
          bookmarkFolderOpen?.id === command.id &&
          bookmarks.findFolder(command.id) === null
        ) {
          closeBookmarkFolder()
        }
        if (wasEditorTarget && (deleted || bookmarks.findLocation(command.id) === null)) {
          if (detachBookmarkEditor()) publish()
          if (!window.isDestroyed() && (window.isFocused() || HIDDEN)) {
            tabs.focusActive()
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
          closeBookmarkFolder()
          return
        }
        if (bookmarkFolderOpen?.id === command.id) {
          closeBookmarkFolder()
          return
        }
        openBookmarkFolder(command.id, { x: command.x, width: Math.max(0, command.width) })
        return
      }
      case 'close-bookmark-folder':
        closeBookmarkFolder()
        return
      case 'bookmarks-folder-size':
        bookmarksFolderCard.setHeight(command.height)
        return
      case 'open-bookmark-menu': {
        if (window.isDestroyed() || ![command.x, command.y].every(Number.isFinite)) return
        let offsetX = 0
        let offsetY = 0
        if (sender === bookmarksFolderCard.contents) {
          const overlayBounds = bookmarksFolderCard.visibleBounds
          if (overlayBounds === null) return
          offsetX = overlayBounds.x
          offsetY = overlayBounds.y
        }
        if (dismissToolbarPopovers('bookmarks-folder')) publish()
        const x = command.x + offsetX
        const y = command.y + offsetY
        const triggerNewFolder = (): void => {
          closeBookmarkFolder()
          if (window.isDestroyed() || ui.isDestroyed()) return
          if (window.isFocused()) ui.focus()
          ui.send('bookmark-action', { type: 'new-folder' })
        }
        if (command.id === undefined) {
          closeBookmarkFolder()
          openBookmarkContextMenu(window, { x, y }, { kind: 'bar', onNewFolder: triggerNewFolder })
          return
        }
        if (command.folderId !== undefined) {
          const link = bookmarks.findLink(command.id, command.folderId)
          if (!link) return
          const folderId = command.folderId
          openBookmarkContextMenu(
            window,
            { x, y },
            {
              kind: 'folder-link',
              onOpenInNewTab: () => {
                closeBookmarkFolder()
                void run({ type: 'new-tab', url: link.url })
              },
              onRenameLink: () => {
                if (
                  window.isDestroyed() ||
                  bookmarksFolderCard.contents.isDestroyed() ||
                  bookmarkFolderOpen?.id !== folderId
                ) {
                  return
                }
                if (window.isFocused()) bookmarksFolderCard.contents.focus()
                bookmarksFolderCard.contents.send('bookmark-action', {
                  type: 'rename-link',
                  id: link.id,
                  folderId,
                })
              },
              onMoveToBar: () => {
                void run({ type: 'move-bookmark-item', id: link.id, fromFolderId: folderId })
              },
              onDelete: () => {
                void run({ type: 'delete-bookmark-item', id: link.id, folderId })
              },
            },
          )
          return
        }
        closeBookmarkFolder()
        const folder = bookmarks.findFolder(command.id)
        if (folder) {
          openBookmarkContextMenu(
            window,
            { x, y },
            {
              kind: 'folder',
              onRenameFolder: () => {
                if (window.isDestroyed() || ui.isDestroyed()) return
                if (window.isFocused()) ui.focus()
                ui.send('bookmark-action', { type: 'rename-folder', id: folder.id })
              },
              onNewFolder: triggerNewFolder,
              onDelete: () => {
                void run({ type: 'delete-bookmark-item', id: folder.id })
              },
            },
          )
          return
        }
        const link = bookmarks.findLink(command.id)
        if (!link) return
        openBookmarkContextMenu(
          window,
          { x, y },
          {
            kind: 'link',
            onOpenInNewTab: () => {
              void run({ type: 'new-tab', url: link.url })
            },
            onRenameLink: () => {
              if (window.isDestroyed() || ui.isDestroyed()) return
              if (window.isFocused()) ui.focus()
              ui.send('bookmark-action', { type: 'rename-link', id: link.id })
            },
            onNewFolder: triggerNewFolder,
            onDelete: () => {
              void run({ type: 'delete-bookmark-item', id: link.id })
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
        return
      case 'clear-downloads':
        downloads.clearFinished()
        return
      case 'mark-downloads-seen':
        if (isViewingDownloads()) downloads.markAllSeen()
        return
      case 'open-downloads-popover': {
        if (downloadsOpen) {
          closeDownloadsPopover()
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
        openDownloadsPopover(Object.keys(anchor).length > 0 ? anchor : null)
        return
      }
      case 'close-downloads-popover':
        closeDownloadsPopover(command.restoreFocus !== false)
        return
      case 'downloads-popover-size':
        downloadsCard.setHeight(command.height)
        if (
          downloadsNeedsFocus &&
          downloadsOpen &&
          command.height > 0 &&
          !window.isDestroyed() &&
          window.isFocused()
        ) {
          downloadsNeedsFocus = false
          downloadsCard.contents.focus()
        }
        return
      case 'toggle-extension': {
        if (!extensions) return
        const enabled: unknown = command.enabled
        if (typeof enabled !== 'boolean') return
        await extensions.setEnabled(command.id, enabled)
        return
      }
      case 'remove-extension':
        if (!extensions) return
        await extensions.remove(command.id)
        return
      case 'open-extension-options': {
        if (!extensions) return
        const optionsUrl = extensions.optionsUrlOf(command.id)
        if (optionsUrl !== null) {
          extensions.closePopup()
          leaveSettings()
          tabs.open(optionsUrl)
        }
        return
      }
      case 'activate-extension': {
        if (!extensions) return
        const activeId = tabs.activeId
        const page = activeId === null ? undefined : tabs.contentsOf(activeId)
        const button: unknown = command.button
        if (
          !page ||
          page.isDestroyed() ||
          settingsTab?.active ||
          (button !== 'left' && button !== 'right') ||
          ![command.x, command.y, command.width, command.height].every(Number.isFinite)
        ) {
          return
        }
        closeMainFiller()
        if (dismissToolbarPopovers('extensions')) publish()
        extensions.activateAction(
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
        if (!extensions) return
        extensions.closePopup()
        leaveSettings()
        tabs.open(CHROME_WEB_STORE_URL)
        return
      case 'close-settings':
        if (tabs.isEmpty) window.close()
        else showSettings(null)
        return
      case 'save-settings': {
        const parsed = parseSettings(
          {
            ...command.settings,
            hudCorner: settings.hudCorner,
            hudCompact: settings.hudCompact,
            showBookmarksBar: settings.showBookmarksBar,
            askWhereToSave: settings.askWhereToSave,
          },
          settings,
        )
        // Preserve main's authoritative allowlist, HUD state, bookmarks bar toggle, and download prompt setting so Preferences edits cannot clobber them.
        settings = { ...parsed, adBlockAllow: settings.adBlockAllow }
        writeSettings(settingsPath, settings)
        setLanguage(languageOf(settings))
        syncChromeHeight()
        showMenu()
        desk.settle()
        publish()
        return
      }
      case 'set-ask-where-to-save': {
        if (typeof command.ask !== 'boolean' || settings.askWhereToSave === command.ask) return
        settings = parseSettings({ ...settings, askWhereToSave: command.ask }, settings)
        try {
          writeSettings(settingsPath, settings)
        } catch (error) {
          console.error('Could not save download prompt setting:', error)
        }
        publish()
        return
      }
      case 'toggle-ad-block-site': {
        if (!settings.adBlock || settingsTab?.active) return
        const host = normalizeAdBlockHost(command.host)
        if (host === '' || isLocalHost(host)) return
        const activeId = tabs.activeId
        if (activeId === null) return
        const page = tabs.contentsOf(activeId)
        const activeTab = tabs.stateOf(activeId)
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
        if (tabs.isPrivate(activeId)) {
          if (tabs.privateAdBlock.toggle(page.session, host) === null) return
          publish()
        } else {
          const nextAllow = adBlockAllowSet.has(host)
            ? settings.adBlockAllow.filter((item) => item !== host)
            : parseAdBlockAllow([...settings.adBlockAllow, host])
          settings = { ...settings, adBlockAllow: nextAllow }
          adBlockAllowSet = new Set(settings.adBlockAllow)
          writeSettings(settingsPath, settings)
          publish()
        }
        const agent = agentOf(activeId)
        const isRunningAgent =
          agent !== undefined &&
          (tools.isActing(activeId) || (agent.connected && !agent.paused && agent.doing !== null))
        if (!isRunningAgent) tabs.reloadActiveSite(host)
        return
      }
      case 'remove-ad-block-allow': {
        const host = normalizeAdBlockHost(command.host)
        if (host === '' || !adBlockAllowSet.has(host)) return
        settings = {
          ...settings,
          adBlockAllow: settings.adBlockAllow.filter((item) => item !== host),
        }
        adBlockAllowSet = new Set(settings.adBlockAllow)
        writeSettings(settingsPath, settings)
        publish()
        return
      }
      case 'clear-data':
        await Promise.all(
          (await savedPartitions()).map(async (partition) => {
            const own = session.fromPartition(partition)
            tabs.siteCerts.forgetSession(own)
            await own.clearData()
            await tabs.revokeSessionCertificates(own)
          }),
        )
        if (extensions) await extensions.restartWorkers()
        permissions.forgetAll()
        tabs.forgetPast()
        history.clear()
        return
      case 'answer-permission':
        await permissions.answer(command.id, command.answer)
        return
      case 'share': {
        const page = permissions.sharingWith(command.id)
        const streams = await streamsOf(command.choice, (tab) => tabs.openedPage(tab))
        // The page may have left while the person was choosing.
        if (!page || !streams || permissions.sharingWith(command.id) !== page) return
        give(page, streams, () => {
          permissions.share(command.id)
        })
        return
      }
      case 'forget-permission':
        permissions.forget(command.rule)
        return
      case 'toggle-panel':
        showPanel(!panelOpen)
        return
      case 'ask-size':
        ask.setHeight(command.height)
        return
      case 'hud-size':
        hud.setSize(command.height, command.width)
        return
      case 'hud-compact':
        if (settings.hudCompact === command.compact) return
        settings = parseSettings({ ...settings, hudCompact: command.compact }, settings)
        try {
          writeSettings(settingsPath, settings)
        } catch (error) {
          console.error('Could not save HUD mode:', error)
        }
        publish()
        return
      case 'hud-drag':
        hud.dragBy(command.dx, command.dy)
        return
      case 'hud-drop':
        hud.dropToCorner((corner) => {
          if (settings.hudCorner === corner) return
          settings = parseSettings({ ...settings, hudCorner: corner }, settings)
          try {
            writeSettings(settingsPath, settings)
          } catch (error) {
            console.error('Could not save HUD corner:', error)
          }
        }, command.instant === true)
        return
      case 'hud-drag-cancel':
        hud.cancelDrag(command.instant === true)
        return
      case 'update-size':
        news.setHeight(command.height)
        return
      case 'check-updates':
        await updates.check()
        return
      case 'install-update':
        updates.install()
        return
      case 'put-away-update':
        updates.putAway()
        return
      case 'dismiss-clock-warning':
        setClockWarning(null)
        return
      case 'open-release':
        if (!('version' in updates.state)) return
        // Reading about a version that is ready must not take its button away.
        if (updates.state.step === 'by-hand') updates.putAway()
        leaveSettings()
        tabs.open(`${RELEASES}/tag/v${updates.state.version}`)
        return
      case 'write-to-support':
        await writeToSupport()
        return
      case 'pause-agent':
        if (!command.paused) tools.giveBack(command.id)
        agents.get(command.id)?.setPaused(command.paused)
        return
      case 'release-tabs':
        for (const id of tabs.ownedBy(command.agentId)) tools.release(id)
        agents.get(command.agentId)?.setPaused(false)
        return
      case 'answer-login':
        await desk.answer(command.id, command.answer)
        if (desk.draft) {
          beforeDraft = settingsTab
          showSettings({ section: 'accounts', active: true })
        }
        return
      case 'save-login':
        // The form came up by itself for an agent, so it also goes away by itself.
        if (desk.draft) {
          await desk.save(command.form, command.allowAgent)
          showSettings(beforeDraft)
        } else await desk.save(command.form, false)
        return
      case 'drop-login-draft':
        if (desk.draft) {
          desk.dropDraft()
          showSettings(beforeDraft)
        }
        return
      case 'save-site':
        await vault.saveSite(command.site, command.address)
        publish()
        return
      case 'remove-login': {
        await vault.remove(command.id)
        tabs.closeAccount(command.id)
        const own = session.fromPartition(partitionOf(command.id))
        tabs.siteCerts.forgetSession(own)
        tabs.certificates.forgetSession(own)
        extensions?.forgetSession(own)
        await own.clearData()
        publish()
        return
      }
      case 'revoke-login':
        await desk.revoke(command.id, command.agent)
        publish()
        return
      case 'open-login': {
        const login = vault.list().find(({ id }) => id === command.id)
        if (!login) return
        leaveSettings()
        tabs.open(login.origin, login)
        return
      }
      case 'resolve-agent': {
        const agent = agents.get(command.id)
        tools.giveBack(command.id)
        agent?.setPaused(false)
        agent?.resolveNeed()
        return
      }
      default: {
        const settingsSection =
          command.type === 'navigate' ? settingsSectionOf(command.input) : null
        if (LEAVE_SETTINGS.includes(command.type)) {
          const closedMenu = menuOpen !== null
          const closedOthers = dismissToolbarPopovers('menu')
          closeMenu(settingsSection === null)
          if (!closedMenu && closedOthers) publish()
        } else if (command.type === 'devtools' || command.type === 'print') {
          if (detachMenu()) publish()
        }
        if (command.type === 'navigate') {
          if (settingsSection) {
            showSettings({ section: settingsSection, active: true })
            return
          }
          // The page behind the settings is not the one the person means to replace.
          if (settingsTab?.active) tabs.run({ type: 'new-tab' })
        }
        if (LEAVE_SETTINGS.includes(command.type)) leaveSettings()
        // Going back, reloading or zooming is for the page on screen, not for one behind.
        else if (settingsTab?.active && !WHILE_SETTINGS.includes(command.type)) return
        tabs.run(command)
        // Nothing to reopen or to go to: the settings do not leave the window without a tab.
        if (tabs.isEmpty && settingsTab?.active === false) tabs.open()
      }
    }
  }

  const showMenu = (): void => {
    installMenu({
      run: (command) => {
        run(command).catch((error: unknown) => {
          console.error(`${command.type} failed:`, error)
        })
      },
      closeTab: () => {
        void run({ type: 'close-active-tab' })
      },
      focusAddress: () => {
        if (dismissToolbarPopovers()) publish()
        ui.focus()
        ui.send('focus-address')
      },
      showBookmarksBar: settings.showBookmarksBar,
    })
  }

  const fromUi = (event: IpcMainInvokeEvent): void => {
    if (
      !screens.has(event.sender) ||
      event.senderFrame === null ||
      event.senderFrame !== event.sender.mainFrame
    ) {
      throw new Error('Only the browser UI may call this')
    }
  }
  ipcMain.handle('get-state', (event) => {
    fromUi(event)
    return state()
  })
  ipcMain.handle('preview', async (event, tab: number) => {
    fromUi(event)
    const picture = await tabs.contentsOf(tab)?.capturePage()
    if (!picture || picture.isEmpty()) return ''
    const small = picture.resize({ width: 592, quality: 'good' })
    return `data:image/jpeg;base64,${small.toJPEG(70).toString('base64')}`
  })
  ipcMain.handle('icon', (event, tab: number) => {
    fromUi(event)
    return tabs.icons.imageOf(tab)
  })
  ipcMain.handle('history', (event, text: string, by: VisitedBy) => {
    fromUi(event)
    return history.list(text, by)
  })
  ipcMain.handle('suggest', (event, text: string) => {
    fromUi(event)
    return history.suggest(text, bookmarks.list)
  })
  ipcMain.handle('bookmarks', (event) => {
    fromUi(event)
    return bookmarks.list
  })
  ipcMain.handle('downloads', (event) => {
    fromUi(event)
    return downloads.list()
  })
  ipcMain.handle('retry-download', (event, id: unknown) => {
    fromUi(event)
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) return false
    return downloads.retry(id, (partition) => {
      const target = partition ?? PROFILE
      const own = session.fromPartition(target)
      downloads.watch(own, agentOf, target)
      return own
    })
  })
  ipcMain.handle('extensions', (event) => {
    fromUi(event)
    return extensions ? extensions.list() : []
  })
  ipcMain.handle('install-extension', (event, input: unknown) => {
    fromUi(event)
    if (!extensions) return { ok: false, error: EXTENSIONS_DISABLED_ERROR }
    return extensions.installFromStore(input)
  })
  let pickingExtension = false
  ipcMain.handle(
    'load-unpacked-extension',
    async (event, dir?: unknown): Promise<InstallExtensionResult | null> => {
      fromUi(event)
      if (!extensions) return { ok: false, error: EXTENSIONS_DISABLED_ERROR }
      if (window.isDestroyed() || pickingExtension) return null
      pickingExtension = true
      try {
        if (QUIET) {
          if (process.env['FRESTA_TEST_UNPACKED_EXT'] !== '1') return null
          if (typeof dir !== 'string' || dir.trim() === '') return null
          return await extensions.loadUnpacked(dir)
        }
        const chosen = await dialog.showOpenDialog(window, {
          properties: ['openDirectory'],
        })
        if (window.isDestroyed()) return null
        const [folderPath] = chosen.filePaths
        if (chosen.canceled || folderPath === undefined) return null
        return await extensions.loadUnpacked(folderPath)
      } finally {
        pickingExtension = false
      }
    },
  )
  ipcMain.handle('share-sources', (event) => {
    fromUi(event)
    return listSources()
  })
  ipcMain.handle('agent-apps', (event) => {
    fromUi(event)
    return agentApps.list()
  })
  ipcMain.handle('connect-agent-app', async (event, id: string) => {
    fromUi(event)
    await agentApps.connect(id)
  })
  const passwords = new PasswordViewer(vault, clipboard, (account) => isOwner(window, account))
  app.on('will-quit', (event) => {
    if (!passwords.hasCopied) return
    event.preventDefault()
    void passwords.clear().finally(() => {
      app.quit()
    })
  })
  ipcMain.handle('see-password', (event, id: string) => {
    fromUi(event)
    return passwords.see(id)
  })
  ipcMain.handle('copy-password', (event, id: string) => {
    fromUi(event)
    return passwords.copy(id)
  })
  let importingPasswords = false
  ipcMain.handle('import-passwords', async (event): Promise<ImportPasswordsResult | null> => {
    fromUi(event)
    if (window.isDestroyed() || importingPasswords) return null
    importingPasswords = true
    try {
      const chosen = await dialog.showOpenDialog(window, {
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
      await vault.ready
      if ((await systemCipher.problem()) !== null) {
        return { added: 0, skipped: 0, failed: 0, error: 'vault-locked' }
      }
      try {
        const imported = await vault.importLogins(parsed.rows)
        publish()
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
          error: locked ? 'vault-locked' : 'unreadable',
        }
      }
    } finally {
      importingPasswords = false
    }
  })
  ipcMain.handle('run', async (event, command: BrowserCommand) => {
    fromUi(event)
    await run(command, event.sender)
  })

  showMenu()

  void (devUrl ? window.loadURL(devUrl) : window.loadFile(rendererPage))
  for (const [hash, contents] of Object.entries(overPage)) {
    loadOverlay(contents, hash)
  }
  const startUrl = process.env['FRESTA_START_URL']
  const saved = savedTabs.read()
  if (startUrl === undefined && settings.startWith === 'tabs' && saved.tabs.length > 0) {
    tabs.restore(saved)
  } else tabs.open(startUrl ?? resolve(settings.homePage))
}

watchForErrors()

if (app.requestSingleInstanceLock()) {
  if (HIDDEN) app.dock?.hide()
  void app.whenReady().then(createWindow)
  // shortcut: one window per run, until multi-window needs its own state per window.
  app.on('window-all-closed', () => {
    app.quit()
  })
} else {
  app.quit()
}
