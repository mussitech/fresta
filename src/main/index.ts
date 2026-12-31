import { isAbsolute, join } from 'node:path'
import SKILL from '../../skills/fresta/SKILL.md?raw'
import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  screen,
  shell,
  systemPreferences,
  webContents,
  type Session,
  type WebContents,
} from 'electron'
import { extractWebUrlFromArgv, parseWebUrl } from '../shared/address.ts'
import type { BrowserCommand } from '../shared/types.ts'
import { decideBeforeRequest } from './ad-block.ts'
import { socketPathFor } from './agents/address.ts'
import type { Agent } from './agents/agents.ts'
import { ToolRunner } from './agents/run-tool.ts'
import { ProfileTabHost } from './agents/tab-host.ts'
import { AppContext, DEFAULT_PROFILE_ID } from './app-context.ts'
import { toSiteCertificate } from './certificates.ts'
import { HIDDEN, QUIET } from './hidden.ts'
import { registerIpc, type IpcHost } from './ipc.ts'
import { installMenu } from './menu.ts'
import { refusePasskeys } from './passkeys.ts'
import { ProfileContext } from './profile-context.ts'
import {
  cascadeWindowBounds,
  clampWindowBounds,
  normalBoundsOf,
  type SavedSession,
  type WindowBounds,
} from './saved-tabs.ts'
import { watchForErrors } from './support.ts'
import { createTabDragGhost, TabDragCoordinator, type TabDragWindowLike } from './tab-drag.ts'
import { Updates } from './updates.ts'
import { isOwner } from './vault/person-check.ts'
import { systemCipher } from './vault/system-cipher.ts'
import { WindowController } from './window-controller.ts'
import { WindowManager, type BrowserWindowManager } from './window-manager.ts'

const MAX_PENDING_EXTERNAL_URLS = 20
const pendingExternalUrls: string[] = []
let pendingFocusOnly = false
let handleExternalOpen: ((url: string | null) => void) | null = null

function downloadsRoot(): string {
  const override = QUIET ? process.env['FRESTA_TEST_DOWNLOADS_DIR']?.trim() : undefined
  if (override !== undefined && override !== '' && isAbsolute(override)) return override
  return app.getPath('downloads')
}

function bindProfileHost(
  profile: ProfileContext,
  windowManager: BrowserWindowManager,
  deps: {
    readonly snapshotWindows: (profileId: string) => SavedSession[] | null
    readonly syncAppBadge: () => void
    readonly onPrivateSessionEnd: (own: Session) => void
  },
): void {
  profile.bindHost({
    onChange: () => {
      windowManager.publishProfile(profile.id)
      deps.syncAppBadge()
    },
    getSavedSession: () => deps.snapshotWindows(profile.id),
    isPageBehind: (page) => {
      const owner = windowManager.byPageId(page.id)
      if (!owner || owner.profile.id !== profile.id) return false
      return owner.tabs.contentsOf(page.id) !== undefined && !owner.tabs.isOnScreen(page.id)
    },
    isViewingDownloads: () => windowManager.isViewingDownloads(profile.id),
    onHumanDownloadStart: (pageId) => {
      const owner = windowManager.byPageId(pageId)
      if (owner && owner.profile.id === profile.id) {
        owner.tabs.closeBlankDownloadTab(pageId)
      }
    },
    callPerson: (agent, request, tabId) => {
      if (QUIET || HIDDEN) return
      const owner = tabId !== undefined ? windowManager.byPageId(tabId) : null
      const scoped = owner && owner.profile.id === profile.id ? owner : null
      const target = scoped ?? windowManager.focusedOrLast(profile.id)
      target?.callPerson(agent, request)
    },
    isPersonTyping: (pageId) => {
      const owner = windowManager.byPageId(pageId)
      if (!owner || owner.profile.id !== profile.id) return false
      return owner.tabs.hasPage(pageId) && (profile.tools?.isPersonTyping(pageId) ?? true)
    },
    onTypedLogin: (login, pageId) => {
      const owner = windowManager.byPageId(pageId)
      if (!owner || owner.profile.id !== profile.id) return
      profile.tools?.learn(login)
      if (owner.tabs.isPrivate(pageId)) return
      void profile.vault.ready.then(() => {
        const current = windowManager.byPageId(pageId)
        if (!current || current.isDestroyed() || current.isClosing()) return
        if (current.profile.id !== profile.id || current.tabs.isPrivate(pageId)) return
        const target =
          current.tabs.contentsOf(pageId) !== undefined
            ? { tabId: pageId }
            : { windowId: current.id }
        profile.desk.offer(login, target)
      })
    },
    onPrivateSessionEnd: deps.onPrivateSessionEnd,
  })
}

function createIpcHost(appContext: AppContext, windowManager: BrowserWindowManager): IpcHost {
  const requireWindow = (sender: WebContents) => {
    const resolved = windowManager.resolveSender(sender)
    if (!resolved) throw new Error('Only the browser UI may call this')
    return resolved
  }

  return {
    isUiSender: (sender) => windowManager.isUiSender(sender),
    getState: (sender) => requireWindow(sender).controller.getState(),
    preview: (sender, tab) => requireWindow(sender).controller.handlePreview(tab),
    icon: (sender, tab) => requireWindow(sender).controller.handleIcon(tab),
    history: (sender, text, by) => requireWindow(sender).profile.history.list(text, by),
    suggest: (sender, text) => {
      const { profile } = requireWindow(sender)
      return profile.history.suggest(text, profile.bookmarks.list)
    },
    bookmarks: (sender) => requireWindow(sender).profile.bookmarks.list,
    downloads: (sender) => requireWindow(sender).profile.downloads.list(),
    retryDownload: (sender, id) => requireWindow(sender).controller.handleRetryDownload(id),
    extensions: (sender) => requireWindow(sender).controller.handleExtensions(),
    installExtension: (sender, input) =>
      requireWindow(sender).controller.handleInstallExtension(input),
    loadUnpackedExtension: (sender, dir) =>
      requireWindow(sender).controller.handleLoadUnpackedExtension(dir),
    shareSources: (sender) => requireWindow(sender).controller.handleShareSources(),
    agentApps: (sender) => {
      requireWindow(sender)
      return appContext.agentApps?.list() ?? []
    },
    connectAgentApp: async (sender, id) => {
      requireWindow(sender)
      await appContext.agentApps?.connect(id)
    },
    seePassword: (sender, id) => {
      const { controller, profile } = requireWindow(sender)
      return profile.passwords.see(id, controller.window)
    },
    copyPassword: (sender, id) => {
      const { controller, profile } = requireWindow(sender)
      return profile.passwords.copy(id, controller.window)
    },
    importPasswords: (sender) => requireWindow(sender).controller.handleImportPasswords(),
    run: (sender, command) => requireWindow(sender).controller.handleCommand(command, sender),
    handlePagePermission: (sender, origin, name) =>
      windowManager
        .resolvePageSender(sender)
        ?.profile.permissions.handlePagePermission(sender, origin, name) ?? null,
    handlePageLogin: (sender, senderFrame, rawArg) => {
      windowManager
        .resolvePageSender(sender)
        ?.profile.typedLogins.handlePageLogin({ sender, senderFrame }, rawArg)
    },
    handlePageLoginPassed: (sender, senderFrame) => {
      windowManager
        .resolvePageSender(sender)
        ?.profile.typedLogins.handlePageLoginPassed({ sender, senderFrame })
    },
    handleLoginField: (sender, senderFrame, raw) => {
      windowManager
        .resolvePageSender(sender)
        ?.controller.filler.handleLoginField(sender, senderFrame, raw)
    },
    handleFrameBoxResult: (sender, senderFrame, raw) => {
      windowManager
        .resolvePageSender(sender)
        ?.controller.filler.handleFrameBoxResult(sender, senderFrame, raw)
    },
    handleAncestorScroll: (sender, senderFrame) => {
      windowManager
        .resolvePageSender(sender)
        ?.controller.filler.handleAncestorScroll(sender, senderFrame)
    },
    handleFrameDismiss: (sender, senderFrame) => {
      windowManager
        .resolvePageSender(sender)
        ?.controller.filler.handleFrameDismiss(sender, senderFrame)
    },
    handleCertificateError: (page, url, error, certificate, isMainFrame) =>
      windowManager
        .resolvePageSender(page)
        ?.controller.tabs.handleCertificateError(page, url, error, certificate, isMainFrame) ??
      false,
    hasCopiedPasswords: () => appContext.hasCopiedPasswords(),
    clearCopiedPasswords: () => appContext.clearCopiedPasswords(),
  }
}

function startApp(): void {
  const userDataDir = app.getPath('userData')
  const preloadPath = join(__dirname, '../preload/index.js')
  const rendererPagePath = join(__dirname, '../renderer/index.html')
  const devUrl = process.env['ELECTRON_RENDERER_URL']

  let quitting = false
  let publishAll = (): void => undefined
  const updates = new Updates(() => {
    publishAll()
  })
  const appContext = new AppContext({
    userDataDir,
    getLocale: () => app.getLocale(),
    updates,
    connector: [process.execPath, join(__dirname, 'connector.js'), socketPathFor(userDataDir)],
    skill: SKILL,
    autoWatchUpdates: !HIDDEN && !QUIET,
  })
  appContext.agentApps?.refresh().catch((error: unknown) => {
    console.error('The skill was not updated:', error)
  })

  const profile = new ProfileContext({
    id: DEFAULT_PROFILE_ID,
    dataDir: userDataDir,
    cipher: systemCipher,
    clipboard,
    isOwner: (account, targetWindow) => {
      if (!targetWindow || targetWindow.isDestroyed()) return Promise.resolve(false)
      return isOwner(targetWindow, account)
    },
    downloadDeps: {
      agentFolder: () => join(downloadsRoot(), 'Fresta'),
      userDownloadsFolder: () => downloadsRoot(),
      openPath: (path) => shell.openPath(path),
      showItemInFolder: (path) => {
        shell.showItemInFolder(path)
      },
      writeClipboard: (text) => clipboard.writeText(text),
    },
    permissionsRuntime: {
      getAllPages: () => webContents.getAllWebContents(),
      systemAllows: async (permission) => {
        if (process.platform !== 'darwin' || HIDDEN) return true
        if (permission !== 'camera' && permission !== 'microphone') return true
        return systemPreferences.askForMediaAccess(permission)
      },
    },
  })
  appContext.registerProfile(profile)

  const watchedSessions = new WeakMap<ProfileContext, WeakSet<Session>>()
  const sessionsOf = (target: ProfileContext): WeakSet<Session> => {
    let seen = watchedSessions.get(target)
    if (!seen) {
      seen = new WeakSet<Session>()
      watchedSessions.set(target, seen)
    }
    return seen
  }

  let lastDockBadge = ''
  const syncAppBadge = (): void => {
    const waiting = appContext.profiles.reduce(
      (count, item) => count + (item.desk.askedBy === null ? 0 : 1),
      0,
    )
    const next = waiting === 0 ? '' : String(waiting)
    if (next === lastDockBadge) return
    lastDockBadge = next
    app.dock?.setBadge(next)
  }

  const snapshotProfileWindows = (profileId: string): SavedSession[] | null => {
    const open = windowManager
      .windowsForProfile(profileId)
      .filter((win) => !win.isClosing() && !win.isDestroyed())
    if (open.length === 0) return null
    return open.map((win) => win.savedSession())
  }

  const boundsForRestored = (bounds?: WindowBounds): WindowBounds | undefined => {
    if (!bounds) return undefined
    const workArea = screen.getDisplayMatching(bounds).workArea
    return clampWindowBounds(bounds, workArea)
  }

  const boundsForCascaded = (anchor: WindowController | null): WindowBounds | undefined => {
    if (!anchor || anchor.isDestroyed()) return undefined
    const parent = normalBoundsOf(anchor.window)
    if (!parent) return undefined
    const workArea = screen.getDisplayMatching(parent).workArea
    return cascadeWindowBounds(parent, workArea)
  }

  const focusWindow = (target: WindowController): void => {
    if (HIDDEN || target.isDestroyed()) return
    if (target.window.isMinimized()) target.window.restore()
    target.window.show()
    target.window.focus()
  }

  let menuWindowId: number | null = null
  const openFreshWindow = (
    targetProfile: ProfileContext,
    options?: {
      fromWindow?: WindowController
      url?: string
      isPrivate?: boolean
      reopenTab?: boolean
      userInitiated?: boolean
      background?: boolean
    },
  ): WindowController | null => {
    if (quitting || appContext.disposed || windowManager.disposed || targetProfile.disposed) {
      return null
    }
    const hadWindows = windowManager
      .windowsForProfile(targetProfile.id)
      .some((win) => !win.isClosing())
    const anchor = options?.fromWindow ?? windowManager.focusedOrLast(targetProfile.id)
    const bounds = boundsForCascaded(anchor)
    const win = windowManager.openWindow(targetProfile, {
      ...(bounds !== undefined ? { bounds } : {}),
      ...(options?.userInitiated === true ? { userInitiated: true } : {}),
      ...(options?.background === true ? { background: true } : {}),
    })
    const safeUrl =
      options?.url === 'about:blank'
        ? 'about:blank'
        : options?.url !== undefined
          ? (parseWebUrl(options.url) ?? undefined)
          : undefined
    win.start({
      restoreSaved: false,
      ...(safeUrl !== undefined ? { url: safeUrl } : {}),
      ...(options?.isPrivate === true ? { isPrivate: true } : {}),
      ...(options?.reopenTab === true ? { reopenTab: true } : {}),
    })
    if (!hadWindows) targetProfile.savedTabs.rearm()
    else windowManager.publishProfile(targetProfile.id)
    if (options?.userInitiated === true) focusWindow(win)
    if (menuWindowId === null || win.isFocused()) refreshMenu(win)
    return win
  }

  const runWithoutWindow = (command: BrowserCommand): void => {
    if (quitting || appContext.disposed || windowManager.disposed) return
    if (command.type === 'new-window') {
      openFreshWindow(profile, {
        ...(command.url !== undefined ? { url: command.url } : {}),
        userInitiated: true,
      })
      return
    }
    if (command.type === 'new-tab') {
      openFreshWindow(profile, {
        ...(command.url !== undefined ? { url: command.url } : {}),
        ...(command.isPrivate === true ? { isPrivate: true } : {}),
        userInitiated: true,
      })
      return
    }
    if (command.type === 'reopen-tab') {
      if (profile.closedHistory.size === 0) return
      openFreshWindow(profile, { reopenTab: true, userInitiated: true })
      return
    }
    if (command.type === 'open-settings' || command.type === 'check-updates') {
      const existing = windowManager.focusedOrLast(profile.id)
      const target =
        existing ?? openFreshWindow(profile, { url: 'about:blank', userInitiated: true })
      if (target) {
        target.handleCommand(command).catch((error: unknown) => {
          console.error(`${command.type} failed:`, error)
        })
      }
    }
  }

  const refreshMenu = (target?: WindowController | null): void => {
    const active = target ?? windowManager.focusedOrLast()
    if (!active) {
      menuWindowId = null
      if (process.platform === 'darwin' && !quitting && !appContext.disposed) {
        installMenu({
          run: runWithoutWindow,
          newWindow: () => {
            openFreshWindow(profile, { userInitiated: true })
          },
          closeTab: () => undefined,
          focusAddress: () => undefined,
          showBookmarksBar: profile.settings.showBookmarksBar,
          hasWindow: false,
          canReopenTab: profile.closedHistory.size > 0,
        })
      }
      return
    }
    menuWindowId = active.id
    active.showMenu()
  }

  const profileAgentOf = (target: ProfileContext, pageId: number): Agent | undefined => {
    const owner = windowManager.byPageId(pageId)
    if (!owner || owner.profile.id !== target.id) return undefined
    return target.agents.get(owner.tabs.ownerOf(pageId) ?? null)
  }

  const watchDownloadsSession = (target: ProfileContext, own: Session, partition: string): void => {
    target.downloads.watch(own, (pageId) => profileAgentOf(target, pageId), partition)
  }

  const attachSession = (
    target: ProfileContext,
    own: Session,
    partition: string,
    isPrivate: boolean,
  ): void => {
    const seen = sessionsOf(target)
    if (seen.has(own)) return
    seen.add(own)
    target.permissions.watch(own)
    refusePasskeys(own)
    watchDownloadsSession(target, own, partition)
    own.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (details, callback) => {
        let cancel = false
        try {
          const tabId = details.webContentsId
          const owner = tabId !== undefined ? windowManager.byPageId(tabId) : null
          const scoped = owner && owner.profile.id === target.id ? owner : null
          const trackedPage = tabId !== undefined ? scoped?.tabs.contentsOf(tabId) : undefined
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
            isAgentCertBlocked: (id, targetUrl) => {
              const certOwner = windowManager.byPageId(id)
              return certOwner !== null && certOwner.profile.id === target.id
                ? certOwner.tabs.isAgentCertBlocked(id, targetUrl)
                : false
            },
            adBlockEnabled: target.settings.adBlock,
            adBlockAllowlist: isPrivate
              ? target.privateAdBlock.allowlistOf(own)
              : target.adBlockAllowlist,
          })
          if (decision.action === 'block-agent-cert') {
            cancel = true
            if (decision.stageMainFrame && tabId !== undefined) {
              scoped?.tabs.blockAgentCertificate(tabId, details.url)
            }
          } else if (decision.action === 'block-ad') {
            cancel = true
            if (
              decision.creditTabId !== null &&
              trackedPage !== undefined &&
              !trackedPage.isDestroyed()
            ) {
              target.adBlock.record(decision.creditTabId)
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
          target.siteCerts.record(own, request.hostname, toSiteCertificate(request.certificate))
        }
      } finally {
        callback(-3)
      }
    })
  }

  let tabDrag: TabDragCoordinator | null = null
  const windowManager: BrowserWindowManager = new WindowManager({
    createWindow: (targetProfile, openOptions) =>
      new WindowController({
        profile: targetProfile,
        appContext,
        updates,
        preloadPath,
        rendererPagePath,
        devUrl,
        bounds: openOptions?.bounds,
        userInitiated: openOptions?.userInitiated,
        background: openOptions?.background,
        host: {
          onFocus: (controller) => {
            windowManager.noteFocus(controller.id)
            if (menuWindowId !== controller.id) refreshMenu(controller)
            if (controller.profile.desk.hasTablessPrompt) {
              windowManager.publishProfile(controller.profile.id)
            }
          },
          onWillClose: (controller) => {
            tabDrag?.onWindowClosed(controller.id)
            if (quitting) {
              controller.profile.flush({ saveTabs: false })
              return
            }
            if (!windowManager.hasOtherOpenWindow(controller.profile.id, controller.id)) {
              controller.profile.flush({ savedSession: [controller.savedSession()] })
            } else {
              controller.profile.flush({ saveTabs: false })
            }
          },
          onClosed: (controller) => {
            windowManager.unregister(controller.id)
            tabDrag?.onWindowClosed(controller.id)
            if (!quitting && windowManager.windowsForProfile(controller.profile.id).length > 0) {
              controller.profile.savedTabs.touch()
              windowManager.publishProfile(controller.profile.id)
            }
            if (menuWindowId === controller.id || windowManager.allWindows().length === 0) {
              refreshMenu()
            }
            syncAppBadge()
          },
          openNewWindow: (target, options) =>
            openFreshWindow(target, {
              ...options,
              userInitiated: true,
            }),
          focusWindow,
          transferTab: (sourceWindowId, tabId, destination) =>
            windowManager.transferTab(sourceWindowId, tabId, destination),
          isTransferring: () => windowManager.isTransferring,
          startTabDrag: (sourceWindowId, input) => tabDrag?.start(sourceWindowId, input) ?? false,
          moveTabDrag: (sourceWindowId, screenX, screenY) => {
            tabDrag?.move(sourceWindowId, screenX, screenY)
          },
          endTabDrag: (sourceWindowId, screenX, screenY) => {
            tabDrag?.end(sourceWindowId, screenX, screenY)
          },
          cancelTabDrag: (sourceWindowId) => {
            tabDrag?.cancel(sourceWindowId)
          },
          tabDragHasDockCandidate: (windowId) => tabDrag?.hasDockCandidate(windowId) ?? false,
          tabDragDropPreviewFor: (windowId) => tabDrag?.dropPreviewFor(windowId) ?? null,
          tabDragTornOffTabIdFor: (windowId) => tabDrag?.tornOffTabIdFor(windowId) ?? null,
          onTabRemovedForDrag: (windowId, tabId) => {
            tabDrag?.onTabRemoved(windowId, tabId)
          },
          publishProfile: (profileId) => {
            windowManager.publishProfile(profileId)
          },
          publishAll: () => {
            windowManager.publishAll()
          },
          syncProfileChromeHeight: (profileId) => {
            for (const win of windowManager.windowsForProfile(profileId)) {
              win.syncChromeHeight()
            }
          },
          syncAppBadge,
          refreshMenu: () => {
            refreshMenu()
          },
          windowsForProfile: (profileId) => windowManager.windowsForProfile(profileId),
          focusedOrLast: (profileId) => windowManager.focusedOrLast(profileId),
          byPageId: (pageId) => windowManager.byPageId(pageId),
          attachSession,
          watchDownloadsSession,
        },
      }),
    createWindowForTransfer: (targetProfile, source, tab, requestedBounds) => {
      if (quitting || appContext.disposed || windowManager.disposed || targetProfile.disposed) {
        return null
      }
      const bounds =
        requestedBounds !== undefined
          ? boundsForRestored(requestedBounds)
          : boundsForCascaded(source)
      const win = windowManager.openWindow(targetProfile, {
        ...(bounds !== undefined ? { bounds } : {}),
        userInitiated: true,
      })
      let adopted: boolean
      try {
        adopted = win.start({ restoreSaved: false, initialTab: tab })
      } catch (err: unknown) {
        windowManager.unregister(win.id)
        win.dispose()
        throw err
      }
      if (!adopted) {
        windowManager.unregister(win.id)
        win.dispose()
        return null
      }
      return win
    },
    onTabTransferred: (targetProfile, _source, target) => {
      targetProfile.savedTabs.touch()
      if (menuWindowId === null || target.isFocused()) refreshMenu(target)
    },
    onLastProfileWindowClosed: (closedProfile) => {
      closedProfile.flush({ saveTabs: false })
    },
  })
  publishAll = () => {
    windowManager.publishAll()
  }

  const toDragWindow = (controller: WindowController): TabDragWindowLike => ({
    id: controller.id,
    profileId: controller.profile.id,
    get tabCount() {
      return controller.tabCount
    },
    get tabs() {
      return controller.tabs.state.tabs
    },
    get isFullScreen() {
      return !controller.isDestroyed() && controller.window.isFullScreen()
    },
    isDestroyed: () => controller.isDestroyed(),
    isClosing: () => controller.isClosing(),
    isMinimized: () => !controller.isDestroyed() && controller.window.isMinimized(),
    isVisible: () => !controller.isDestroyed() && controller.window.isVisible(),
    isOnCurrentWorkspace: () => {
      if (controller.isDestroyed()) return false
      if (process.platform === 'darwin') {
        if (controller.window.isVisibleOnAllWorkspaces()) return true
        if (controller.window.isFullScreen()) return false
        if (controller.window.isHiddenInMissionControl()) return false
      }
      return true
    },
    getBounds: () => (controller.isDestroyed() ? undefined : controller.window.getBounds()),
    tabMetaOf: (tabId) => controller.tabDragMetaOf(tabId),
    publish: () => {
      controller.publish()
    },
  })

  const tabDragGhost = createTabDragGhost({
    hidden: HIDDEN,
    preloadPath,
    rendererPagePath,
    devUrl,
    createBrowserWindow: (opts) => new BrowserWindow(opts),
  })
  tabDrag = new TabDragCoordinator(
    {
      windowsInZOrder: () => windowManager.windowsInZOrder().map(toDragWindow),
      transferTab: (sourceWindowId, tabId, destination) =>
        windowManager.transferTab(sourceWindowId, tabId, destination),
      language: () => appContext.language,
      isMac: process.platform === 'darwin',
      hidden: HIDDEN,
    },
    tabDragGhost,
  )

  bindProfileHost(profile, windowManager, {
    snapshotWindows: snapshotProfileWindows,
    syncAppBadge,
    onPrivateSessionEnd: (own) => {
      sessionsOf(profile).delete(own)
    },
  })
  const disposeIpc = registerIpc(createIpcHost(appContext, windowManager), { ipcMain, app })

  const startUrl = process.env['FRESTA_START_URL']
  const savedWindows =
    startUrl === undefined && profile.settings.startWith === 'tabs'
      ? profile.savedTabs.readWindows()
      : []
  const initialEntries: { controller: WindowController; saved?: SavedSession }[] =
    savedWindows.length > 0
      ? savedWindows.map((saved) => {
          const bounds = boundsForRestored(saved.bounds)
          return {
            controller: windowManager.openWindow(profile, bounds ? { bounds } : undefined),
            saved,
          }
        })
      : [{ controller: windowManager.openWindow(profile) }]
  const [firstEntry] = initialEntries
  if (!firstEntry) throw new Error('Could not open initial browser window')
  const mainWindow = firstEntry.controller

  const tabHost = new ProfileTabHost(profile.id, windowManager, () =>
    openFreshWindow(profile, { background: true }),
  )
  const tools = new ToolRunner(
    tabHost,
    {
      vault: profile.vault,
      desk: profile.desk,
      onClockSkew: (warning) => {
        for (const win of windowManager.windowsForProfile(profile.id)) {
          win.setClockWarning(warning)
        }
      },
      isAdBlockEnabled: () => profile.settings.adBlock,
    },
    (agent, request, tab) => {
      if (QUIET || HIDDEN) return
      const owner = tab !== null ? windowManager.byPageId(tab) : null
      const scoped = owner && owner.profile.id === profile.id ? owner : null
      const target = scoped ?? windowManager.focusedOrLast(profile.id)
      target?.notify(agent, request, () => {
        target.showPanel(true)
        if (scoped && tab !== null) void target.handleCommand({ type: 'select-tab', id: tab })
      })
    },
  )
  profile.attachTools(tools)
  appContext.bindAgentSocket(profile, {
    call: (agent, tool, input) => tools.run(agent, tool, input),
    onArrive: (agent) => {
      tools.arrive(agent)
    },
    onLeave: (agent) => {
      if (windowManager.windowsForProfile(profile.id).length > 0) {
        tools.leave(agent)
      }
      profile.desk.forget(agent.id)
      syncAppBadge()
    },
  })

  refreshMenu(mainWindow)
  for (const entry of initialEntries) {
    if (entry.saved !== undefined) {
      entry.controller.start({ savedSession: entry.saved })
    } else {
      entry.controller.start({
        restoreSaved: false,
        ...(startUrl !== undefined ? { url: startUrl } : {}),
      })
    }
  }

  const onBeforeQuit = (): void => {
    if (quitting) return
    quitting = true
    for (const registered of appContext.profiles) {
      const snapshot = snapshotProfileWindows(registered.id)
      if (snapshot !== null) {
        registered.flush({ savedSession: snapshot })
      } else {
        registered.flush({ saveTabs: false })
      }
    }
  }
  app.on('before-quit', onBeforeQuit)

  const onActivate = (): void => {
    if (quitting || appContext.disposed || windowManager.disposed) return
    if (windowManager.allWindows().length === 0) {
      openFreshWindow(profile, { userInitiated: true })
    }
  }
  app.on('activate', onActivate)

  handleExternalOpen = (url) => {
    if (quitting || appContext.disposed || windowManager.disposed) return
    const target = windowManager.focusedOrLast(profile.id)
    if (target) {
      focusWindow(target)
      if (url !== null) {
        target.handleCommand({ type: 'new-tab', url }).catch((error: unknown) => {
          console.error('Could not open external URL:', error)
        })
      }
      return
    }
    openFreshWindow(profile, {
      ...(url !== null ? { url } : {}),
      userInitiated: true,
    })
  }
  for (const queuedUrl of pendingExternalUrls.splice(0)) {
    handleExternalOpen(queuedUrl)
  }
  if (pendingFocusOnly) {
    pendingFocusOnly = false
    handleExternalOpen(null)
  }

  app.once('quit', () => {
    quitting = true
    handleExternalOpen = null
    app.off('before-quit', onBeforeQuit)
    app.off('activate', onActivate)
    if (lastDockBadge !== '') {
      lastDockBadge = ''
      app.dock?.setBadge('')
    }
    disposeIpc()
    tabDrag.dispose()
    windowManager.dispose()
    appContext.dispose()
  })
}

watchForErrors()

if (app.requestSingleInstanceLock()) {
  if (HIDDEN) app.dock?.hide()
  app.on('open-url', (event, rawUrl) => {
    event.preventDefault()
    const url = parseWebUrl(rawUrl)
    if (url === null) return
    if (handleExternalOpen) {
      handleExternalOpen(url)
    } else if (pendingExternalUrls.length < MAX_PENDING_EXTERNAL_URLS) {
      pendingExternalUrls.push(url)
    }
  })
  app.on('second-instance', (_event, argv) => {
    const url = extractWebUrlFromArgv(argv)
    if (handleExternalOpen) {
      handleExternalOpen(url)
    } else if (url !== null && pendingExternalUrls.length < MAX_PENDING_EXTERNAL_URLS) {
      pendingExternalUrls.push(url)
    } else if (url === null) {
      pendingFocusOnly = true
    }
  })
  void app.whenReady().then(startApp)
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' || HIDDEN) app.quit()
  })
} else {
  app.quit()
}
