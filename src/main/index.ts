import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import SKILL from '../../skills/fresta/SKILL.md?raw'
import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  Notification,
  session,
  type BrowserWindowConstructorOptions,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron'
import { resolveAddress } from '../shared/address.ts'
import { languageFrom, type Language } from '../shared/i18n/languages.ts'
import { isAgentPrompt } from '../shared/logins.ts'
import {
  parseSettings,
  SEARCH_ENGINES,
  settingsSectionOf,
  type Settings,
} from '../shared/settings.ts'
import {
  PANEL_WIDTH,
  TAB_ROW_HEIGHT,
  type BrowserCommand,
  type BrowserState,
  type SettingsTab,
} from '../shared/types.ts'
import type { SuggestionList, VisitedBy } from '../shared/visits.ts'
import { Agents, type Agent } from './agents/agents.ts'
import { AgentApps } from './agents/apps.ts'
import { saveAgentDownloads } from './agents/downloads.ts'
import { ToolRunner } from './agents/run-tool.ts'
import { socketPathFor } from './agents/address.ts'
import { listenForAgents } from './agents/server.ts'
import { Bookmarks } from './bookmarks.ts'
import { History } from './history.ts'
import { askPlace, Cards, findPlace, HUD_PLACE, UPDATE_PLACE } from './cards.ts'
import { DropList, heightOf } from './drop-list.ts'
import { Finder } from './finder.ts'
import { language, setLanguage, texts } from './language.ts'
import { installMenu, openMenu, openTabMenu } from './menu.ts'
import { refusePasskeys } from './passkeys.ts'
import { Permissions } from './permissions.ts'
import { give, listSources, streamsOf } from './screen-share.ts'
import { SavedTabs, type PastPage } from './saved-tabs.ts'
import { readSettings, writeSettings } from './settings-file.ts'
import { watchForErrors, writeToSupport } from './support.ts'
import { partitionOf, PROFILE, Tabs } from './tabs.ts'
import { Updates } from './updates.ts'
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
  const news = new Cards(window, preload, UPDATE_PLACE)
  const hud = new Cards(window, preload, HUD_PLACE)
  let panelOpen = false
  const panelWidth = (): number => (panelOpen ? PANEL_WIDTH : 0)
  /** The card on screen only offers to save an account. */
  let isOffering = false
  const ask = new Cards(
    window,
    preload,
    askPlace(() => isOffering, panelWidth),
  )
  const find = new Cards(window, preload, findPlace(panelWidth))
  const suggestions = new DropList(window, preload)
  const accounts = new DropList(window, preload)
  /** Drawn over the page, each by the part of the interface with that name. */
  const overPage = {
    hud: hud.contents,
    update: news.contents,
    ask: ask.contents,
    find: find.contents,
    suggestions: suggestions.contents,
    fill: accounts.contents,
  }
  const screens = [ui, ...Object.values(overPage)]
  screens.forEach(lockToOwnPage)

  const settingsPath = join(app.getPath('userData'), 'settings.json')
  let settings = readSettings(settingsPath)
  setLanguage(languageOf(settings))
  let settingsTab: SettingsTab | null = null
  /** What to go back to once the form an agent asked for is dealt with. */
  let beforeDraft: SettingsTab | null = null
  let suggested: SuggestionList | null = null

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
    historyVersion: history.version,
    bookmarksVersion: bookmarks.version,
    panelOpen,
    isFullScreen: window.isFullScreen(),
    update: updates.state,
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
    savedTabs.touch()
    for (const screen of screens) {
      if (!screen.isDestroyed()) screen.send('state', state())
    }
  }
  const agents = new Agents(publish)
  const updates = new Updates(publish)
  // A test or an agent's own browser never changes what is installed by itself.
  if (!HIDDEN && !QUIET) updates.watch(() => settings.updates === 'auto')
  const tabs = new Tabs(window, resolve, publish)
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
  tabs.overlays = [news.view, hud.view, find.view, ask.view]
  const permissions = new Permissions(
    join(app.getPath('userData'), 'permissions.json'),
    (page) => tabs.contentsOf(page.id) !== undefined && !tabs.isOnScreen(page.id),
    publish,
  )
  const vault = new Vault(join(app.getPath('userData'), 'accounts'), systemCipher)
  const filler = new LoginFiller(
    vault,
    accounts,
    (page) => {
      // Agents sign in on their own tabs with `login`, which asks the person first.
      const isPersonal = tabs.ownerOf(page.id) === undefined
      const isHere = HIDDEN || window.isFocused()
      return isPersonal && isHere && vault.isOpen ? tabs.placeOf(page.id) : null
    },
    publish,
  )
  const finder = new Finder(window, find, publish)
  const closeFiller = (): void => {
    filler.close()
  }
  ui.on('focus', closeFiller)
  window.on('enter-full-screen', publish)
  window.on('leave-full-screen', publish)
  window.on('blur', closeFiller)
  window.on('resize', closeFiller)
  void vault.ready.then(() => {
    tabs.nameAccounts(vault.list())
  })

  const history = new History(join(app.getPath('userData'), 'history.json'), publish)
  const bookmarks = new Bookmarks(join(app.getPath('userData'), 'bookmarks.json'), publish)
  window.on('close', () => {
    history.save()
    savedTabs.finish()
  })
  tabs.onVisit = (tab, url, title) => {
    if (tabs.isPrivate(tab)) return
    // Some sites repeat the password in the address.
    if (!tools.holdsGiven(`${url} ${title}`)) history.add(url, title, agentOf(tab)?.name ?? null)
  }
  tabs.onTitle = (tab, url, title) => {
    if (tabs.isPrivate(tab)) return
    if (!tools.holdsGiven(title)) history.setTitle(url, title, agentOf(tab)?.name ?? null)
  }

  const agentOf = (tab: number): Agent | undefined => agents.get(tabs.ownerOf(tab) ?? null)
  const showPanel = (open: boolean): void => {
    panelOpen = open
    hud.setAllowed(!open)
    tabs.setPanelWidth(open ? PANEL_WIDTH : 0)
    find.layout()
    publish()
  }
  const notify = (agent: { name: string }, request: string, onClick: () => void): void => {
    if (QUIET) return
    const notification = new Notification({
      title: texts().status.agentNeedsYou(agent.name),
      body: request,
    })
    notification.on('click', () => {
      window.show()
      onClick()
    })
    notification.show()
  }
  // The question itself is a card above whatever page is open.
  const callPerson = (agent: { name: string }, request: string): void => {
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
  const tools = new ToolRunner(tabs, { vault, desk }, (agent, request, tab) => {
    notify(agent, request, () => {
      showPanel(true)
      if (tab !== null) void run({ type: 'select-tab', id: tab })
    })
  })
  hearTypedLogins(
    (page) => tabs.contentsOf(page) !== undefined && tools.isPersonTyping(page),
    (login, page) => {
      tools.learn(login)
      if (tabs.isPrivate(page)) return
      void vault.ready.then(() => {
        desk.offer(login)
      })
    },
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
  tabs.onSession = (own) => {
    permissions.watch(own)
    refusePasskeys(own)
    saveAgentDownloads(own, agentOf)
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
        showSettings({
          section: command.section ?? settingsTab?.section ?? 'accounts',
          active: true,
        })
        return
      case 'suggest':
        suggested = command.list
        if (command.list) suggestions.show(command.field, heightOf(command.list.items.length))
        else suggestions.hide()
        publish()
        return
      case 'open-menu':
        openMenu(window, command.x, command.y)
        return
      case 'open-tab-menu':
        openTabMenu(window, command.x, command.y, (isPrivate) => {
          void run({ type: 'new-tab', isPrivate })
        })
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
      case 'close-settings':
        if (tabs.isEmpty) window.close()
        else showSettings(null)
        return
      case 'save-settings':
        settings = parseSettings(command.settings, settings)
        writeSettings(settingsPath, settings)
        setLanguage(languageOf(settings))
        showMenu()
        desk.settle()
        publish()
        return
      case 'clear-data':
        await Promise.all(
          (await savedPartitions()).map((partition) =>
            session.fromPartition(partition).clearData(),
          ),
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
        hud.setHeight(command.height)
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
      case 'remove-login':
        await vault.remove(command.id)
        tabs.closeAccount(command.id)
        await session.fromPartition(partitionOf(command.id)).clearData()
        publish()
        return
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
        else if (settingsTab?.active && command.type !== 'close-tab') return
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
        if (settingsTab?.active) void run({ type: 'close-settings' })
        else tabs.closeActive()
      },
      focusAddress: () => {
        ui.focus()
        ui.send('focus-address')
      },
    })
  }

  const fromUi = (event: IpcMainInvokeEvent): void => {
    if (!screens.includes(event.sender)) throw new Error('Only the browser UI may call this')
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
  ipcMain.handle('run', async (event, command: BrowserCommand) => {
    fromUi(event)
    await run(command)
  })

  showMenu()

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  const page = join(__dirname, '../renderer/index.html')
  void (devUrl ? window.loadURL(devUrl) : window.loadFile(page))
  for (const [hash, contents] of Object.entries(overPage)) {
    void (devUrl ? contents.loadURL(`${devUrl}#${hash}`) : contents.loadFile(page, { hash }))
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
