import { isAbsolute, join } from 'node:path'
import SKILL from '../../skills/fresta/SKILL.md?raw'
import {
  app,
  clipboard,
  ipcMain,
  shell,
  systemPreferences,
  webContents,
  type Session,
  type WebContents,
} from 'electron'
import { decideBeforeRequest } from './ad-block.ts'
import { socketPathFor } from './agents/address.ts'
import type { Agent } from './agents/agents.ts'
import { ToolRunner } from './agents/run-tool.ts'
import { AppContext, DEFAULT_PROFILE_ID } from './app-context.ts'
import { toSiteCertificate } from './certificates.ts'
import { HIDDEN, QUIET } from './hidden.ts'
import { registerIpc, type IpcHost } from './ipc.ts'
import { refusePasskeys } from './passkeys.ts'
import { ProfileContext } from './profile-context.ts'
import { watchForErrors } from './support.ts'
import { Updates } from './updates.ts'
import { isOwner } from './vault/person-check.ts'
import { systemCipher } from './vault/system-cipher.ts'
import { WindowController } from './window-controller.ts'
import { WindowManager, type BrowserWindowManager } from './window-manager.ts'

function downloadsRoot(): string {
  const override = QUIET ? process.env['FRESTA_TEST_DOWNLOADS_DIR']?.trim() : undefined
  if (override !== undefined && override !== '' && isAbsolute(override)) return override
  return app.getPath('downloads')
}

function bindProfileHost(profile: ProfileContext, windowManager: BrowserWindowManager): void {
  profile.bindHost({
    onChange: () => {
      windowManager.publishProfile(profile.id)
    },
    getSavedSession: () => {
      const target = windowManager.focusedOrLast(profile.id)
      return target ? target.savedSession() : null
    },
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
    callPerson: (agent, request) => {
      windowManager.focusedOrLast(profile.id)?.callPerson(agent, request)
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
        profile.desk.offer(login)
      })
    },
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

  let menuWindowId: number | null = null
  const refreshMenu = (target?: WindowController | null): void => {
    const active = target ?? windowManager.focusedOrLast()
    if (!active) {
      menuWindowId = null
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

  const detachSession = (target: ProfileContext, own: Session): void => {
    sessionsOf(target).delete(own)
    target.forgetSession(own)
  }

  const windowManager: BrowserWindowManager = new WindowManager({
    createWindow: (targetProfile) =>
      new WindowController({
        profile: targetProfile,
        appContext,
        updates,
        preloadPath,
        rendererPagePath,
        devUrl,
        host: {
          onFocus: (controller) => {
            windowManager.noteFocus(controller.id)
            if (menuWindowId !== controller.id) refreshMenu(controller)
          },
          onWillClose: (controller) => {
            if (!windowManager.hasOtherOpenWindow(controller.profile.id, controller.id)) {
              controller.profile.flush({ savedSession: controller.savedSession() })
            } else {
              controller.profile.flush({ saveTabs: false })
            }
          },
          onClosed: (controller) => {
            windowManager.unregister(controller.id)
            if (menuWindowId === controller.id) refreshMenu()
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
          refreshMenu: () => {
            refreshMenu()
          },
          windowsForProfile: (profileId) => windowManager.windowsForProfile(profileId),
          byPageId: (pageId) => windowManager.byPageId(pageId),
          attachSession,
          detachSession,
          watchDownloadsSession,
        },
      }),
    onLastProfileWindowClosed: (closedProfile) => {
      closedProfile.flush({ saveTabs: false })
    },
  })
  publishAll = () => {
    windowManager.publishAll()
  }

  bindProfileHost(profile, windowManager)
  const disposeIpc = registerIpc(createIpcHost(appContext, windowManager), { ipcMain, app })

  const mainWindow = windowManager.openWindow(profile)
  const tools = new ToolRunner(
    mainWindow.tabs,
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
      const target =
        (tab !== null ? windowManager.byPageId(tab) : null) ??
        windowManager.focusedOrLast(profile.id)
      target?.notify(agent, request, () => {
        target.showPanel(true)
        if (tab !== null) void target.handleCommand({ type: 'select-tab', id: tab })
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
      if (windowManager.windowsForProfile(profile.id).length === 0) return
      tools.leave(agent)
      profile.desk.forget(agent.id)
    },
  })

  refreshMenu(mainWindow)
  mainWindow.start({ restoreSaved: true })

  app.once('quit', () => {
    disposeIpc()
    windowManager.dispose()
    appContext.dispose()
  })
}

watchForErrors()

if (app.requestSingleInstanceLock()) {
  if (HIDDEN) app.dock?.hide()
  void app.whenReady().then(startApp)
  // shortcut: one window per run, until multi-window needs its own state per window.
  app.on('window-all-closed', () => {
    app.quit()
  })
} else {
  app.quit()
}
