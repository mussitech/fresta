import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BrowserWindowConstructorOptions, Rectangle } from 'electron'
import {
  createTabDragGhost,
  GHOST_WINDOW_HEIGHT,
  GHOST_WINDOW_WIDTH,
  hitTestTabDropTarget,
  NEW_WINDOW_DROP_Y_OFFSET,
  TabDragCoordinator,
  type TabDragGhost,
  type TabDragGhostBrowserWindow,
  type TabDragTabMeta,
  type TabDragWindowLike,
} from '../src/main/tab-drag.ts'
import type { WindowBounds } from '../src/main/saved-tabs.ts'
import {
  WindowManager,
  type ManagedWindow,
  type TabTransferDestination,
  type WindowProfileLike,
} from '../src/main/window-manager.ts'
import { REDOCK_Y, shouldTearOffTab, TEAR_OFF_Y } from '../src/renderer/live-drag.ts'
import type { TabOrderItem } from '../src/shared/tab-order.ts'
import type { TabGhostState } from '../src/shared/types.ts'

interface FakeDragWindow extends TabDragWindowLike {
  readonly tabMetas: Map<number, TabDragTabMeta>
  tabOrder: TabOrderItem[]
  bounds: WindowBounds | undefined
  fullScreen: boolean
  destroyed: boolean
  closing: boolean
  minimized: boolean
  visible: boolean
  onCurrentWorkspace: boolean
  publishes: number
}

function makeDragWindow(
  id: number,
  profileId: string,
  bounds: WindowBounds,
  tabs: readonly { id: number; title?: string; pinned?: boolean; agentId?: string | null }[],
  overrides: Partial<{
    fullScreen: boolean
    destroyed: boolean
    closing: boolean
    minimized: boolean
    visible: boolean
    onCurrentWorkspace: boolean
  }> = {},
): FakeDragWindow {
  const tabMetas = new Map<number, TabDragTabMeta>()
  const tabOrder: TabOrderItem[] = []
  for (const entry of tabs) {
    const pinned = entry.pinned === true
    const agentId = entry.agentId ?? null
    tabOrder.push({ id: entry.id, pinned, agentId })
    tabMetas.set(entry.id, {
      id: entry.id,
      title: entry.title ?? `Tab ${entry.id}`,
      icon: 'data:image/png;base64,AAAA',
      account: null,
      isPrivate: false,
      pinned,
      agentId,
      agentColor: agentId !== null ? '#93d37f' : null,
    })
  }
  const win: FakeDragWindow = {
    id,
    profileId,
    tabMetas,
    tabOrder,
    bounds,
    fullScreen: overrides.fullScreen ?? false,
    destroyed: overrides.destroyed ?? false,
    closing: overrides.closing ?? false,
    minimized: overrides.minimized ?? false,
    visible: overrides.visible ?? true,
    onCurrentWorkspace: overrides.onCurrentWorkspace ?? true,
    publishes: 0,
    get tabCount() {
      return win.tabOrder.length
    },
    get tabs() {
      return win.tabOrder
    },
    get isFullScreen() {
      return win.fullScreen
    },
    isDestroyed: () => win.destroyed,
    isClosing: () => win.closing,
    isMinimized: () => win.minimized,
    isVisible: () => win.visible,
    isOnCurrentWorkspace: () => win.onCurrentWorkspace,
    getBounds: () => win.bounds,
    tabMetaOf: (tabId) => win.tabMetas.get(tabId) ?? null,
    publish: () => {
      win.publishes++
    },
  }
  return win
}

interface RecordedGhost extends TabDragGhost {
  visible: boolean
  lastState: TabGhostState | null
  lastBounds: WindowBounds | null
  showCount: number
  hideCount: number
  destroyWindowCount: number
  disposeCount: number
}

function makeFakeGhost(): RecordedGhost {
  const ghost: RecordedGhost = {
    visible: false,
    lastState: null,
    lastBounds: null,
    showCount: 0,
    hideCount: 0,
    destroyWindowCount: 0,
    disposeCount: 0,
    show(state, bounds) {
      ghost.visible = true
      ghost.lastState = state
      ghost.lastBounds = bounds
      ghost.showCount++
    },
    hide() {
      ghost.visible = false
      ghost.hideCount++
    },
    destroyWindow() {
      ghost.visible = false
      ghost.destroyWindowCount++
    },
    dispose() {
      ghost.visible = false
      ghost.disposeCount++
    },
  }
  return ghost
}

void test('hitTestTabDropTarget enforces z-order front-to-back, skips inactive/minimized/off-workspace windows, and blocks cross-profile hover', () => {
  const source = makeDragWindow(1, 'default', { x: 0, y: 0, width: 800, height: 600 }, [
    { id: 10 },
    { id: 11 },
  ])
  const peerFront = makeDragWindow(2, 'default', { x: 820, y: 0, width: 800, height: 600 }, [
    { id: 20 },
    { id: 21 },
  ])
  const peerBack = makeDragWindow(3, 'default', { x: 820, y: 0, width: 800, height: 600 }, [
    { id: 30 },
  ])
  const workWindow = makeDragWindow(4, 'work', { x: 820, y: 0, width: 800, height: 600 }, [
    { id: 40 },
  ])
  const cascadedBehindSource = makeDragWindow(
    5,
    'default',
    { x: 26, y: 26, width: 800, height: 600 },
    [{ id: 50 }],
  )
  const normalTab = { agentId: null, pinned: false }

  // Frontmost same-profile peer wins over peer behind it.
  const hitFront = hitTestTabDropTarget([source, peerFront, peerBack], source, normalTab, 920, 20)
  assert.equal(hitFront.kind, 'dock')
  assert.equal(hitFront.target.id, peerFront.id)

  // Minimized, hidden, closing, destroyed, and off-workspace windows are skipped to reveal peerBack.
  const skippedStates: Partial<FakeDragWindow>[] = [
    { minimized: true },
    { visible: false },
    { closing: true },
    { destroyed: true },
    { onCurrentWorkspace: false },
  ]
  for (const state of skippedStates) {
    const obstructed = makeDragWindow(2, 'default', { x: 820, y: 0, width: 800, height: 600 }, [
      { id: 20 },
    ])
    Object.assign(obstructed, state)
    const hit = hitTestTabDropTarget([source, obstructed, peerBack], source, normalTab, 920, 20)
    assert.equal(hit.kind, 'dock')
    assert.equal(hit.target.id, peerBack.id)
  }

  // Headless `--hidden` mode allows `visible: false` windows while still skipping minimized/off-workspace.
  const hiddenPeer = makeDragWindow(
    6,
    'default',
    { x: 820, y: 0, width: 800, height: 600 },
    [{ id: 60 }],
    { visible: false },
  )
  const hiddenHit = hitTestTabDropTarget([source, hiddenPeer], source, normalTab, 920, 20, {
    hidden: true,
  })
  assert.equal(hiddenHit.kind, 'dock')
  assert.equal(hiddenHit.target.id, hiddenPeer.id)

  hiddenPeer.minimized = true
  assert.equal(
    hitTestTabDropTarget([source, hiddenPeer], source, normalTab, 920, 20, { hidden: true }).kind,
    'desktop',
  )

  // Cross-profile window in front refuses docking AND blocks punching through to same-profile peer behind it.
  const crossHit = hitTestTabDropTarget([source, workWindow, peerBack], source, normalTab, 920, 20)
  assert.equal(crossHit.kind, 'cross-profile-blocked')

  // Pulling down over source window's own body never phantom-docks into a cascaded window behind source.
  const occludedBySource = hitTestTabDropTarget(
    [source, cascadedBehindSource],
    source,
    normalTab,
    200,
    45,
  )
  assert.equal(occludedBySource.kind, 'desktop')

  // A foreground non-source window body occludes a peer window's strip behind it.
  const frontBodyOccluder = makeDragWindow(
    8,
    'default',
    { x: 820, y: -300, width: 800, height: 600 },
    [{ id: 80 }],
  )
  assert.equal(
    hitTestTabDropTarget([source, frontBodyOccluder, peerBack], source, normalTab, 920, 20).kind,
    'desktop',
  )

  // Negative multi-monitor coordinates (secondary display left/above primary) dock with accurate slot index.
  const leftMonitorPeer = makeDragWindow(
    9,
    'default',
    { x: -1200, y: -40, width: 800, height: 600 },
    [{ id: 90 }, { id: 91 }],
  )
  const centersOf = (): ReadonlyMap<number, number> =>
    new Map([
      [90, 160],
      [91, 390],
    ])
  const leftHit = hitTestTabDropTarget([source, leftMonitorPeer], source, normalTab, -1150, -20, {
    centersOf,
  })
  assert.equal(leftHit.kind, 'dock')
  assert.equal(leftHit.target.id, leftMonitorPeer.id)
  assert.equal(leftHit.index, 0)
  const rightHit = hitTestTabDropTarget([source, leftMonitorPeer], source, normalTab, -450, -20, {
    centersOf,
  })
  assert.equal(rightHit.kind, 'dock')
  assert.equal(rightHit.index, 2)

  // On macOS, a native full-screen source window lives on its own Space and never hits another Space's window.
  const macFullScreenSource = makeDragWindow(
    7,
    'default',
    { x: 0, y: 0, width: 1440, height: 900 },
    [{ id: 70 }, { id: 71 }],
    { fullScreen: true },
  )
  assert.equal(
    hitTestTabDropTarget(
      [macFullScreenSource, peerFront],
      macFullScreenSource,
      normalTab,
      920,
      20,
      {
        isMac: true,
      },
    ).kind,
    'desktop',
  )

  // WindowManager.windowsInZOrder reports active focused window first, then MRU order.
  const mgr = new WindowManager<
    WindowProfileLike,
    { id: number },
    number,
    ManagedWindow<WindowProfileLike, { id: number }, number>
  >()
  const makeManaged = (
    id: number,
    focused = false,
  ): ManagedWindow<WindowProfileLike, { id: number }, number> => ({
    id,
    profile: { id: 'default' },
    window: { id },
    ownsUiSender: () => false,
    ownsPageSender: () => false,
    hasPageId: () => false,
    isDestroyed: () => false,
    isFocused: () => focused,
    isViewingDownloads: () => false,
    publish: () => undefined,
    dispose: () => undefined,
  })
  mgr.register(makeManaged(1))
  mgr.register(makeManaged(2))
  mgr.register(makeManaged(3, true))
  mgr.noteFocus(1)
  // Window 3 is actively focused so it leads, followed by MRU 1, then 2.
  assert.deepEqual(
    mgr.windowsInZOrder().map((w) => w.id),
    [3, 1, 2],
  )
  mgr.dispose()
})

void test('TabDragCoordinator docks with zone clamping, materializes new windows only for >1 tabs, refuses cross-profile drop, and cancels cleanly', () => {
  const source = makeDragWindow(1, 'default', { x: 40, y: 50, width: 1000, height: 700 }, [
    { id: 101, title: 'Normal A' },
    { id: 102, title: 'Pinned B', pinned: true },
  ])
  const peer = makeDragWindow(2, 'default', { x: 1100, y: 50, width: 900, height: 700 }, [
    { id: 201, pinned: true },
    { id: 202, agentId: 'claude' },
    { id: 203 },
  ])
  const otherProfile = makeDragWindow(3, 'work', { x: 1100, y: 800, width: 900, height: 400 }, [
    { id: 301 },
  ])
  let windows: FakeDragWindow[] = [source, peer, otherProfile]
  const transfers: {
    sourceWindowId: number
    tabId: number
    destination: TabTransferDestination
  }[] = []
  const ghost = makeFakeGhost()

  const coordinator = new TabDragCoordinator(
    {
      windowsInZOrder: () => windows,
      transferTab: (sourceWindowId, tabId, destination) => {
        transfers.push({ sourceWindowId, tabId, destination })
        return true
      },
      language: () => 'en',
      isMac: false,
    },
    ghost,
  )

  // The peer's strip: a pinned tab, then two more.
  coordinator.setTabCenters(peer.id, [
    [201, 30],
    [202, 160],
    [203, 390],
  ])

  // 1. Cross-profile hover shows NO preview and dropping over cross-profile strip makes ZERO transfers.
  assert.equal(
    coordinator.start(source.id, { tabId: 101, screenX: 1200, screenY: 820, grabOffsetX: 60 }),
    true,
  )
  assert.equal(coordinator.tornOffTabIdFor(source.id), 101)
  assert.equal(coordinator.dropPreviewFor(otherProfile.id), null)
  assert.equal(ghost.visible, true)
  assert.ok(ghost.lastState !== null)
  assert.equal(ghost.lastState.canCreateWindow, false)
  assert.equal(coordinator.end(source.id, 1200, 820), false)
  assert.equal(transfers.length, 0)
  assert.equal(ghost.visible, false)
  assert.equal(coordinator.tornOffTabIdFor(source.id), null)

  // 2. Hovering peer's pinned area with a normal tab clamps drop index to start of normal zone (index 2).
  assert.equal(
    coordinator.start(source.id, { tabId: 101, screenX: 1120, screenY: 70, grabOffsetX: 40 }),
    true,
  )
  assert.deepEqual(coordinator.dropPreviewFor(peer.id), { index: 2, title: 'Normal A' })
  assert.equal(ghost.lastState.docking, true)
  assert.equal(ghost.lastState.canCreateWindow, false)
  assert.equal(coordinator.end(source.id, 1120, 70), true)
  assert.deepEqual(transfers.at(-1), {
    sourceWindowId: 1,
    tabId: 101,
    destination: { kind: 'window', windowId: 2, index: 2 },
  })
  assert.equal(coordinator.dropPreviewFor(peer.id), null)
  assert.equal(ghost.visible, false)

  // 3. Hovering peer's far-right normal area with a pinned tab clamps drop index to end of pinned zone (index 1).
  assert.equal(
    coordinator.start(source.id, { tabId: 102, screenX: 1850, screenY: 70, grabOffsetX: 18 }),
    true,
  )
  assert.deepEqual(coordinator.dropPreviewFor(peer.id), { index: 1, title: 'Pinned B' })
  assert.equal(coordinator.end(source.id, 1850, 70), true)
  assert.deepEqual(transfers.at(-1), {
    sourceWindowId: 1,
    tabId: 102,
    destination: { kind: 'window', windowId: 2, index: 1 },
  })

  // 4. Dropping on open desktop space with tabCount > 1 materializes new window at (screenX - grabOffsetX, screenY - 22).
  assert.equal(
    coordinator.start(source.id, { tabId: 101, screenX: 300, screenY: 300, grabOffsetX: 50 }),
    true,
  )
  assert.equal(ghost.lastState.canCreateWindow, true)
  assert.equal(ghost.lastState.docking, false)
  assert.equal(coordinator.end(source.id, 450, 320), true)
  assert.deepEqual(transfers.at(-1), {
    sourceWindowId: 1,
    tabId: 101,
    destination: {
      kind: 'new',
      bounds: {
        x: 400,
        y: 320 - NEW_WINDOW_DROP_Y_OFFSET,
        width: 1000,
        height: 700,
      },
    },
  })

  // 5. Single-tab source window: refused with no peers, allowed to dock with a peer, desktop drop is a no-op.
  const solo = makeDragWindow(10, 'default', { x: 0, y: 0, width: 800, height: 600 }, [{ id: 501 }])
  windows = [solo, otherProfile]
  assert.equal(coordinator.start(solo.id, { tabId: 501, screenX: 200, screenY: 200 }), false)
  assert.equal(ghost.visible, false)

  windows = [solo, peer]
  const transfersBeforeSolo = transfers.length
  assert.equal(coordinator.start(solo.id, { tabId: 501, screenX: 200, screenY: 200 }), true)
  assert.equal(ghost.lastState.canCreateWindow, false)
  assert.equal(coordinator.end(solo.id, 200, 200), false)
  assert.equal(transfers.length, transfersBeforeSolo)

  assert.equal(coordinator.start(solo.id, { tabId: 501, screenX: 1600, screenY: 70 }), true)
  assert.equal(coordinator.end(solo.id, 1600, 70), true)
  assert.deepEqual(transfers.at(-1), {
    sourceWindowId: 10,
    tabId: 501,
    destination: { kind: 'window', windowId: 2, index: 3 },
  })

  // 6. Cancel, source tab close, and source window close all clear ghost + drop preview with zero transfer.
  windows = [source, peer]
  const transfersBeforeCancel = transfers.length
  assert.equal(coordinator.start(source.id, { tabId: 101, screenX: 1600, screenY: 70 }), true)
  assert.ok(coordinator.dropPreviewFor(peer.id) !== null)
  assert.equal(coordinator.cancel(source.id), true)
  assert.equal(ghost.visible, false)
  assert.equal(coordinator.dropPreviewFor(peer.id), null)
  assert.equal(coordinator.tornOffTabIdFor(source.id), null)

  assert.equal(coordinator.start(source.id, { tabId: 101, screenX: 1600, screenY: 70 }), true)
  coordinator.onTabRemoved(source.id, 101)
  assert.equal(ghost.visible, false)
  assert.equal(coordinator.dropPreviewFor(peer.id), null)

  assert.equal(coordinator.start(source.id, { tabId: 101, screenX: 1600, screenY: 70 }), true)
  coordinator.onWindowClosed(source.id)
  assert.equal(ghost.visible, false)
  assert.equal(coordinator.dropPreviewFor(peer.id), null)
  assert.equal(transfers.length, transfersBeforeCancel)

  // 7. hasDockCandidate mirrors interactive same-profile rules (skips minimized/hidden/off-workspace, macOS full-screen).
  windows = [source, peer]
  assert.equal(coordinator.hasDockCandidate(source.id), true)
  peer.minimized = true
  assert.equal(coordinator.hasDockCandidate(source.id), false)
  peer.minimized = false
  peer.visible = false
  assert.equal(coordinator.hasDockCandidate(source.id), false)
  peer.visible = true
  peer.onCurrentWorkspace = false
  assert.equal(coordinator.hasDockCandidate(source.id), false)
  peer.onCurrentWorkspace = true

  const macCoordinator = new TabDragCoordinator(
    {
      windowsInZOrder: () => windows,
      transferTab: () => false,
      language: () => 'en',
      isMac: true,
    },
    makeFakeGhost(),
  )
  source.fullScreen = true
  assert.equal(macCoordinator.hasDockCandidate(source.id), false)
  source.fullScreen = false
  macCoordinator.dispose()

  // 8. Closing a non-dragged sibling tab reducing source.tabCount 2 -> 1 (with no peer) cancels tear-off cleanly.
  const twoTabSource = makeDragWindow(11, 'default', { x: 40, y: 50, width: 1000, height: 700 }, [
    { id: 601, title: 'Dragged' },
    { id: 602, title: 'Sibling' },
  ])
  windows = [twoTabSource]
  assert.equal(coordinator.start(twoTabSource.id, { tabId: 601, screenX: 300, screenY: 300 }), true)
  twoTabSource.tabOrder = twoTabSource.tabOrder.filter((tab) => tab.id !== 602)
  twoTabSource.tabMetas.delete(602)
  coordinator.onTabRemoved(twoTabSource.id, 602)
  assert.equal(ghost.visible, false)
  assert.equal(coordinator.active, null)
  assert.equal(coordinator.tornOffTabIdFor(twoTabSource.id), null)

  // 9. onWindowClosed destroys idle ghost window only once all browser windows are closed (allows Windows/Linux quit).
  const destroysBefore = ghost.destroyWindowCount
  windows = [peer]
  coordinator.onWindowClosed(twoTabSource.id)
  assert.equal(ghost.destroyWindowCount, destroysBefore)
  windows = []
  coordinator.onWindowClosed(peer.id)
  assert.equal(ghost.destroyWindowCount, destroysBefore + 1)

  coordinator.dispose()
  coordinator.dispose()
  assert.equal(ghost.disposeCount, 1)
})

void test('createTabDragGhost enforces non-focusable locked own-page security invariants and stays silent under hidden mode', () => {
  let createdCount = 0
  const silentGhost = createTabDragGhost({
    hidden: true,
    preloadPath: '/preload.js',
    rendererPagePath: '/index.html',
    createBrowserWindow: () => {
      createdCount++
      throw new Error('Must never create ghost BrowserWindow in --hidden mode')
    },
  })
  const sampleState: TabGhostState = {
    title: 'Docs',
    icon: '',
    account: null,
    isPrivate: false,
    agentColor: null,
    docking: false,
    canCreateWindow: true,
    language: 'en',
  }
  const sampleBounds: WindowBounds = {
    x: 100,
    y: 120,
    width: GHOST_WINDOW_WIDTH,
    height: GHOST_WINDOW_HEIGHT,
  }
  silentGhost.show(sampleState, sampleBounds)
  silentGhost.hide()
  silentGhost.destroyWindow()
  silentGhost.dispose()
  assert.equal(createdCount, 0)

  const captured: {
    options: BrowserWindowConstructorOptions | null
    ignoredMouse: boolean
    alwaysOnTopLevel: string | undefined
    willNavigate: ((event: { preventDefault(): void }) => void) | null
    windowOpenResult: { action: 'deny' } | null
    finishLoad: (() => void) | null
    loadedHash: string | undefined
  } = {
    options: null,
    ignoredMouse: false,
    alwaysOnTopLevel: undefined,
    willNavigate: null,
    windowOpenResult: null,
    finishLoad: null,
    loadedHash: undefined,
  }
  let visible = false
  let destroyed = false
  let showInactiveCalls = 0
  let hideCalls = 0
  const sent: [string, unknown][] = []
  const boundsLog: Rectangle[] = []

  let createCalls = 0
  let destroyCalls = 0
  const makeGhostWin = (): TabDragGhostBrowserWindow => {
    visible = false
    destroyed = false
    return {
      webContents: {
        isDestroyed: () => destroyed,
        on: (_event, listener) => {
          captured.willNavigate = listener
        },
        once: (_event, listener) => {
          captured.finishLoad = listener
        },
        setWindowOpenHandler: (handler) => {
          captured.windowOpenResult = handler()
        },
        loadURL: () => Promise.resolve(),
        loadFile: (_path, options) => {
          captured.loadedHash = options?.hash
          return Promise.resolve()
        },
        send: (channel, arg) => {
          sent.push([channel, arg])
        },
      },
      isDestroyed: () => destroyed,
      isVisible: () => visible,
      setIgnoreMouseEvents: (ignore) => {
        captured.ignoredMouse = ignore
      },
      setAlwaysOnTop: (_flag, level) => {
        captured.alwaysOnTopLevel = level
      },
      setBounds: (rect) => {
        boundsLog.push(rect)
      },
      showInactive: () => {
        visible = true
        showInactiveCalls++
      },
      hide: () => {
        visible = false
        hideCalls++
      },
      destroy: () => {
        destroyed = true
        visible = false
        destroyCalls++
      },
      once: () => undefined,
    }
  }

  const ghost = createTabDragGhost({
    hidden: false,
    preloadPath: '/preload/index.js',
    rendererPagePath: '/renderer/index.html',
    createBrowserWindow: (opts) => {
      createCalls++
      captured.options = opts
      return makeGhostWin()
    },
  })

  // Hiding before `did-finish-load` prevents any delayed flash.
  ghost.show(sampleState, sampleBounds)
  ghost.hide()
  assert.ok(captured.finishLoad !== null)
  captured.finishLoad()
  assert.equal(showInactiveCalls, 0)
  assert.equal(visible, false)

  // Verify hardened window options and own-page navigation lockdown.
  assert.ok(captured.options !== null)
  const opts = captured.options
  assert.equal(opts.show, false)
  assert.equal(opts.focusable, false)
  assert.equal(opts.transparent, true)
  assert.equal(opts.frame, false)
  assert.equal(opts.hasShadow, false)
  assert.equal(opts.skipTaskbar, true)
  assert.equal(opts.alwaysOnTop, true)
  assert.ok(opts.webPreferences !== undefined)
  assert.equal(opts.webPreferences.sandbox, true)
  assert.equal(opts.webPreferences.contextIsolation, true)
  assert.equal(opts.webPreferences.nodeIntegration, false)
  assert.equal(captured.ignoredMouse, true)
  assert.equal(captured.alwaysOnTopLevel, 'floating')
  assert.equal(captured.loadedHash, 'tab-ghost')
  assert.deepEqual(captured.windowOpenResult, { action: 'deny' })
  assert.ok(captured.willNavigate !== null)
  let prevented = false
  captured.willNavigate({
    preventDefault: () => {
      prevented = true
    },
  })
  assert.equal(prevented, true)

  // Once loaded, subsequent show updates bounds, pushes payload, and calls showInactive.
  ghost.show(sampleState, sampleBounds)
  assert.equal(showInactiveCalls, 1)
  assert.equal(visible, true)
  assert.deepEqual(boundsLog.at(-1), sampleBounds)
  assert.deepEqual(sent.at(-1), ['tab-ghost', sampleState])

  ghost.hide()
  assert.equal(hideCalls, 1)
  assert.equal(visible, false)
  assert.deepEqual(sent.at(-1), ['tab-ghost', null])

  // destroyWindow tears down the idle ghost BrowserWindow while allowing on-demand recreation (macOS Dock keep-alive).
  const firstFinishLoad = captured.finishLoad
  ghost.destroyWindow()
  assert.equal(destroyed, true)
  assert.equal(destroyCalls, 1)

  ghost.show(sampleState, sampleBounds)
  assert.equal(createCalls, 2)
  assert.notEqual(captured.finishLoad, firstFinishLoad)
  captured.finishLoad()
  assert.equal(showInactiveCalls, 2)
  assert.equal(visible, true)

  ghost.dispose()
  ghost.dispose()
  assert.equal(destroyed, true)
  assert.equal(destroyCalls, 2)
})

void test('shouldTearOffTab enforces TEAR_OFF_Y = 36px threshold, REDOCK_Y = 24px hysteresis, and horizontal edge exit', () => {
  assert.equal(TEAR_OFF_Y, 36)
  assert.equal(REDOCK_Y, 24)
  const stripTop = 0
  const stripBottom = 42

  // Inside strip and up to exact threshold (36px below stripBottom = 78) stay docked.
  assert.equal(shouldTearOffTab(20, stripTop, stripBottom, false), false)
  assert.equal(shouldTearOffTab(stripBottom + TEAR_OFF_Y, stripTop, stripBottom, false), false)
  // Crossing 36px tears off both downward and upward.
  assert.equal(shouldTearOffTab(stripBottom + TEAR_OFF_Y + 1, stripTop, stripBottom, false), true)
  assert.equal(shouldTearOffTab(stripTop - TEAR_OFF_Y - 1, stripTop, stripBottom, false), true)

  // Hysteresis keeps tear-off active down to 25px outside, and re-docks at <= 24px.
  assert.equal(shouldTearOffTab(stripBottom + REDOCK_Y + 1, stripTop, stripBottom, true), true)
  assert.equal(shouldTearOffTab(stripBottom + REDOCK_Y, stripTop, stripBottom, true), false)
  assert.equal(shouldTearOffTab(stripTop - REDOCK_Y - 1, stripTop, stripBottom, true), true)
  assert.equal(shouldTearOffTab(stripTop - REDOCK_Y, stripTop, stripBottom, true), false)

  // Horizontal exit past side-by-side window edge also tears off and re-docks smoothly.
  assert.equal(
    shouldTearOffTab(20, stripTop, stripBottom, false, {
      clientX: 800 + TEAR_OFF_Y + 1,
      viewportWidth: 800,
    }),
    true,
  )
  assert.equal(
    shouldTearOffTab(20, stripTop, stripBottom, true, {
      clientX: 800 + REDOCK_Y,
      viewportWidth: 800,
    }),
    false,
  )
})

void test('a tab from another window lands where the target strip says its tabs are', () => {
  const source = makeDragWindow(1, 'default', { x: 0, y: 0, width: 800, height: 600 }, [
    { id: 10 },
    { id: 11 },
  ])
  const target = makeDragWindow(2, 'default', { x: 900, y: 0, width: 800, height: 600 }, [
    { id: 20 },
    { id: 21 },
    { id: 22 },
    { id: 23 },
  ])
  const coordinator = new TabDragCoordinator(
    { windowsInZOrder: () => [source, target], transferTab: () => true, language: () => 'en' },
    makeFakeGhost(),
  )
  // Scrolled: the first two tabs are out of sight, to the left.
  coordinator.setTabCenters(target.id, [
    [20, -180],
    [21, -60],
    [22, 60],
    [23, 180],
  ])
  assert.equal(coordinator.start(source.id, { tabId: 10, screenX: 1000, screenY: 20 }), true)
  assert.deepEqual(coordinator.dropPreviewFor(target.id), { index: 3, title: 'Tab 10' })
})
