import { rmSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import SKILL from '../../skills/fresta/SKILL.md?raw'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  Notification,
  screen,
  session,
  shell,
  systemPreferences,
  webContents,
  type Session,
  type WebContents,
} from 'electron'
import { extractWebUrlFromArgv, parseWebUrl } from '../shared/address.ts'
import { questionOf } from '../shared/permissions.ts'
import {
  DEFAULT_PROFILE_COLOR,
  DEFAULT_PROFILE_ID,
  DEFAULT_PROFILE_NAME,
  isValidProfileId,
  MAX_PROFILE_AVATAR_BYTES,
  MAX_PROFILE_AVATAR_DIMENSION,
  partitionDirName,
  type ProfileColor,
  type ProfileSummary,
} from '../shared/profiles.ts'
import { parseRoutingRequest } from '../shared/agent-routing.ts'
import { profileClosed } from '../shared/tools.ts'
import type { BrowserCommand } from '../shared/types.ts'
import { decideBeforeRequest } from './ad-block.ts'
import {
  AgentAttention,
  collectWaitingAgentTargets,
  requestsOf,
  type AttentionPrompt,
  type FocusTargetOptions,
} from './agent-attention.ts'
import { socketPathFor } from './agents/address.ts'
import { authorOf, type Author } from './download-starts.ts'
import { ToolRunner } from './agents/run-tool.ts'
import { ProfileTabHost } from './agents/tab-host.ts'
import { AppContext } from './app-context.ts'
import { certOriginOf, toSiteCertificate } from './certificates.ts'
import { turnOffCoreDumps } from './core-dumps.ts'
import { codeOf } from './error-code.ts'
import { HIDDEN, isFromPerson, QUIET } from './hidden.ts'
import { registerIpc, type IpcHost } from './ipc.ts'
import { texts } from './language.ts'
import { LegacyCopies } from './legacy-copies.ts'
import {
  isLoadedAhead,
  isToLocalNetwork,
  localNetworkVerdict,
  OwnRequests,
  RefusedReaches,
} from './local-network.ts'
import { installMenu } from './menu.ts'
import { watchResponseHeaders } from './passkeys.ts'
import { ProfileContext } from './profile-context.ts'
import {
  isValidPngBuffer,
  isValidWebpBuffer,
  MAX_AVATAR_INPUT_DIMENSION,
  ProfileManager,
  savedPartitionsForProfile,
} from './profiles.ts'
import { ProjectRules } from './project-rules.ts'
import { readProfileRules } from './profile-rules.ts'
import { routeOffThread } from './route-thread.ts'
import { readProfileSettings } from './settings-file.ts'
import {
  cascadeWindowBounds,
  clampWindowBounds,
  normalBoundsOf,
  type SavedSession,
  type WindowBounds,
} from './saved-tabs.ts'
import { isSandboxOff, refuseToRun } from './sandbox.ts'
import { watchForErrors } from './support.ts'
import { createTabDragGhost, TabDragCoordinator, type TabDragWindowLike } from './tab-drag.ts'
import { Updates } from './updates.ts'
import { isOwner } from './vault/person-check.ts'
import { systemCipher } from './vault/system-cipher.ts'
import { WindowController } from './window-controller.ts'
import { WindowManager, type BrowserWindowManager } from './window-manager.ts'

const MAX_PENDING_EXTERNAL_URLS = 20
/** What came from outside before the browser was ready for it. */
const pendingExternalUrls: { url: string; toFront: boolean }[] = []
let pendingFocusOnly = false
/** Opens what came from outside. `toFront` is whether the person asked, and may be shown it. */
let handleExternalOpen: ((url: string | null, toFront: boolean) => void) | null = null
let isProfileTransitioning = (): boolean => false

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
    readonly syncAttention: () => void
    readonly onPrivateSessionEnd: (own: Session) => void
  },
): void {
  profile.bindHost({
    onChange: () => {
      windowManager.publishProfile(profile.id)
      deps.syncAppBadge()
      deps.syncAttention()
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
    callPerson: () => {
      deps.syncAttention()
    },
    canAsk: () => !HIDDEN,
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

function createIpcHost(
  appContext: AppContext,
  windowManager: BrowserWindowManager,
  projectRules: ProjectRules,
  setTabCenters: (windowId: number, centers: unknown) => void,
): IpcHost {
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
    run: (sender, command) => {
      const { controller } = requireWindow(sender)
      if (command.type !== 'tab-strip-layout') return controller.handleCommand(command, sender)
      setTabCenters(controller.id, command.centers)
      return Promise.resolve()
    },
    agentRouting: (sender, raw) => {
      requireWindow(sender)
      const request = parseRoutingRequest(raw)
      if (!request) throw new Error('Invalid routing request')
      return (
        appContext.agentRouter?.handle(request) ?? Promise.resolve({ ok: false, error: 'gone' })
      )
    },
    projectRules: (sender, request) => {
      const { controller } = requireWindow(sender)
      return projectRules.handle(request, () => pickProjectFolders(controller.window))
    },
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

/** The system's own picker; a quiet Fresta opens none. */
async function pickProjectFolders(window: BrowserWindow): Promise<string[]> {
  if (QUIET) return []
  const chosen = await dialog.showOpenDialog(window, {
    properties: ['openDirectory', 'multiSelections', 'createDirectory'],
  })
  return chosen.canceled ? [] : chosen.filePaths
}

function sanitizeProfileAvatar(bytes: Buffer, format: 'png' | 'webp'): Buffer {
  const validHeader =
    format === 'webp'
      ? isValidWebpBuffer(bytes, MAX_AVATAR_INPUT_DIMENSION)
      : isValidPngBuffer(bytes, MAX_AVATAR_INPUT_DIMENSION)
  if (!validHeader) {
    throw new Error('Invalid profile avatar')
  }
  const image = nativeImage.createFromBuffer(bytes)
  if (image.isEmpty()) {
    throw new Error('Invalid profile avatar')
  }
  const { width, height } = image.getSize()
  if (
    width <= 0 ||
    height <= 0 ||
    width > MAX_AVATAR_INPUT_DIMENSION ||
    height > MAX_AVATAR_INPUT_DIMENSION
  ) {
    throw new Error('Invalid profile avatar')
  }
  let sized = image
  if (width > MAX_PROFILE_AVATAR_DIMENSION || height > MAX_PROFILE_AVATAR_DIMENSION) {
    sized =
      width >= height
        ? image.resize({ width: MAX_PROFILE_AVATAR_DIMENSION, quality: 'best' })
        : image.resize({ height: MAX_PROFILE_AVATAR_DIMENSION, quality: 'best' })
  }
  const png = sized.toPNG()
  if (png.byteLength === 0 || png.byteLength > MAX_PROFILE_AVATAR_BYTES) {
    throw new Error('Profile avatar exceeds maximum size')
  }
  if (!isValidPngBuffer(png, MAX_PROFILE_AVATAR_DIMENSION)) {
    throw new Error('Invalid profile avatar')
  }
  return png
}

function startApp(): void {
  const userDataDir = app.getPath('userData')
  // Boot ProfileManager first: flushes pendingDelete[] and completes atomic v1.0.3 migration
  // into `<userDataDir>/profiles/default/` before any ProfileContext or Electron Session opens.
  const profileManager = new ProfileManager(userDataDir, { sanitizeAvatar: sanitizeProfileAvatar })
  // Before the default profile's stores open, so that it sees their files as they will load them.
  const legacyCopies = new LegacyCopies(userDataDir, profileManager.dataDirOf(DEFAULT_PROFILE_ID), {
    migratedNow: profileManager.migratedNow,
  })
  const preloadPath = join(__dirname, '../preload/index.js')
  const rendererPagePath = join(__dirname, '../renderer/index.html')
  const devUrl = process.env['ELECTRON_RENDERER_URL']

  let quitting = false
  let publishAll = (): void => undefined
  let syncAttention = (): void => undefined
  const deletingProfiles = new Set<string>()
  isProfileTransitioning = () => deletingProfiles.size > 0
  let lastFocusedProfileId: string = DEFAULT_PROFILE_ID
  const isShuttingDown = (): boolean => quitting || appContext.disposed || windowManager.disposed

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

  // Each profile's files apart, so that the agents of one do not get another's.
  const agentFolderOf = (profileId: string): string =>
    join(downloadsRoot(), profileId === DEFAULT_PROFILE_ID ? 'Fresta' : `Fresta-${profileId}`)
  /** Every download folder in use. */
  const downloadFolders = (): string[] => [
    downloadsRoot(),
    agentFolderOf(DEFAULT_PROFILE_ID),
    ...profileManager.list().map((each) => agentFolderOf(each.id)),
  ]

  const createProfileContext = (profileId: string): ProfileContext =>
    new ProfileContext({
      id: profileId,
      dataDir: profileManager.dataDirOf(profileId),
      cipher: systemCipher,
      clipboard,
      agentList: appContext.agentList,
      ...(profileId === DEFAULT_PROFILE_ID && { oldCopies: legacyCopies }),
      isOwner: (account, targetWindow) => {
        if (!targetWindow || targetWindow.isDestroyed()) return Promise.resolve(false)
        return isOwner(targetWindow, account)
      },
      downloadDeps: {
        agentFolder: () => agentFolderOf(profileId),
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

  const profile = createProfileContext(DEFAULT_PROFILE_ID)
  appContext.registerProfile(profile)
  profileManager.touchLastUsed(DEFAULT_PROFILE_ID)

  // One list for every profile; the profile functions it calls are made further down.
  const projectRules = new ProjectRules({
    userDataDir,
    profiles: () => profileManager.list().map((each) => each.id),
    dataDirOf: (id) => profileManager.dataDirOf(id),
    isDeleting: (id) => deletingProfiles.has(id),
    downloadFolders,
    // Reading three settings opens no profile.
    accessOf: (id) => {
      const open = appContext.getProfile(id)
      const { agentAccounts, agentUploads, agentDownloads } =
        open && !open.disposed
          ? open.settings
          : readProfileSettings(join(profileManager.dataDirOf(id), 'settings.json'))
      return { agentAccounts, agentUploads, agentDownloads }
    },
    setAccess: (id, access) => {
      const found = ensureProfileContext(id)
      if (found === null) throw new Error('The profile cannot be opened')
      found.savePreferences({ ...found.settings, ...access })
      publishAll()
    },
    onChange: () => {
      publishAll()
      void appContext.agentRouter?.rulesChanged()
    },
  })

  const watchedSessions = new WeakMap<ProfileContext, WeakSet<Session>>()
  const sessionsOf = (target: ProfileContext): WeakSet<Session> => {
    let seen = watchedSessions.get(target)
    if (!seen) {
      seen = new WeakSet<Session>()
      watchedSessions.set(target, seen)
    }
    return seen
  }

  const refusedReaches = new WeakMap<ProfileContext, RefusedReaches>()
  const refusedOf = (target: ProfileContext): RefusedReaches => {
    const refused = refusedReaches.get(target) ?? new RefusedReaches()
    refusedReaches.set(target, refused)
    return refused
  }

  /** What runs the tools of a profile's agents: made with the profile, and disposed with it. */
  const attachTools = (target: ProfileContext): void => {
    // Another profile than Default opens with its saved tabs, which a fresh window would write over.
    const tabHost = new ProfileTabHost(target.id, windowManager, () =>
      target.id === DEFAULT_PROFILE_ID
        ? openFreshWindow(target, { background: true })
        : openProfileWindows(target, { background: true }),
    )
    const tools = new ToolRunner(
      tabHost,
      {
        vault: target.vault,
        desk: target.desk,
        approvedFolder: join(target.dataDir, 'approved-files'),
        dataFolder: userDataDir,
        showFile: (path) => {
          shell.showItemInFolder(path)
        },
        onClockSkew: (warning) => {
          for (const win of windowManager.windowsForProfile(target.id)) {
            win.setClockWarning(warning)
          }
        },
        isAdBlockEnabled: () => target.settings.adBlock,
      },
      () => {
        syncAttention()
      },
    )
    target.attachTools(tools)
  }

  /** The requests of the agents of a profile that wait for the person. */
  const waitingTargetsOf = (target: ProfileContext) => {
    const currentTexts = texts()
    return collectWaitingAgentTargets({
      profileId: target.id,
      agents: target.agents.all(),
      loginPrompts: target.desk.pendingAgentPrompts(),
      permissionEntries: target.permissions.pendingEntries().map((entry) => ({
        id: entry.id,
        pageId: entry.page.id,
        body: questionOf(entry.permissions, currentTexts, entry.origin),
      })),
      windows: windowManager.windowsForProfile(target.id),
      byPageId: (pageId) => windowManager.byPageId(pageId),
      fallbackWindow: () => windowManager.focusedOrLast(target.id),
    })
  }

  /**
   * How many agents of a profile wait for the person. A request counts with no window to show it
   * in; a site's question is on a tab, so it comes with its window.
   */
  const waitingAgentsOf = (target: ProfileContext): number => {
    const requests = requestsOf(waitingTargetsOf(target))
    return target.agents
      .all()
      .filter(
        ({ id, connected, needs }) =>
          connected && (needs !== null || target.desk.isWaiting(id) || requests.has(id)),
      ).length
  }

  let lastDockBadge = ''
  const syncAppBadge = (): void => {
    // The agents that wait, whatever for: ask_human, an account or a file, a site's question.
    const waiting = appContext.profiles.reduce(
      (count, item) =>
        item.disposed || deletingProfiles.has(item.id) ? count : count + waitingAgentsOf(item),
      0,
    )
    const unrouted = appContext.agentRouter?.waiting.filter((card) => card.asking).length ?? 0
    const total = waiting + unrouted
    const next = total === 0 ? '' : String(total)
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
    if (HIDDEN || QUIET || target.isDestroyed() || target.isClosing()) return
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
    if (
      quitting ||
      appContext.disposed ||
      windowManager.disposed ||
      targetProfile.disposed ||
      deletingProfiles.has(targetProfile.id)
    ) {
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
    profileManager.touchLastUsed(targetProfile.id)
    if (!hadWindows) targetProfile.savedTabs.rearm()
    windowManager.publishAll()
    if (options?.userInitiated === true) focusWindow(win)
    if (menuWindowId === null || win.isFocused() || options?.userInitiated === true) {
      refreshMenu(win)
    }
    return win
  }

  const openWindowCountOf = (profileId: string): number =>
    windowManager
      .windowsForProfile(profileId)
      .filter((win) => !win.isClosing() && !win.isDestroyed()).length

  const listProfiles = (): ProfileSummary[] => profileManager.list(openWindowCountOf)

  const getProfileSummary = (profileId: string): ProfileSummary =>
    profileManager.summaryOf(profileId, openWindowCountOf(profileId)) ?? {
      id: profileId,
      name: profileId === DEFAULT_PROFILE_ID ? DEFAULT_PROFILE_NAME : profileId,
      color: DEFAULT_PROFILE_COLOR,
      isDefault: profileId === DEFAULT_PROFILE_ID,
      openWindows: openWindowCountOf(profileId),
      createdAt: 0,
      lastUsedAt: 0,
    }

  /** Lazily creates and registers a non-default `ProfileContext`; no agent reaches it yet. */
  const ensureProfileContext = (profileId: string): ProfileContext | null => {
    if (quitting || appContext.disposed || windowManager.disposed) return null
    if (!isValidProfileId(profileId) || !profileManager.has(profileId)) return null
    if (deletingProfiles.has(profileId)) return null
    const existing = appContext.getProfile(profileId)
    if (existing && !existing.disposed) return existing
    const created = createProfileContext(profileId)
    appContext.registerProfile(created)
    void created.settleAccounts().then(() => {
      publishAll()
    })
    bindProfileHost(created, windowManager, {
      snapshotWindows: snapshotProfileWindows,
      syncAppBadge,
      syncAttention: () => {
        syncAttention()
      },
      onPrivateSessionEnd: (own) => {
        sessionsOf(created).delete(own)
      },
    })
    attachTools(created)
    return created
  }

  const openProfileWindows = (
    targetProfile: ProfileContext,
    options?: { userInitiated?: boolean; background?: boolean },
  ): WindowController | null => {
    if (
      quitting ||
      appContext.disposed ||
      windowManager.disposed ||
      targetProfile.disposed ||
      deletingProfiles.has(targetProfile.id)
    ) {
      return null
    }
    const savedWindows =
      targetProfile.settings.startWith === 'tabs' ? targetProfile.savedTabs.readWindows() : []
    if (savedWindows.length === 0) {
      return openFreshWindow(targetProfile, {
        ...(options?.userInitiated === true ? { userInitiated: true } : {}),
        ...(options?.background === true ? { background: true } : {}),
      })
    }
    const hadWindows = windowManager
      .windowsForProfile(targetProfile.id)
      .some((win) => !win.isClosing())
    const entries = savedWindows.map((saved) => {
      const bounds = boundsForRestored(saved.bounds)
      return {
        controller: windowManager.openWindow(targetProfile, {
          ...(bounds !== undefined ? { bounds } : {}),
          ...(options?.userInitiated === true ? { userInitiated: true } : {}),
          ...(options?.background === true ? { background: true } : {}),
        }),
        saved,
      }
    })
    for (const entry of entries) {
      entry.controller.start({ savedSession: entry.saved })
    }
    profileManager.touchLastUsed(targetProfile.id)
    if (!hadWindows) targetProfile.savedTabs.rearm()
    const primary = entries.at(-1)?.controller ?? null
    if (primary) {
      if (options?.userInitiated === true) focusWindow(primary)
      if (menuWindowId === null || primary.isFocused() || options?.userInitiated === true) {
        refreshMenu(primary)
      }
    }
    windowManager.publishAll()
    return primary
  }

  const findLiveWindow = (): WindowController | null =>
    windowManager
      .windowsInZOrder()
      .find(
        (win) => !win.isDestroyed() && !win.isClosing() && !deletingProfiles.has(win.profile.id),
      ) ?? null

  const ensureSurvivingWindow = (excludingProfileId: string): void => {
    if (isShuttingDown()) return
    const hasSurvivingWindow = windowManager
      .allWindows()
      .some(
        (win) =>
          win.profile.id !== excludingProfileId &&
          !deletingProfiles.has(win.profile.id) &&
          !win.isClosing() &&
          !win.isDestroyed(),
      )
    if (!hasSurvivingWindow) {
      // Null only on the way out: no other profile ever stands in.
      const defaultTarget = ensureProfileContext(DEFAULT_PROFILE_ID)
      if (defaultTarget) openProfileWindows(defaultTarget, { userInitiated: true })
    }
  }

  const switchProfile = (profileId: string): void => {
    if (quitting || appContext.disposed || windowManager.disposed) return
    if (!isValidProfileId(profileId) || !profileManager.has(profileId)) return
    if (deletingProfiles.has(profileId)) return
    lastFocusedProfileId = profileId
    const existing = windowManager.focusedOrLast(profileId)
    if (existing) {
      profileManager.touchLastUsed(profileId)
      focusWindow(existing)
      refreshMenu(existing)
      windowManager.publishAll()
      return
    }
    const targetProfile = ensureProfileContext(profileId)
    if (!targetProfile) return
    openProfileWindows(targetProfile, { userInitiated: true })
  }

  const createProfile = (input: {
    name: string
    color: ProfileColor
    avatar?: string | null
  }): void => {
    if (quitting || appContext.disposed || windowManager.disposed) return
    const created = profileManager.create(input)
    const targetProfile = ensureProfileContext(created.id)
    if (targetProfile) {
      lastFocusedProfileId = created.id
      openFreshWindow(targetProfile, { userInitiated: true })
    } else {
      refreshMenu()
      windowManager.publishAll()
    }
  }

  const updateProfile = (
    profileId: string,
    patch: { name?: string; color?: ProfileColor; avatar?: string | null },
  ): void => {
    if (quitting || appContext.disposed || windowManager.disposed) return
    if (!isValidProfileId(profileId) || deletingProfiles.has(profileId)) return
    const updated = profileManager.update(profileId, patch)
    if (updated !== null) {
      refreshMenu()
      windowManager.publishAll()
    }
  }

  const deleteProfile = async (profileId: string): Promise<void> => {
    if (profileId === DEFAULT_PROFILE_ID) {
      throw new Error('Cannot delete the default profile')
    }
    if (quitting || appContext.disposed || windowManager.disposed) return
    if (!isValidProfileId(profileId) || !profileManager.has(profileId)) return
    if (deletingProfiles.has(profileId)) return
    // Its folder rules ask from here on; when that cannot be saved, the profile stays.
    projectRules.releaseProfile(profileId)
    deletingProfiles.add(profileId)
    try {
      appContext.agentRouter?.closeProfile(profileId)
      // 1. Synchronously snapshot accountIds from the dying profile's vault (if loaded).
      const existingContext = appContext.getProfile(profileId)
      const accountIds = existingContext ? existingContext.vault.list().map((item) => item.id) : []

      // 2. Ensure a surviving window on `'default'` exists BEFORE tearing down dying windows.
      ensureSurvivingWindow(profileId)

      // 3. Unregister and dispose dying windows and `ProfileContext`, then unregister from
      //    `AppContext` so any active or failed clipboard wipe is retained in `#drainingProfiles`.
      for (const win of windowManager.windowsForProfile(profileId)) {
        windowManager.unregister(win.id)
        tabDrag?.onWindowClosed(win.id)
        win.dispose()
      }
      if (existingContext) {
        existingContext.dispose()
        appContext.unregisterProfile(profileId)
      }

      // 4. Compute owned partitions using the snapshotted `accountIds` (no live tabs remain).
      const partitions = await savedPartitionsForProfile(userDataDir, profileId, accountIds)
      const partitionDirs = partitions.map((partition) => partitionDirName(partition))

      // 5. Queue deletion in `profiles.json` BEFORE `clearData()` so a crash mid-wipe still
      //    completes cleanup on next boot rather than leaving a zombie corrupted profile.
      profileManager.queueDelete(profileId, partitionDirs)

      // 6. Best-effort session storage wipe across owned partitions, then best-effort dir cleanup.
      await Promise.all(
        partitions.map(async (partition) => {
          const own = session.fromPartition(partition)
          await own.closeAllConnections().catch(() => undefined)
          await own.clearData().catch((error: unknown) => {
            console.error(`Could not clear data for partition "${partition}":`, error)
          })
        }),
      )
      try {
        const profileDir = profileManager.dataDirOf(profileId)
        rmSync(profileDir, { recursive: true, force: true })
      } catch {
        // Still queued in `pendingDelete[]` for next boot if locked (e.g. Windows EBUSY).
      }
    } finally {
      deletingProfiles.delete(profileId)
      if (!isShuttingDown()) {
        const fallback = windowManager.focusedOrLast(DEFAULT_PROFILE_ID) ?? findLiveWindow()
        if (fallback) {
          lastFocusedProfileId = fallback.profile.id
          focusWindow(fallback)
          refreshMenu(fallback)
        } else {
          refreshMenu()
        }
        syncAppBadge()
        syncAttention()
        windowManager.publishAll()
        if (
          windowManager.allWindows().length === 0 &&
          !isProfileTransitioning() &&
          (process.platform !== 'darwin' || HIDDEN)
        ) {
          app.quit()
        }
      }
    }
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
    if (command.type === 'switch-profile') {
      switchProfile(command.profileId)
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
    const active = target ?? findLiveWindow()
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
          profiles: listProfiles(),
          activeProfileId: null,
        })
      }
      return
    }
    menuWindowId = active.id
    active.showMenu()
  }

  // Who last drove it, not the owner of the tab: what the person does in it is theirs.
  const authorSending = (
    target: ProfileContext,
    pageId: number,
    url: string,
    resourceType: string,
  ): Author =>
    authorOf(target.tools?.senderOf(pageId, url, resourceType), (id) => target.agents.get(id))

  const watchDownloadsSession = (target: ProfileContext, own: Session, partition: string): void => {
    // A download with no request seen, as a service worker's answer: asked as for a request.
    const find = (id: string): ReturnType<typeof target.agents.get> => target.agents.get(id)
    target.downloads.watch(
      own,
      {
        ofMove: (pageId, url, asking) => {
          const agent = target.tools?.moveOf(pageId, url, asking)
          return agent === undefined ? undefined : authorOf(agent, find)
        },
        now: (pageId) => authorOf(target.tools?.driverOf(pageId), find),
        isGiven: (pageId) => target.tools?.isGiven(pageId) ?? false,
      },
      partition,
    )
  }

  /**
   * What a request into this computer or its network does: go, be refused, or wait for the person.
   * Only such requests come here, so that the others cost nothing more.
   */
  const reachOf = (
    target: ProfileContext,
    own: Session,
    details: Electron.OnBeforeRequestListenerDetails,
  ): boolean | { page: WebContents; site: string } => {
    const page = details.webContents
    const owner = page ? windowManager.byPageId(page.id) : null
    const tabs = page && owner?.profile.id === target.id ? owner.tabs : undefined
    const agent = page && tabs?.ownerOf(page.id)
    const verdict = localNetworkVerdict(
      {
        url: details.url,
        resourceType: details.resourceType,
        initiatorOrigin: details.initiatorOrigin,
        hasPage: page !== undefined,
        frame: details.frame,
        tabOrigin: page && tabs?.ownsPage(page) ? page.mainFrame.origin : undefined,
        isAgentTab: agent !== undefined,
      },
      (site) => target.permissions.localNetworkAnswer(own, site),
    )
    if (verdict.action === 'pass') return true
    if (verdict.action === 'ask' && page) return { page, site: verdict.site }
    if (verdict.action === 'refuse' && agent !== undefined) {
      const { site, isDenied } = verdict
      const isOwnSession = !own.isPersistent()
      refusedOf(target).add(agent, { site, url: details.url, isDenied, isOwnSession })
    }
    return false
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
    watchResponseHeaders(own, (url) => target.certificates.hadException(own, certOriginOf(url)))
    watchDownloadsSession(target, own, partition)
    const ownRequests = new OwnRequests()
    const urls = ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*']
    own.webRequest.onBeforeRequest({ urls }, (details, callback) => {
      let cancel = false
      let question: { page: WebContents; site: string } | undefined
      const answer = (allowed: boolean): void => {
        callback(allowed ? {} : { cancel: true })
      }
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
        const page = details.webContents
        if (page) {
          const { url, resourceType, id } = details
          const author = authorSending(target, page.id, url, resourceType)
          const initiator = details.initiatorOrigin
          target.downloads.requested(url, resourceType, page, author, id, initiator)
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
        if (!cancel && details.webContents === undefined && details.initiatorOrigin === undefined) {
          cancel = !ownRequests.step(details.id, details.url)
        }
        if (!cancel && isToLocalNetwork(details.url)) {
          const reach = reachOf(target, own, details)
          if (typeof reach === 'object') question = reach
          else cancel = !reach
        }
      } catch {
        // No error escapes the listener; into this computer or its network, an error refuses.
        cancel ||= details.resourceType !== 'mainFrame' && isToLocalNetwork(details.url)
      }
      if (question) target.permissions.askLocalNetwork(question.page, question.site, answer)
      else answer(!cancel)
    })
    // A page may load ahead of time what Chromium calls a page of the tab, and it is not one.
    own.webRequest.onBeforeSendHeaders({ urls, types: ['mainFrame'] }, (details, callback) => {
      let cancel: boolean
      try {
        const page = details.webContents
        // The origin, not the address: a `blob:` page of a site outside is outside.
        cancel =
          page !== undefined &&
          isLoadedAhead(
            details.url,
            details.requestHeaders,
            details.initiatorOrigin ?? page.mainFrame.origin,
          )
      } catch {
        cancel = isToLocalNetwork(details.url)
      }
      callback(cancel ? { cancel: true } : {})
    })
    const ended = ({ id, webContentsId }: { id: number; webContentsId?: number }): void => {
      target.downloads.requestEnded(id, webContentsId)
      ownRequests.ended(id)
    }
    own.webRequest.onCompleted(ended)
    own.webRequest.onErrorOccurred(ended)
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
            // The card of a waiting agent goes to the window used last.
            if (appContext.agentRouter?.waiting.length) windowManager.publishAll()
            if (controller.profile.id !== lastFocusedProfileId) {
              lastFocusedProfileId = controller.profile.id
              profileManager.touchLastUsed(controller.profile.id)
            }
            if (menuWindowId !== controller.id) refreshMenu(controller)
            if (controller.profile.desk.hasTablessPrompt) {
              windowManager.publishProfile(controller.profile.id)
            }
          },
          onWillClose: (controller) => {
            tabDrag?.onWindowClosed(controller.id)
            if (deletingProfiles.has(controller.profile.id)) return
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
            if (!quitting) {
              if (
                !deletingProfiles.has(controller.profile.id) &&
                windowManager.windowsForProfile(controller.profile.id).length > 0
              ) {
                controller.profile.savedTabs.touch()
              }
              if (windowManager.allWindows().length > 0) {
                windowManager.publishAll()
              }
            }
            if (menuWindowId === controller.id || windowManager.allWindows().length === 0) {
              refreshMenu()
            }
            syncAppBadge()
            syncAttention()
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
          getProfileSummary,
          listProfiles,
          switchProfile,
          createProfile,
          updateProfile,
          deleteProfile,
          projectRulesVersion: () => projectRules.version,
          agentRouting: () => appContext.agentRouter,
          isLastUsedWindow: (windowId) => windowManager.windowsInZOrder()[0]?.id === windowId,
        },
      }),
    createWindowForTransfer: (targetProfile, source, tab, requestedBounds) => {
      if (
        quitting ||
        appContext.disposed ||
        windowManager.disposed ||
        targetProfile.disposed ||
        deletingProfiles.has(targetProfile.id)
      ) {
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
      if (deletingProfiles.has(closedProfile.id)) return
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

  const focusTargetForAttention = (
    windowId: number,
    tabId: number | null,
    options: FocusTargetOptions,
  ): boolean => {
    if (HIDDEN || QUIET || quitting || windowManager.disposed) return false
    const byTab = tabId !== null ? windowManager.byPageId(tabId) : null
    const liveByTab = byTab !== null && !byTab.isDestroyed() && !byTab.isClosing() ? byTab : null
    const byId = windowManager.allWindows().find((win) => win.id === windowId) ?? null
    const target = liveByTab ?? byId
    if (!target || target.isDestroyed() || target.isClosing()) return false
    if (options.automatic && target.hasActiveSettingsLoginDraft()) return false
    if (process.platform === 'darwin') app.focus({ steal: true })
    if (target.window.isMinimized()) target.window.restore()
    target.window.show()
    target.window.focus()
    return target.focusTabForAttention(tabId, options)
  }

  const attention = new AgentAttention({
    hiddenOrQuiet: () => HIDDEN || QUIET,
    getSettings: () => ({
      mode: appContext.settings.agentAttention,
      sound: appContext.settings.agentAlertSound,
    }),
    isWindowFocused: (windowId) => {
      const win = windowManager.allWindows().find((item) => item.id === windowId)
      return win !== undefined && !win.isDestroyed() && win.window.isFocused()
    },
    isTargetFocused: (windowId, tabId) => {
      const win = windowManager.allWindows().find((item) => item.id === windowId)
      return win !== undefined && win.isViewingTarget(tabId)
    },
    focusTarget: focusTargetForAttention,
    dockBounce: () => {
      if (HIDDEN || QUIET) return
      if (process.platform === 'darwin') app.dock?.bounce('informational')
    },
    flashFrame: (windowId) => {
      if (HIDDEN || QUIET || process.platform === 'darwin') return
      const win = windowManager.allWindows().find((item) => item.id === windowId)
      if (win && !win.isDestroyed() && !win.window.isFocused()) {
        win.window.flashFrame(true)
      }
    },
    showNotification: ({ title, body, silent, onClick }) => {
      if (HIDDEN || QUIET || quitting || windowManager.disposed) return undefined
      const notification = new Notification({ title, body, silent })
      notification.on('click', () => {
        onClick()
      })
      notification.show()
      return () => {
        notification.close()
      }
    },
    playChime: (windowId) => {
      if (HIDDEN || QUIET) return
      const win = windowManager.allWindows().find((item) => item.id === windowId)
      win?.playAgentChime()
    },
    formatTitle: (agentName) => texts().status.agentNeedsYou(agentName),
  })

  syncAttention = () => {
    if (quitting || appContext.disposed || windowManager.disposed) return
    const liveKeys = new Set<string>()
    const pending: AttentionPrompt[] = []

    for (const targetProfile of appContext.profiles) {
      if (targetProfile.disposed || deletingProfiles.has(targetProfile.id)) continue
      const targets = waitingTargetsOf(targetProfile)
      for (const target of targets) {
        liveKeys.add(target.key)
        pending.push({
          key: target.key,
          agentName: target.agentName,
          body: target.body,
          windowId: target.window.id,
          tabId: target.tabId,
          ...(target.openPanel
            ? {
                onFocusExtra: () => {
                  if (
                    quitting ||
                    windowManager.disposed ||
                    target.window.isDestroyed() ||
                    target.window.isClosing()
                  ) {
                    return
                  }
                  target.window.showPanel(true)
                },
              }
            : {}),
        })
      }
    }

    const lastUsed = windowManager.windowsInZOrder()[0]
    for (const card of appContext.agentRouter?.waiting ?? []) {
      const [first] = card.agents
      if (!card.asking || !first || !lastUsed || lastUsed.isDestroyed()) continue
      liveKeys.add(card.id)
      pending.push({
        key: card.id,
        agentName: first.name,
        body: card.short ?? first.name,
        windowId: lastUsed.id,
        tabId: null,
        onFocusExtra: () => {
          if (!quitting && !lastUsed.isDestroyed() && !lastUsed.isClosing()) {
            lastUsed.showPanel(true)
          }
        },
      })
    }

    attention.reconcile(liveKeys)
    for (const prompt of pending) {
      attention.notify(prompt)
    }
  }

  bindProfileHost(profile, windowManager, {
    snapshotWindows: snapshotProfileWindows,
    syncAppBadge,
    syncAttention: () => {
      syncAttention()
    },
    onPrivateSessionEnd: (own) => {
      sessionsOf(profile).delete(own)
    },
  })
  const disposeIpc = registerIpc(
    createIpcHost(appContext, windowManager, projectRules, (windowId, centers) => {
      tabDrag.setTabCenters(windowId, centers)
    }),
    { ipcMain, app },
  )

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

  attachTools(profile)
  appContext.startAgentSocket(
    {
      call: async (target, agent, tool, input) => {
        const result = await target.tools?.run(agent, tool, input)
        if (!result) return profileClosed()
        const note = refusedOf(target).take(agent.id)
        if (note === undefined) return result
        return { ...result, content: [...result.content, { type: 'text', text: note }] }
      },
      onArrive: (target, agent) => {
        target.tools?.arrive(agent)
      },
      onLeave: (target, agent) => {
        if (windowManager.windowsForProfile(target.id).length > 0) {
          target.tools?.leave(agent)
        }
        target.desk.forget(agent.id)
        refusedOf(target).take(agent.id)
        syncAppBadge()
        syncAttention()
      },
    },
    {
      rules: () => readProfileRules(userDataDir),
      rulesVersion: () => projectRules.version,
      profileOf: (key) => projectRules.profileOf(key),
      downloadFolders,
      route: (query) => routeOffThread(join(__dirname, 'route-worker.js'), query),
      open: (id, options) => {
        let target: ProfileContext | null
        try {
          target = ensureProfileContext(id)
        } catch (error: unknown) {
          console.error('A profile could not be opened for an agent:', codeOf(error))
          return null
        }
        const isShown = windowManager.windowsForProfile(id).some((win) => !win.isClosing())
        if (target && options.window && !isShown) openProfileWindows(target, { background: true })
        return target
      },
      remember: (folder, id, startOver) => {
        if (folder === null) return projectRules.setNoProject(id, startOver)
        // A rule that is there changes its profile only, and keeps what it covers.
        return projectRules.list().rules.some((rule) => rule.folder === folder)
          ? projectRules.change(folder, { profile: id })
          : projectRules.add([folder], id, false, startOver)
      },
      canAsk: !HIDDEN,
      onChange: () => {
        publishAll()
        syncAppBadge()
        syncAttention()
      },
    },
  )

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
      if (deletingProfiles.has(registered.id)) continue
      const snapshot = snapshotProfileWindows(registered.id)
      if (snapshot !== null) {
        registered.flush({ savedSession: snapshot })
      } else {
        registered.flush({ saveTabs: false })
      }
    }
  }
  app.on('before-quit', onBeforeQuit)

  const onWillQuitAttention = (): void => {
    attention.clearAll()
  }
  app.on('will-quit', onWillQuitAttention)

  const onActivate = (): void => {
    if (quitting || appContext.disposed || windowManager.disposed) return
    if (windowManager.allWindows().length === 0) {
      openFreshWindow(profile, { userInitiated: true })
    }
  }
  app.on('activate', onActivate)

  handleExternalOpen = (url, toFront) => {
    if (quitting || appContext.disposed || windowManager.disposed) return
    const target = findLiveWindow()
    if (target) {
      if (toFront) focusWindow(target)
      if (url !== null) {
        target.handleCommand({ type: 'new-tab', url }).catch((error: unknown) => {
          console.error('Could not open external URL:', error)
        })
      }
      return
    }
    // An agent's start with no address has nothing to show the person.
    if (url === null && !toFront) return
    const defaultTarget = ensureProfileContext(DEFAULT_PROFILE_ID)
    if (!defaultTarget) return
    openFreshWindow(defaultTarget, {
      ...(url !== null ? { url } : {}),
      ...(toFront ? { userInitiated: true } : { background: true }),
    })
  }
  for (const queued of pendingExternalUrls.splice(0)) {
    handleExternalOpen(queued.url, queued.toFront)
  }
  if (pendingFocusOnly) {
    pendingFocusOnly = false
    handleExternalOpen(null, true)
  }

  // Everything above started: the default profile is in use once its accounts are read.
  legacyCopies.sweep()
  void profile.settleAccounts().then(() => {
    publishAll()
  })

  app.once('quit', () => {
    quitting = true
    handleExternalOpen = null
    isProfileTransitioning = () => false
    app.off('before-quit', onBeforeQuit)
    app.off('will-quit', onWillQuitAttention)
    app.off('activate', onActivate)
    if (lastDockBadge !== '') {
      lastDockBadge = ''
      app.dock?.setBadge('')
    }
    disposeIpc()
    attention.clearAll()
    tabDrag.dispose()
    windowManager.dispose()
    appContext.dispose()
  })
}

/** An address given to the browser, or with `null` only a call to show itself. */
function openFromOutside(url: string | null, toFront: boolean): void {
  if (handleExternalOpen) {
    handleExternalOpen(url, toFront)
  } else if (url === null) {
    pendingFocusOnly ||= toFront
  } else if (pendingExternalUrls.length < MAX_PENDING_EXTERNAL_URLS) {
    pendingExternalUrls.push({ url, toFront })
  }
}

watchForErrors()
// Before any page is born, and before anything is typed.
turnOffCoreDumps()
// Sites such as WhatsApp Web refuse a user agent that names the app or Electron: plain Chromium's,
// before any session exists.
app.userAgentFallback = app.userAgentFallback.replace(
  /(?<=Gecko\) ).*(?=Chrome\/)| Electron\/\S+/g,
  '',
)

// Before the lock, which is the first thing written to the profile.
if (isSandboxOff()) {
  refuseToRun()
} else if (app.requestSingleInstanceLock()) {
  if (HIDDEN) app.dock?.hide()
  app.on('open-url', (event, rawUrl) => {
    event.preventDefault()
    const url = parseWebUrl(rawUrl)
    if (url !== null) openFromOutside(url, true)
  })
  app.on('second-instance', (_event, argv) => {
    openFromOutside(extractWebUrlFromArgv(argv), isFromPerson(argv))
  })
  // The address this start came with: `second-instance` only tells of the later ones.
  const launchUrl = extractWebUrlFromArgv(process.argv)
  if (launchUrl !== null) openFromOutside(launchUrl, isFromPerson(process.argv))
  void app.whenReady().then(startApp)
  app.on('window-all-closed', () => {
    if (isProfileTransitioning()) return
    if (process.platform !== 'darwin' || HIDDEN) app.quit()
  })
} else {
  app.quit()
}
