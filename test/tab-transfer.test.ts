import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import {
  ProfileTabHost,
  type TabHostedWindow,
  type TabPageLike,
  type WindowTabsLike,
} from '../src/main/agents/tab-host.ts'
import { AgentList } from '../src/main/agents/agents.ts'
import type { PermissionPageLike, PermissionSessionLike } from '../src/main/permissions.ts'
import {
  PrivateSessionTracker,
  ProfileContext,
  type PrivateSessionLike,
  type TabAccount,
} from '../src/main/profile-context.ts'
import type { WindowBounds } from '../src/main/saved-tabs.ts'
import type { Cipher } from '../src/main/vault/vault.ts'
import {
  WindowManager,
  type ManagedWindow,
  type TransferableTabLike,
  type WindowProfileLike,
} from '../src/main/window-manager.ts'
import { insertTabIdAt, type TabOrderItem } from '../src/shared/tab-order.ts'
import type { TabState } from '../src/shared/types.ts'

const noop = (): void => undefined

const cipher: Cipher = {
  problem: () => Promise.resolve(null),
  encrypt: (text) => Promise.resolve(Buffer.from(Buffer.from(text).map((byte) => byte ^ 0x5a))),
  decrypt: (data) => Promise.resolve(Buffer.from(data.map((byte) => byte ^ 0x5a)).toString()),
}

function tempDir(t: TestContext, prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })
  return root
}

interface FakePrivateSession extends PrivateSessionLike, PermissionSessionLike<FakePermPage> {
  readonly label: string
  clearDataCalls: number
}

interface FakePermPage extends PermissionPageLike {
  readonly session: FakePrivateSession
}

function makePrivateSession(label: string): FakePrivateSession {
  const own: FakePrivateSession = {
    label,
    clearDataCalls: 0,
    isPersistent: () => false,
    on: noop,
    downloadURL: noop,
    setPermissionCheckHandler: noop,
    setPermissionRequestHandler: noop,
    clearData: () => {
      own.clearDataCalls++
      return Promise.resolve()
    },
  }
  return own
}

void test('ProfileContext private session refcounting survives transfer and wipes once at zero', (t) => {
  const dir = tempDir(t, 'fresta-priv-ref-')
  const endedSessions: FakePrivateSession[] = []
  const profile = new ProfileContext<string, FakePermPage, { dispose(): void }, FakePrivateSession>(
    {
      agentList: new AgentList(),
      id: 'default',
      dataDir: dir,
      cipher,
      clipboard: { readText: () => Promise.resolve(''), writeText: () => Promise.resolve() },
      isOwner: () => Promise.resolve(true),
      downloadDeps: {
        agentFolder: () => join(dir, 'downloads-agent'),
        userDownloadsFolder: () => join(dir, 'downloads'),
        openPath: () => Promise.resolve(''),
        showItemInFolder: noop,
        writeClipboard: () => Promise.resolve(),
      },
      host: {
        onPrivateSessionEnd: (own) => {
          endedSessions.push(own)
        },
      },
    },
  )
  t.after(() => {
    profile.dispose()
  })

  const services = profile.tabServices
  const priv = makePrivateSession('apart-tab-1')

  // Window A creates a private tab and records private per-session state.
  services.markPrivateSession(priv)
  assert.equal(services.isPrivateSession(priv), true)
  assert.equal(services.privateSessionCount(priv), 0)
  assert.equal(services.retainPrivateSession(priv), 1)
  profile.privateAdBlock.toggle(priv, 'news.test')
  profile.certificates.allow(priv, 'https://bad.test', 'sha256/ABC', false)

  // Live transfer to Window B retains BEFORE releasing source hold (1 -> 2 -> 1), never wiping.
  assert.equal(services.retainPrivateSession(priv), 2)
  assert.equal(services.releasePrivateSession(priv), false)
  assert.equal(services.privateSessionCount(priv), 1)
  assert.equal(priv.clearDataCalls, 0)
  assert.deepEqual(endedSessions, [])
  assert.equal(profile.privateAdBlock.has(priv, 'news.test'), true)
  assert.equal(profile.certificates.isAllowed(priv, 'https://bad.test', 'sha256/ABC', false), true)

  // Multi-tab private session across Window A (2 tabs) and Window B (1 tab): closing Window A drops 3 -> 1.
  assert.equal(services.retainPrivateSession(priv), 2)
  assert.equal(services.retainPrivateSession(priv), 3)
  assert.equal(services.releasePrivateSession(priv), false)
  assert.equal(services.releasePrivateSession(priv), false)
  assert.equal(services.privateSessionCount(priv), 1)
  assert.equal(priv.clearDataCalls, 0)

  // Closing the final private tab in Window B drops 1 -> 0 and triggers forgetSession + clearData ONCE.
  assert.equal(services.releasePrivateSession(priv), true)
  assert.equal(services.privateSessionCount(priv), 0)
  assert.equal(services.isPrivateSession(priv), false)
  assert.equal(priv.clearDataCalls, 1)
  assert.deepEqual(endedSessions, [priv])
  assert.equal(profile.privateAdBlock.has(priv, 'news.test'), false)
  assert.equal(profile.certificates.isAllowed(priv, 'https://bad.test', 'sha256/ABC', false), false)

  // Releasing again at 0 is an idempotent no-op.
  assert.equal(services.releasePrivateSession(priv), false)
  assert.equal(priv.clearDataCalls, 1)
  assert.equal(endedSessions.length, 1)
})

void test('insertTabIdAt clamps cross-window drop index to pinned, agent-group, and normal zones', () => {
  const byId = new Map<number, TabOrderItem>([
    [1, { id: 1, agentId: null, pinned: true }],
    [2, { id: 2, agentId: null, pinned: true }],
    [10, { id: 10, agentId: 'agent-a', pinned: false }],
    [20, { id: 20, agentId: 'agent-b', pinned: false }],
    [30, { id: 30, agentId: null, pinned: false }],
    [31, { id: 31, agentId: null, pinned: false }],
  ])
  const base = [1, 2, 10, 20, 30, 31]

  // Normal tab dropped in pinned area clamps to start of normal zone; in-zone index is honored.
  byId.set(32, { id: 32, agentId: null, pinned: false })
  assert.deepEqual(insertTabIdAt(base, byId, 32, 0), [1, 2, 10, 20, 32, 30, 31])
  assert.deepEqual(insertTabIdAt(base, byId, 32, 5), [1, 2, 10, 20, 30, 32, 31])
  assert.deepEqual(insertTabIdAt(base, byId, 32), [1, 2, 10, 20, 30, 31, 32])

  // Pinned tab dropped in normal area clamps to end of pinned zone.
  byId.set(3, { id: 3, agentId: null, pinned: true })
  assert.deepEqual(insertTabIdAt(base, byId, 3, 99), [1, 2, 3, 10, 20, 30, 31])
  assert.deepEqual(insertTabIdAt(base, byId, 3, 0), [3, 1, 2, 10, 20, 30, 31])

  // Agent tab clamps strictly within its owner's group when that agent already has tabs here.
  byId.set(11, { id: 11, agentId: 'agent-a', pinned: false })
  assert.deepEqual(insertTabIdAt(base, byId, 11, 0), [1, 2, 11, 10, 20, 30, 31])
  assert.deepEqual(insertTabIdAt(base, byId, 11, 99), [1, 2, 10, 11, 20, 30, 31])

  // New agentId dropped mid-group snaps to the group boundary and never splits `[agent-a, agent-a]`.
  byId.set(21, { id: 21, agentId: 'agent-b', pinned: false })
  byId.set(25, { id: 25, agentId: 'agent-c', pinned: false })
  const multiGroup = [1, 2, 10, 11, 20, 21, 30, 31]
  assert.deepEqual(insertTabIdAt(multiGroup, byId, 25, 3), [1, 2, 10, 11, 25, 20, 21, 30, 31])
  assert.deepEqual(insertTabIdAt(multiGroup, byId, 25, 5), [1, 2, 10, 11, 20, 21, 25, 30, 31])
  assert.deepEqual(insertTabIdAt(multiGroup, byId, 25, 4), [1, 2, 10, 11, 25, 20, 21, 30, 31])
  assert.deepEqual(insertTabIdAt(multiGroup, byId, 25, 0), [1, 2, 25, 10, 11, 20, 21, 30, 31])
})

interface FakeSession {
  readonly id: string
}

interface FakePage extends TabPageLike<FakeSession> {
  readonly id: number
  destroyed: boolean
}

interface FakeWin {
  readonly id: number
  destroyed: boolean
  focused: boolean
  bounds: WindowBounds | undefined
}

interface FakeTabRecord {
  readonly id: number
  readonly page: FakePage
  owner: string | undefined
  pinned: boolean
  account: TabAccount | undefined
  privateSession: FakeSession | null
}

interface FakeTransferred extends TransferableTabLike {
  readonly record: FakeTabRecord
  readonly sourceIndex: number
  readonly wasActive: boolean
  releasePrivateHold(): void
}

interface FakeTransferWindow
  extends
    ManagedWindow<WindowProfileLike, FakeWin, FakePage, FakeTransferred>,
    TabHostedWindow<WindowProfileLike, FakePage, FakeWin> {
  readonly tabs: WindowTabsLike<FakePage, FakeWin> & {
    order: number[]
    activeId: number | null
    releasedIds: number[]
    closedIds: number[]
    addTab: (rec: FakeTabRecord) => void
  }
  readonly preparedTabIds: number[]
  readonly discardedTabIds: number[]
  afterAdoptedCount: number
  closedIfEmptyCount: number
  failNextAdopt: 'none' | 'return-false' | 'throw' | 'throw-on-refresh'
  throwOnDiscardClose: boolean
  closeOnNextDetach: boolean
  closing: boolean
  destroyed: boolean
}

const BASE_TAB: Omit<TabState, 'id' | 'agentId' | 'isPrivate' | 'pinned' | 'account'> = {
  title: 'Example',
  url: 'https://example.test',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  error: null,
  security: 'secure',
  certificateError: null,
  icon: 0,
  blocked: 0,
  adBlockPaused: false,
  audible: false,
  muted: false,
  zoomPercent: 100,
}

const describeRecord = (rec: FakeTabRecord): TabState => ({
  ...BASE_TAB,
  id: rec.id,
  agentId: rec.owner ?? null,
  account: rec.account?.isPrivate ? null : (rec.account?.name ?? null),
  isPrivate: rec.account?.isPrivate === true,
  pinned: rec.pinned,
})

function makeTransferWindow(
  id: number,
  profile: WindowProfileLike,
  deps: {
    readonly privateSessions: PrivateSessionTracker<FakeSession>
    readonly onPrivateEnd: (session: FakeSession) => void
    readonly onFocus: (windowId: number) => void
    readonly events: string[]
    readonly nextTabId: () => number
    readonly bounds?: WindowBounds | undefined
    readonly focused?: boolean
  },
): FakeTransferWindow {
  const win: FakeWin = {
    id,
    destroyed: false,
    focused: deps.focused ?? false,
    bounds: deps.bounds,
  }
  const records = new Map<number, FakeTabRecord>()
  const order: number[] = []
  let activeId: number | null = null

  const orderMap = (): Map<number, TabOrderItem> =>
    new Map(
      [...records.values()].map((rec) => [
        rec.id,
        { id: rec.id, agentId: rec.owner ?? null, pinned: rec.pinned },
      ]),
    )

  const releasePrivate = (session: FakeSession): void => {
    if (deps.privateSessions.release(session)) deps.onPrivateEnd(session)
  }

  const tabs: FakeTransferWindow['tabs'] = {
    order,
    get activeId() {
      return activeId
    },
    set activeId(next) {
      activeId = next
    },
    releasedIds: [],
    closedIds: [],
    privateAdBlock: { has: () => false },
    get state() {
      return {
        tabs: order
          .map((tabId) => records.get(tabId))
          .filter((rec): rec is FakeTabRecord => rec !== undefined)
          .map(describeRecord),
        activeId,
      }
    },
    addTab: (rec) => {
      records.set(rec.id, rec)
      if (rec.privateSession !== null) deps.privateSessions.retain(rec.privateSession)
      const next = insertTabIdAt(order, orderMap(), rec.id)
      order.splice(0, order.length, ...next)
      activeId ??= rec.id
    },
    ownerOf: (tabId) => records.get(tabId)?.owner,
    ownedBy: (agentId) => order.filter((tabId) => records.get(tabId)?.owner === agentId),
    contentsOf: (tabId) => {
      const page = records.get(tabId)?.page
      return page && !page.destroyed ? page : undefined
    },
    stateOf: (tabId) => {
      const rec = records.get(tabId)
      return rec ? describeRecord(rec) : undefined
    },
    accountOf: (tabId) => records.get(tabId)?.account,
    windowOf: (tabId) => (records.has(tabId) && !win.destroyed ? win : undefined),
    isPrivate: (tabId) => records.get(tabId)?.account?.isPrivate === true,
    isOnScreen: (tabId) => activeId === tabId && records.has(tabId),
    isLastSeen: () => false,
    isAdBlockAllowlisted: () => false,
    openFor: (agentId, account) => {
      const tabId = deps.nextTabId()
      const session: FakeSession = { id: account?.id ?? 'persist:default' }
      tabs.addTab({
        id: tabId,
        page: { id: tabId, session, destroyed: false, isDestroyed: () => false },
        owner: agentId,
        pinned: false,
        account,
        privateSession: account?.isPrivate ? session : null,
      })
      return Promise.resolve(tabId)
    },
    close: (tabId) => {
      const rec = records.get(tabId)
      if (!rec) return
      records.delete(tabId)
      const idx = order.indexOf(tabId)
      if (idx !== -1) order.splice(idx, 1)
      rec.page.destroyed = true
      tabs.closedIds.push(tabId)
      if (rec.privateSession !== null) releasePrivate(rec.privateSession)
      if (activeId === tabId) activeId = order.at(-1) ?? null
    },
    release: (tabId) => {
      const rec = records.get(tabId)
      if (!rec || rec.owner === undefined) return
      rec.owner = undefined
      tabs.releasedIds.push(tabId)
    },
    blockAgentCertificate: () => false,
    openerOf: () => undefined,
  }

  const ctrl: FakeTransferWindow = {
    id,
    profile,
    window: win,
    tabs,
    preparedTabIds: [],
    discardedTabIds: [],
    afterAdoptedCount: 0,
    closedIfEmptyCount: 0,
    failNextAdopt: 'none',
    throwOnDiscardClose: false,
    closeOnNextDetach: false,
    closing: false,
    destroyed: false,
    get tabCount() {
      return records.size
    },
    get hasNoTabs() {
      return records.size === 0
    },
    ownsUiSender: () => false,
    ownsPageSender: (sender) => !ctrl.isDestroyed() && tabs.contentsOf(sender.id) === sender,
    hasPageId: (pageId) => !ctrl.isDestroyed() && records.has(pageId),
    isDestroyed: () => ctrl.destroyed || win.destroyed,
    isClosing: () => ctrl.closing,
    isFocused: () => !ctrl.isDestroyed() && win.focused,
    isViewingDownloads: () => false,
    publish: noop,
    dispose: () => {
      if (ctrl.destroyed) return
      ctrl.destroyed = true
      win.destroyed = true
      const remaining = [...records.values()]
      records.clear()
      order.splice(0, order.length)
      activeId = null
      for (const rec of remaining) {
        rec.page.destroyed = true
        if (rec.privateSession !== null) releasePrivate(rec.privateSession)
      }
    },
    prepareTabForTransfer: (tabId) => {
      ctrl.preparedTabIds.push(tabId)
    },
    detachTabForTransfer: (tabId) => {
      const rec = records.get(tabId)
      if (!rec || ctrl.isDestroyed()) return null
      const sourceIndex = order.indexOf(tabId)
      const wasActive = activeId === tabId
      records.delete(tabId)
      if (sourceIndex !== -1) order.splice(sourceIndex, 1)
      if (wasActive) activeId = order.at(-1) ?? null
      if (ctrl.closeOnNextDetach) {
        ctrl.closeOnNextDetach = false
        ctrl.closing = true
      }
      let released = false
      return {
        id: tabId,
        record: rec,
        sourceIndex,
        wasActive,
        releasePrivateHold: () => {
          if (released || rec.privateSession === null) return
          released = true
          releasePrivate(rec.privateSession)
        },
      }
    },
    adoptTransferredTab: (transferred, options) => {
      if (ctrl.failNextAdopt === 'return-false') {
        ctrl.failNextAdopt = 'none'
        return false
      }
      if (ctrl.failNextAdopt === 'throw') {
        ctrl.failNextAdopt = 'none'
        throw new Error('Synthetic adoption failure')
      }
      if (ctrl.isDestroyed() || records.has(transferred.id)) return false
      const rec = transferred.record
      const prevOrder = [...order]
      const prevActiveId = activeId
      let retained = false
      try {
        if (rec.privateSession !== null) {
          deps.privateSessions.retain(rec.privateSession)
          retained = true
        }
        records.set(rec.id, rec)
        const next = insertTabIdAt(order, orderMap(), rec.id, options?.index)
        order.splice(0, order.length, ...next)
        if (options?.activate !== false || activeId === null) activeId = rec.id
        if (ctrl.failNextAdopt === 'throw-on-refresh') {
          ctrl.failNextAdopt = 'none'
          throw new Error('Synthetic refresh failure')
        }
        transferred.releasePrivateHold()
        deps.events.push(`w${id}:adopt:${rec.id}`)
        return true
      } catch {
        records.delete(rec.id)
        order.splice(0, order.length, ...prevOrder)
        activeId = prevActiveId
        if (retained && rec.privateSession !== null) releasePrivate(rec.privateSession)
        return false
      }
    },
    discardTransferredTab: (transferred) => {
      ctrl.discardedTabIds.push(transferred.id)
      try {
        if (ctrl.throwOnDiscardClose) {
          ctrl.throwOnDiscardClose = false
          throw new Error('Synthetic page.close failure')
        }
        transferred.record.page.destroyed = true
      } finally {
        transferred.releasePrivateHold()
      }
    },
    afterTabAdopted: () => {
      ctrl.afterAdoptedCount++
      deps.onFocus(id)
      deps.events.push(`w${id}:afterAdopted`)
    },
    closeIfEmptyAfterTransfer: () => {
      ctrl.closedIfEmptyCount++
      deps.events.push(`w${id}:closeIfEmpty`)
      ctrl.dispose()
    },
  }
  return ctrl
}

void test('WindowManager.transferTab enforces profile isolation, preserves metadata and routing, closes emptied source after adopt, and rolls back cleanly', () => {
  const profileA: WindowProfileLike = { id: 'default' }
  const profileB: WindowProfileLike = { id: 'work' }
  const privateSessions = new PrivateSessionTracker<FakeSession>()
  const erased: FakeSession[] = []
  const events: string[] = []
  let nextWinId = 1
  let nextTabId = 100
  const createdForTransfer: FakeTransferWindow[] = []
  const allWindows: FakeTransferWindow[] = []
  const focusOnly = (windowId: number): void => {
    for (const candidate of allWindows) {
      candidate.window.focused = candidate.id === windowId
    }
  }

  const manager = new WindowManager<
    WindowProfileLike,
    FakeWin,
    FakePage,
    FakeTransferWindow,
    undefined,
    FakeTransferred
  >({
    createWindowForTransfer: (profile, _source, tab, bounds) => {
      const fresh = makeTransferWindow(nextWinId++, profile, {
        privateSessions,
        onPrivateEnd: (own) => erased.push(own),
        onFocus: focusOnly,
        events,
        nextTabId: () => nextTabId++,
        bounds,
        focused: true,
      })
      allWindows.push(fresh)
      manager.register(fresh)
      if (!fresh.adoptTransferredTab?.(tab, { activate: true })) {
        manager.unregister(fresh.id)
        fresh.dispose()
        return null
      }
      createdForTransfer.push(fresh)
      return fresh
    },
  })

  const makeDeps = (focused = false) => ({
    privateSessions,
    onPrivateEnd: (own: FakeSession) => {
      erased.push(own)
    },
    onFocus: focusOnly,
    events,
    nextTabId: () => nextTabId++,
    focused,
  })

  const w1 = makeTransferWindow(nextWinId++, profileA, makeDeps(true))
  const w2 = makeTransferWindow(nextWinId++, profileA, makeDeps(false))
  const wWork = makeTransferWindow(nextWinId++, profileB, makeDeps(false))
  allWindows.push(w1, w2, wWork)
  manager.register(w1)
  manager.register(w2)
  manager.register(wWork)

  const host = new ProfileTabHost<WindowProfileLike, FakePage, FakeWin, FakeTransferWindow>(
    profileA.id,
    manager,
    () => null,
  )

  const privSession: FakeSession = { id: 'apart-priv-1' }
  const makeRec = (
    overrides: Partial<FakeTabRecord> & { id: number; session?: FakeSession },
  ): FakeTabRecord => {
    const sess = overrides.session ?? { id: 'persist:default' }
    const page: FakePage = {
      id: overrides.id,
      session: sess,
      destroyed: false,
      isDestroyed: () => page.destroyed,
    }
    return {
      id: overrides.id,
      page,
      owner: overrides.owner,
      pinned: overrides.pinned ?? false,
      account: overrides.account,
      privateSession: overrides.privateSession ?? null,
    }
  }

  // Seed w1 with: pinned tab (101), agent tab (102), private tab (103); w2 with sole tab (201).
  const accountSaved: TabAccount = { id: 'acct-1', name: 'Work Mail' }
  const accountPriv: TabAccount = { id: 'priv-1', name: '', isTemporary: true, isPrivate: true }
  w1.tabs.addTab(makeRec({ id: 101, pinned: true, account: accountSaved }))
  w1.tabs.addTab(makeRec({ id: 102, owner: 'agent-1' }))
  w1.tabs.addTab(
    makeRec({ id: 103, session: privSession, account: accountPriv, privateSession: privSession }),
  )
  w2.tabs.addTab(makeRec({ id: 201 }))
  wWork.tabs.addTab(makeRec({ id: 301 }))

  // 1. Cross-profile transfer is strictly refused without touching state or refcounts.
  assert.equal(manager.transferTab(w1.id, 103, { kind: 'window', windowId: wWork.id }), false)
  assert.equal(w1.hasPageId(103), true)
  assert.equal(wWork.hasPageId(103), false)
  assert.equal(privateSessions.countOf(privSession), 1)
  assert.equal(erased.length, 0)

  // 2. Same-window transfer is refused as a no-op.
  assert.equal(manager.transferTab(w1.id, 101, { kind: 'window', windowId: w1.id }), false)

  // 3. Moving sole tab of w2 to a new window is refused as a no-op.
  assert.equal(manager.transferTab(w2.id, 201, { kind: 'new' }), false)
  assert.equal(createdForTransfer.length, 0)
  assert.equal(w2.hasPageId(201), true)

  // 4. Transferring private tab (103) from w1 -> w2 preserves metadata & refcount (never dips to 0).
  assert.equal(manager.transferTab(w1.id, 103, { kind: 'window', windowId: w2.id, index: 0 }), true)
  assert.equal(w1.hasPageId(103), false)
  assert.equal(w2.hasPageId(103), true)
  assert.deepEqual(w2.tabs.order, [103, 201])
  assert.equal(w2.tabs.isPrivate(103), true)
  assert.equal(privateSessions.countOf(privSession), 1)
  assert.equal(erased.length, 0)
  assert.equal(w1.preparedTabIds.includes(103), true)
  assert.equal(w2.afterAdoptedCount, 1)
  assert.equal(manager.focusedOrLast('default'), w2)

  // 5. Transferring agent tab (102) from w1 -> w2 updates ProfileTabHost dynamic routing seamlessly.
  assert.equal(host.windowOf(102), w1.window)
  assert.equal(manager.transferTab(w1.id, 102, { kind: 'window', windowId: w2.id }), true)
  assert.equal(host.windowOf(102), w2.window)
  assert.deepEqual(host.ownedBy('agent-1'), [102])
  host.release(102)
  assert.deepEqual(w2.tabs.releasedIds, [102])

  // 6. Transferring pinned tab (101, now sole tab in w1) to w2 preserves pinned/account & closes w1 ONLY AFTER adoption.
  events.splice(0, events.length)
  assert.equal(
    manager.transferTab(w1.id, 101, { kind: 'window', windowId: w2.id, index: 99 }),
    true,
  )
  assert.deepEqual(events, [
    `w${w2.id}:adopt:101`,
    `w${w2.id}:afterAdopted`,
    `w${w1.id}:closeIfEmpty`,
  ])
  assert.equal(w1.closedIfEmptyCount, 1)
  assert.equal(w1.isDestroyed(), true)
  assert.equal(w2.tabs.stateOf(101)?.pinned, true)
  assert.equal(w2.tabs.accountOf(101)?.id, accountSaved.id)
  // Pinned tab clamped strictly to pinned zone at index 0.
  assert.equal(w2.tabs.order[0], 101)
  manager.unregister(w1.id)

  // 7. Transferring a tab to 'new' window (w2 has 4 tabs) materializes a window with requested bounds.
  const bounds: WindowBounds = { x: 140, y: 120, width: 1100, height: 760 }
  assert.equal(manager.transferTab(w2.id, 103, { kind: 'new', bounds }), true)
  const [wNew] = createdForTransfer
  assert.ok(wNew !== undefined)
  assert.deepEqual(wNew.window.bounds, bounds)
  assert.equal(wNew.hasPageId(103), true)
  assert.equal(w2.hasPageId(103), false)
  assert.equal(privateSessions.countOf(privSession), 1)
  assert.equal(erased.length, 0)

  // 8. Adoption failure (both return false and throw) rolls back to source at its original index with zero leak.
  const originalOrder = [...w2.tabs.order]
  wNew.failNextAdopt = 'return-false'
  assert.equal(manager.transferTab(w2.id, 101, { kind: 'window', windowId: wNew.id }), false)
  assert.deepEqual(w2.tabs.order, originalOrder)
  assert.equal(w2.isDestroyed(), false)

  wNew.failNextAdopt = 'throw'
  assert.equal(manager.transferTab(w2.id, 201, { kind: 'window', windowId: wNew.id }), false)
  assert.deepEqual(w2.tabs.order, originalOrder)
  assert.equal(w2.isDestroyed(), false)

  // 8b. A post-retain `#refresh()` throw drops only destination's retain (`2 -> 1`), preserving source hold on rollback.
  w2.failNextAdopt = 'throw-on-refresh'
  assert.equal(manager.transferTab(wNew.id, 103, { kind: 'window', windowId: w2.id }), false)
  assert.equal(wNew.hasPageId(103), true)
  assert.equal(w2.hasPageId(103), false)
  assert.equal(privateSessions.countOf(privSession), 1)
  assert.equal(erased.length, 0)

  // 9. When BOTH target adoption fails AND source dies mid-transfer, discardTransferredTab cleans up the private hold.
  w2.failNextAdopt = 'return-false'
  wNew.closeOnNextDetach = true
  assert.equal(manager.transferTab(wNew.id, 103, { kind: 'window', windowId: w2.id }), false)
  assert.deepEqual(wNew.discardedTabIds, [103])
  assert.equal(privateSessions.countOf(privSession), 0)
  assert.deepEqual(erased, [privSession])

  // 10. Even if `page.close()` throws inside `discardTransferredTab`, `finally` still releases the private hold.
  const privSession2: FakeSession = { id: 'apart-priv-2' }
  const wDiscard = makeTransferWindow(nextWinId++, profileA, makeDeps(false))
  allWindows.push(wDiscard)
  manager.register(wDiscard)
  wDiscard.tabs.addTab(
    makeRec({ id: 104, session: privSession2, account: accountPriv, privateSession: privSession2 }),
  )
  w2.failNextAdopt = 'return-false'
  wDiscard.closeOnNextDetach = true
  wDiscard.throwOnDiscardClose = true
  assert.throws(
    () => manager.transferTab(wDiscard.id, 104, { kind: 'window', windowId: w2.id }),
    /Synthetic page\.close failure/,
  )
  assert.equal(manager.isTransferring, false)
  assert.deepEqual(wDiscard.discardedTabIds, [104])
  assert.equal(privateSessions.countOf(privSession2), 0)
  assert.deepEqual(erased, [privSession, privSession2])

  manager.dispose()
})
