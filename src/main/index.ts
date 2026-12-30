import { constants, open, readdir, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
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
  type Rectangle,
  type WebContents,
} from 'electron'
import { isLocalHost, resolveAddress } from '../shared/address.ts'
import { languageFrom, type Language } from '../shared/i18n/languages.ts'
import { isAgentPrompt } from '../shared/logins.ts'
import {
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
  type BrowserCommand,
  type BrowserState,
  type ClockWarning,
  type ImportPasswordsResult,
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
import { Downloads } from './downloads.ts'
import { History } from './history.ts'
import {
  askPlace,
  Cards,
  findPlace,
  hudArea,
  hudPlace,
  securityPlace,
  updatePlace,
} from './cards.ts'
import { DropList, heightOf } from './drop-list.ts'
import { Finder } from './finder.ts'
import { language, setLanguage, texts } from './language.ts'
import { installMenu, openMenu, openTabContextMenu, openTabMenu } from './menu.ts'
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
/** The tabs are the title bar. Outside macOS the system draws its buttons at their end. */
const FRAME: BrowserWindowConstructorOptions =
  process.platform === 'darwin'
    ? { titleBarStyle: 'hiddenInset' }
    : {
        titleBarStyle: 'hidden',
        titleBarOverlay: { color: BACKGROUND, symbolColor: '#ececf0', height: TAB_ROW_HEIGHT },
      }

interface OpenSiteInfo {
  tabId: number
  page: WebContents
  anchor: Rectangle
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
  let hudCard: Cards | null = null
  let findCard: Cards | null = null
  const news = new Cards(
    window,
    preload,
    updatePlace((size) => hudCard?.dockedBounds(size) ?? null),
  )
  const hud = new Cards(
    window,
    preload,
    hudPlace(
      () => settings.hudCorner,
      panelWidth,
      () => findCard?.visibleHeight ?? 0,
    ),
    hudArea(panelWidth),
  )
  hudCard = hud
  /** The card on screen only offers to save an account. */
  let isOffering = false
  const ask = new Cards(
    window,
    preload,
    askPlace(() => isOffering, panelWidth),
  )
  const find = new Cards(window, preload, findPlace(panelWidth))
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
  const suggestions = new DropList(window, preload)
  const accounts = new DropList(window, preload)
  /** Drawn over the page, each by the part of the interface with that name. */
  const overPage = {
    hud: hud.contents,
    update: news.contents,
    ask: ask.contents,
    find: find.contents,
    security: securityCard.contents,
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
    historyVersion: history.version,
    bookmarksVersion: bookmarks.version,
    downloadsVersion: downloads.version,
    downloadsSummary: downloads.summary(),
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
    detachSiteInfo()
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
  tabs.overlays = [news.view, hud.view, find.view, ask.view, securityCard.view]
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
  const onSiteInfoKey = (event: { preventDefault: () => void }, input: Input): void => {
    if (
      !siteInfoOpen ||
      (input.type !== 'keyDown' && input.type !== 'rawKeyDown') ||
      input.key !== 'Escape'
    ) {
      return
    }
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
  const openSiteInfo = (tabId: number, page: WebContents, anchor: Rectangle): void => {
    if (window.isDestroyed()) return
    detachSiteInfo()
    siteInfoOpen = { tabId, page, anchor }
    page.on('did-navigate', closeSiteInfo)
    page.on('focus', closeSiteInfo)
    page.on('before-input-event', onSiteInfoKey)
    window.contentView.addChildView(securityCard.view)
    securityCard.setAllowed(true)
    publish()
  }
  ui.on('before-input-event', onSiteInfoKey)
  securityCard.contents.on('before-input-event', onSiteInfoKey)
  const closeMainFiller = (): void => {
    filler.closeWhere((page) => page.isDestroyed() || tabs.windowOf(page.id) === window)
  }
  const closePopovers = (): void => {
    closeMainFiller()
    closeSiteInfo()
  }
  ui.on('focus', closeMainFiller)
  window.on('enter-full-screen', publish)
  window.on('leave-full-screen', publish)
  window.on('blur', closePopovers)
  window.on('resize', closePopovers)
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
  const downloads = new Downloads(join(app.getPath('userData'), 'downloads.json'), publish, {
    agentFolder: () => join(app.getPath('downloads'), 'Fresta'),
    openPath: (path) => shell.openPath(path),
    showItemInFolder: (path) => {
      shell.showItemInFolder(path)
    },
    writeClipboard: (text) => clipboard.writeText(text),
  })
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
    detachSiteInfo()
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
    { vault, desk, onClockSkew: setClockWarning },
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
  tabs.onSession = (own, partition) => {
    const isPrivate = tabs.isPrivateSession(own)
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
  const run = async (command: BrowserCommand): Promise<void> => {
    switch (command.type) {
      case 'open-settings':
        filler.close()
        showSettings({
          section: command.section ?? settingsTab?.section ?? 'accounts',
          active: true,
        })
        if (!HIDDEN && !window.isFocused()) {
          window.show()
          window.focus()
        }
        return
      case 'suggest':
        if (command.list) detachSiteInfo()
        suggested = command.list
        if (command.list) suggestions.show(command.field, heightOf(command.list.items.length))
        else suggestions.hide()
        publish()
        return
      case 'open-menu':
        closeSiteInfo()
        openMenu(window, command.x, command.y)
        return
      case 'open-tab-menu':
        closeSiteInfo()
        openTabMenu(window, command.x, command.y, (isPrivate) => {
          void run({ type: 'new-tab', isPrivate })
        })
        return
      case 'open-tab-context-menu': {
        closeSiteInfo()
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
        const activeId = tabs.activeId
        if (
          activeId === null ||
          settingsTab?.active ||
          (siteInfoOpen !== null && siteInfoOpen.tabId === activeId)
        ) {
          closeSiteInfo()
          return
        }
        const page = tabs.contentsOf(activeId)
        if (
          !page ||
          page.isDestroyed() ||
          tabs.siteInfoFor(activeId) === null ||
          ![command.x, command.y, command.width, command.height].every(Number.isFinite)
        ) {
          closeSiteInfo()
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
        const tab = tabs.activeId === null ? undefined : tabs.stateOf(tabs.activeId)
        if (!tab || settingsTab?.active) return
        bookmarks.toggle({ url: tab.url, title: tab.title, icon: tabs.icons.keptOf(tab.id) })
        return
      }
      case 'rename-bookmark':
        bookmarks.rename(command.url, command.title)
        return
      case 'remove-bookmark':
        bookmarks.remove(command.url)
        return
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
      case 'retry-download':
        downloads.retry(command.id, (partition) => {
          const target = partition ?? PROFILE
          const own = session.fromPartition(target)
          downloads.watch(own, agentOf, target)
          return own
        })
        return
      case 'remove-download':
        downloads.remove(command.id)
        return
      case 'clear-downloads':
        downloads.clearFinished()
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
          },
          settings,
        )
        // Preserve main's authoritative allowlist and HUD state so Preferences edits cannot clobber them.
        settings = { ...parsed, adBlockAllow: settings.adBlockAllow }
        writeSettings(settingsPath, settings)
        setLanguage(languageOf(settings))
        hud.layout()
        showMenu()
        desk.settle()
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
      default:
        if (command.type === 'navigate') {
          const section = settingsSectionOf(command.input)
          if (section) {
            showSettings({ section, active: true })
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
        closeSiteInfo()
        ui.focus()
        ui.send('focus-address')
      },
    })
  }

  const fromUi = (event: IpcMainInvokeEvent): void => {
    if (!screens.has(event.sender)) throw new Error('Only the browser UI may call this')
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
    await run(command)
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
