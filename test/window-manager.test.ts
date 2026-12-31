import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  WindowManager,
  type ManagedWindow,
  type WindowProfileLike,
} from '../src/main/window-manager.ts'

interface FakeProfile extends WindowProfileLike {
  readonly id: string
}

interface FakeBrowserWindow {
  readonly label: string
}

interface FakeWebContents {
  readonly id: number
  readonly label: string
  destroyed: boolean
}

interface FakeWindowController extends ManagedWindow<
  FakeProfile,
  FakeBrowserWindow,
  FakeWebContents
> {
  readonly chrome: FakeWebContents
  readonly overlay: FakeWebContents
  readonly droplist: FakeWebContents
  readonly popupDroplist: FakeWebContents
  readonly tabs: Map<number, FakeWebContents>
  readonly popups: Map<number, FakeWebContents>
  focused: boolean
  destroyed: boolean
  closing: boolean
  viewingDownloads: boolean
  publishes: number
  disposedCount: number
}

let nextWebContentsId = 100
function makeContents(label: string): FakeWebContents {
  return { id: nextWebContentsId++, label, destroyed: false }
}

function makeWindow(
  id: number,
  profile: FakeProfile,
  options: {
    focused?: boolean
    viewingDownloads?: boolean
    tabs?: number[]
    popups?: number[]
  } = {},
): FakeWindowController {
  const chrome = makeContents(`win-${id}-chrome`)
  const overlay = makeContents(`win-${id}-overlay`)
  const droplist = makeContents(`win-${id}-droplist`)
  const popupDroplist = makeContents(`win-${id}-popup-droplist`)
  const uiSenders = new Set<FakeWebContents>([chrome, overlay, droplist, popupDroplist])
  const tabs = new Map<number, FakeWebContents>()
  const popups = new Map<number, FakeWebContents>()
  for (const pageId of options.tabs ?? []) {
    tabs.set(pageId, { id: pageId, label: `win-${id}-tab-${pageId}`, destroyed: false })
  }
  for (const pageId of options.popups ?? []) {
    popups.set(pageId, { id: pageId, label: `win-${id}-popup-${pageId}`, destroyed: false })
  }

  const controller: FakeWindowController = {
    id,
    profile,
    window: { label: `browser-window-${id}` },
    chrome,
    overlay,
    droplist,
    popupDroplist,
    tabs,
    popups,
    focused: options.focused ?? false,
    destroyed: false,
    closing: false,
    viewingDownloads: options.viewingDownloads ?? false,
    publishes: 0,
    disposedCount: 0,
    ownsUiSender: (sender) => !controller.destroyed && !sender.destroyed && uiSenders.has(sender),
    ownsPageSender: (sender) =>
      !controller.destroyed &&
      !sender.destroyed &&
      (tabs.get(sender.id) === sender || popups.get(sender.id) === sender),
    hasPageId: (pageId) => !controller.destroyed && (tabs.has(pageId) || popups.has(pageId)),
    isDestroyed: () => controller.destroyed,
    isClosing: () => controller.closing,
    isFocused: () => !controller.destroyed && controller.focused,
    isViewingDownloads: () => !controller.destroyed && controller.viewingDownloads,
    publish: () => {
      controller.publishes++
    },
    dispose: () => {
      controller.disposedCount++
      controller.destroyed = true
    },
  }
  return controller
}

void test('isUiSender, resolveSender, and resolvePageSender enforce UI vs page isolation and reject destroyed windows', () => {
  const manager = new WindowManager<
    FakeProfile,
    FakeBrowserWindow,
    FakeWebContents,
    FakeWindowController
  >()
  const profileA: FakeProfile = { id: 'default' }
  const profileB: FakeProfile = { id: 'work' }
  const w1 = makeWindow(1, profileA, { tabs: [10], popups: [11] })
  const w2 = makeWindow(2, profileB, { tabs: [20], popups: [21] })
  manager.register(w1)
  manager.register(w2)

  for (const ui of [w1.chrome, w1.overlay, w1.droplist, w1.popupDroplist]) {
    assert.equal(manager.isUiSender(ui), true)
    assert.deepEqual(manager.resolveSender(ui), { controller: w1, profile: profileA })
    assert.equal(manager.resolvePageSender(ui), null)
  }
  for (const ui of [w2.chrome, w2.overlay, w2.droplist, w2.popupDroplist]) {
    assert.equal(manager.isUiSender(ui), true)
    assert.deepEqual(manager.resolveSender(ui), { controller: w2, profile: profileB })
    assert.equal(manager.resolvePageSender(ui), null)
  }

  const w1Tab = w1.tabs.get(10)
  const w1Popup = w1.popups.get(11)
  const w2Tab = w2.tabs.get(20)
  assert.ok(w1Tab && w1Popup && w2Tab)
  for (const [page, expected] of [
    [w1Tab, { controller: w1, profile: profileA }],
    [w1Popup, { controller: w1, profile: profileA }],
    [w2Tab, { controller: w2, profile: profileB }],
  ] as const) {
    assert.equal(manager.isUiSender(page), false)
    assert.equal(manager.resolveSender(page), null)
    assert.deepEqual(manager.resolvePageSender(page), expected)
  }

  const stranger = makeContents('stranger')
  assert.equal(manager.isUiSender(stranger), false)
  assert.equal(manager.resolveSender(stranger), null)
  assert.equal(manager.resolvePageSender(stranger), null)

  w1.destroyed = true
  assert.equal(manager.isUiSender(w1.chrome), false)
  assert.equal(manager.resolveSender(w1.chrome), null)
  assert.equal(manager.resolvePageSender(w1Tab), null)
  assert.equal(manager.isUiSender(w2.chrome), true)
})

void test('focusedOrLast tracks MRU focus, falls back on close, and never crosses profiles', () => {
  const manager = new WindowManager<
    FakeProfile,
    FakeBrowserWindow,
    FakeWebContents,
    FakeWindowController
  >()
  const profileA: FakeProfile = { id: 'default' }
  const profileB: FakeProfile = { id: 'work' }
  const w1 = makeWindow(1, profileA)
  const w2 = makeWindow(2, profileA)
  const w3 = makeWindow(3, profileB)
  manager.register(w1)
  manager.register(w2)
  manager.register(w3)

  manager.noteFocus(w1.id)
  assert.equal(manager.focusedOrLast(), w1)
  manager.noteFocus(w2.id)
  assert.equal(manager.focusedOrLast(), w2)
  assert.equal(manager.focusedOrLast('default'), w2)
  assert.equal(manager.focusedOrLast('work'), w3)

  manager.noteFocus(w3.id)
  assert.equal(manager.focusedOrLast(), w3)
  assert.equal(manager.focusedOrLast('default'), w2)
  assert.equal(manager.focusedOrLast('work'), w3)

  // Actively focused window wins over blurred MRU window.
  w1.focused = true
  assert.equal(manager.focusedOrLast('default'), w1)
  assert.equal(manager.focusedOrLast(), w1)
  w1.focused = false

  // Closing MRU window in profile A falls back to remaining profile A window.
  manager.unregister(w2.id)
  assert.equal(manager.focusedOrLast('default'), w1)

  // Destroying the only window in profile B must return null for profile B (never cross-profile).
  w3.destroyed = true
  assert.equal(manager.focusedOrLast('work'), null)
  assert.equal(manager.focusedOrLast('missing'), null)
  assert.equal(manager.focusedOrLast(), w1)
})

void test('closing windows are excluded from focusedOrLast and hasOtherOpenWindow', () => {
  const manager = new WindowManager<
    FakeProfile,
    FakeBrowserWindow,
    FakeWebContents,
    FakeWindowController
  >()
  const profileA: FakeProfile = { id: 'default' }
  const profileB: FakeProfile = { id: 'work' }
  const w1 = makeWindow(1, profileA, { focused: true })
  const w2 = makeWindow(2, profileA)
  const w3 = makeWindow(3, profileB)
  manager.register(w1)
  manager.register(w2)
  manager.register(w3)

  assert.equal(manager.focusedOrLast('default'), w1)
  assert.equal(manager.hasOtherOpenWindow('default', w1.id), true)
  assert.equal(manager.hasOtherOpenWindow('default', w2.id), true)

  // Marking the focused MRU window as closing skips it in favor of the open window.
  w1.closing = true
  assert.equal(manager.focusedOrLast('default'), w2)
  assert.equal(manager.focusedOrLast(), w2)
  assert.equal(manager.hasOtherOpenWindow('default', w1.id), true)
  assert.equal(manager.hasOtherOpenWindow('default', w2.id), false)

  // Once the remaining profile window is also closing, profile-scoped lookup returns null.
  w2.closing = true
  assert.equal(manager.focusedOrLast('default'), null)
  assert.equal(manager.focusedOrLast(), w3)
  assert.equal(manager.hasOtherOpenWindow('default', w1.id), false)
  assert.equal(manager.hasOtherOpenWindow('default', w2.id), false)
})

void test('byBrowserWindow, byScreen, and byPageId route across multiple windows and profiles', () => {
  const manager = new WindowManager<
    FakeProfile,
    FakeBrowserWindow,
    FakeWebContents,
    FakeWindowController
  >()
  const profileA: FakeProfile = { id: 'default' }
  const profileB: FakeProfile = { id: 'work' }
  const w1 = makeWindow(1, profileA, { tabs: [101], popups: [102] })
  const w2 = makeWindow(2, profileB, { tabs: [201], popups: [202] })
  manager.register(w1)
  manager.register(w2)

  assert.equal(manager.byBrowserWindow(w1.window), w1)
  assert.equal(manager.byBrowserWindow(w2.window), w2)
  assert.equal(manager.byBrowserWindow({ label: 'unknown' }), null)

  const tab1 = w1.tabs.get(101)
  const popup1 = w1.popups.get(102)
  const tab2 = w2.tabs.get(201)
  assert.ok(tab1 && popup1 && tab2)
  assert.equal(manager.byScreen(w1.chrome), w1)
  assert.equal(manager.byScreen(w1.overlay), w1)
  assert.equal(manager.byScreen(w1.droplist), w1)
  assert.equal(manager.byScreen(tab1), w1)
  assert.equal(manager.byScreen(popup1), w1)
  assert.equal(manager.byScreen(tab2), w2)
  assert.equal(manager.byScreen(makeContents('untracked')), null)

  assert.equal(manager.byPageId(101), w1)
  assert.equal(manager.byPageId(102), w1)
  assert.equal(manager.byPageId(201), w2)
  assert.equal(manager.byPageId(202), w2)
  assert.equal(manager.byPageId(999), null)

  w2.destroyed = true
  assert.equal(manager.byBrowserWindow(w2.window), null)
  assert.equal(manager.byScreen(w2.chrome), null)
  assert.equal(manager.byScreen(tab2), null)
  assert.equal(manager.byPageId(201), null)
})

void test('publishProfile, isViewingDownloads, and onLastProfileWindowClosed isolate profiles and lifecycle', () => {
  const closedProfiles: string[] = []
  let nextId = 1
  const manager = new WindowManager<
    FakeProfile,
    FakeBrowserWindow,
    FakeWebContents,
    FakeWindowController
  >({
    createWindow: (profile) => makeWindow(nextId++, profile),
    onLastProfileWindowClosed: (profile) => {
      closedProfiles.push(profile.id)
    },
  })
  const profileA: FakeProfile = { id: 'default' }
  const profileB: FakeProfile = { id: 'work' }
  const w1 = manager.openWindow(profileA)
  const w2 = manager.openWindow(profileA)
  const w3 = manager.openWindow(profileB)

  manager.publishProfile('default')
  assert.deepEqual([w1.publishes, w2.publishes, w3.publishes], [1, 1, 0])
  manager.publishAll()
  assert.deepEqual([w1.publishes, w2.publishes, w3.publishes], [2, 2, 1])

  assert.equal(manager.isViewingDownloads('default'), false)
  w2.viewingDownloads = true
  assert.equal(manager.isViewingDownloads('default'), true)
  assert.equal(manager.isViewingDownloads('work'), false)

  // Closing window 1 of 2 keeps window 2 intact and does not fire onLastProfileWindowClosed.
  assert.equal(manager.hasOtherOpenWindow('default', w1.id), true)
  manager.unregister(w1.id)
  assert.deepEqual(closedProfiles, [])
  assert.deepEqual(manager.windowsForProfile('default'), [w2])
  assert.equal(manager.hasOtherOpenWindow('default', w2.id), false)

  // Closing the last window of profile A triggers onLastProfileWindowClosed once.
  manager.unregister(w2.id)
  assert.deepEqual(closedProfiles, ['default'])
  assert.deepEqual(manager.windowsForProfile('default'), [])
  assert.deepEqual(manager.windowsForProfile('work'), [w3])

  // Re-opening and destroying two windows before unregistering fires the callback once.
  const w4 = manager.openWindow(profileA)
  const w5 = manager.openWindow(profileA)
  w4.destroyed = true
  w5.destroyed = true
  manager.unregister(w4.id)
  manager.unregister(w5.id)
  assert.deepEqual(closedProfiles, ['default', 'default'])

  // Idempotent teardown disposes remaining windows and blocks post-dispose registration.
  manager.dispose()
  manager.dispose()
  assert.equal(w3.disposedCount, 1)
  assert.equal(manager.size, 0)
  assert.deepEqual(closedProfiles, ['default', 'default'])
  assert.throws(() => manager.openWindow(profileB), /WindowManager is disposed/)
  assert.throws(() => {
    manager.register(makeWindow(99, profileB))
  }, /WindowManager is disposed/)
})
