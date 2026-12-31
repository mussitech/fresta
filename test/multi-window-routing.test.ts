import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  ProfileTabHost,
  type TabHostedWindow,
  type TabPageLike,
  type WindowTabsLike,
} from '../src/main/agents/tab-host.ts'
import { isViewingDownloads, type DownloadsViewWindow } from '../src/main/downloads.ts'
import {
  Permissions,
  type PermissionPageLike,
  type PermissionSessionLike,
} from '../src/main/permissions.ts'
import type { TabAccount } from '../src/main/profile-context.ts'
import { LoginDesk, type FileRules, type LoginOwnerResolver } from '../src/main/vault/login-desk.ts'
import { Vault, type Cipher } from '../src/main/vault/vault.ts'
import {
  WindowManager,
  type ManagedWindow,
  type WindowProfileLike,
} from '../src/main/window-manager.ts'
import type { TabState } from '../src/shared/types.ts'

const cipher: Cipher = {
  problem: () => Promise.resolve(null),
  encrypt: (text) => Promise.resolve(Buffer.from(Buffer.from(text).map((byte) => byte ^ 0x5a))),
  decrypt: (data) => Promise.resolve(Buffer.from(data.map((byte) => byte ^ 0x5a)).toString()),
}

const agentA = {
  id: 'agent-1',
  client: 'claude-code',
  folder: '~/shop',
  name: 'Claude',
  title: 'Claude',
}

interface FakePermSession extends PermissionSessionLike<FakePermPage> {
  requestHandler: Parameters<PermissionSessionLike<FakePermPage>['setPermissionRequestHandler']>[0]
}

interface FakePermPage extends PermissionPageLike {
  readonly id: number
  readonly session: FakePermSession
}

function makePermSession(): FakePermSession {
  const own: FakePermSession = {
    requestHandler: null,
    isPersistent: () => true,
    setPermissionCheckHandler: () => undefined,
    setPermissionRequestHandler: (handler) => {
      own.requestHandler = handler
    },
  }
  return own
}

function makePermPage(id: number, session: FakePermSession): FakePermPage {
  return {
    id,
    session,
    isDestroyed: () => false,
    send: () => undefined,
    once: () => undefined,
    off: () => undefined,
  }
}

void test('Permissions.promptFor isolates prompts per window, guards cross-window answers, and drops on close', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-mw-perm-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  const behind = new Set<number>()
  const session = makePermSession()
  const page1 = makePermPage(11, session)
  const page2 = makePermPage(22, session)
  const ownsWin1 = (page: FakePermPage): boolean => page === page1
  const ownsWin2 = (page: FakePermPage): boolean => page === page2

  const permissions = new Permissions<FakePermPage>(
    join(root, 'permissions.json'),
    (page) => behind.has(page.id),
    () => undefined,
    { getAllPages: () => [page1, page2], systemAllows: () => Promise.resolve(true) },
  )
  t.after(() => {
    permissions.dispose()
  })
  permissions.watch(session)
  assert.ok(session.requestHandler !== null)

  let settled2: boolean | null = null
  session.requestHandler(
    page2,
    'notifications',
    (allowed) => {
      settled2 = allowed
    },
    { requestingUrl: 'https://chat.test/room' },
  )

  // Window 2 prompt is visible ONLY on Window 2, never on Window 1.
  assert.equal(permissions.promptFor(ownsWin1), null)
  const prompt2 = permissions.promptFor(ownsWin2)
  assert.ok(prompt2 !== null)
  assert.equal(prompt2.origin, 'https://chat.test')

  // Backgrounding the tab in Window 2 hides the prompt on Window 2 without moving it to Window 1.
  behind.add(page2.id)
  assert.equal(permissions.promptFor(ownsWin2), null)
  behind.delete(page2.id)
  assert.equal(permissions.promptFor(ownsWin2)?.id, prompt2.id)

  // Window 1 cannot answer Window 2's prompt.
  await permissions.answer(prompt2.id, 'always', ownsWin1)
  assert.equal(settled2, null)
  assert.equal(permissions.promptFor(ownsWin2)?.id, prompt2.id)

  // A concurrent prompt on Window 1 stays isolated and survives Window 2 closing.
  let settled1: boolean | null = null
  session.requestHandler(
    page1,
    'geolocation',
    (allowed) => {
      settled1 = allowed
    },
    { requestingUrl: 'https://maps.test' },
  )
  assert.equal(permissions.promptFor(ownsWin1)?.origin, 'https://maps.test')
  assert.equal(permissions.promptFor(ownsWin2)?.origin, 'https://chat.test')

  // Closing Window 2 denies and removes Window 2's prompt without affecting Window 1.
  permissions.dropFor(ownsWin2)
  assert.equal(settled2, false)
  assert.equal(permissions.promptFor(ownsWin2), null)
  assert.equal(settled1, null)
  assert.equal(permissions.promptFor(ownsWin1)?.origin, 'https://maps.test')
})

void test('LoginDesk isolates page-bound prompts/offers/drafts per window, anchors tabless requests to fallback, and drops cleanly on close', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-mw-desk-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  const vault = new Vault(join(root, 'accounts'), cipher)
  const login = await vault.save({
    origin: 'https://shop.test',
    name: 'admin',
    username: 'ana@shop.test',
    kind: 'password',
    password: 'correct horse',
    code: '',
  })
  const allowedFiles = new Set<string>()
  const fileRules: FileRules = {
    takesFiles: (origin) => allowedFiles.has(origin),
    takeFiles: (origin) => {
      allowedFiles.add(origin)
    },
  }
  const desk = new LoginDesk(
    vault,
    () => undefined,
    () => undefined,
    () => false,
    fileRules,
  )
  t.after(() => {
    desk.dispose()
  })

  const tabOwners = new Map<number, number>([
    [10, 1],
    [20, 2],
  ])
  const resolveOwner: LoginOwnerResolver = (target) => {
    if (target.tabId !== undefined) return tabOwners.get(target.tabId) ?? null
    return target.windowId ?? null
  }
  let focusedWindow: number | null = 1

  // Page-bound prompts (`allow` on Tab 10 / Win 1, `allowFiles` on Tab 20 / Win 2) stay strictly on their window.
  const usePromise = desk.allow(agentA, login, 60_000, { tabId: 10 })
  const filesPromise = desk.allowFiles(
    agentA,
    { origin: 'https://docs.test', paths: ['/tmp/report.pdf'] },
    60_000,
    { tabId: 20 },
  )
  const pWin1 = desk.promptFor(1, resolveOwner, focusedWindow)
  const pWin2 = desk.promptFor(2, resolveOwner, focusedWindow)
  assert.equal(pWin1?.kind, 'use')
  assert.equal(pWin2?.kind, 'files')

  // Cross-window answer attempt is rejected when guarded by ownership.
  const rejected = await desk.answer(
    pWin2.id,
    { type: 'now' },
    {
      windowId: 1,
      canAnswer: (target) =>
        target !== undefined && (target.tabId !== undefined || target.windowId !== undefined)
          ? resolveOwner(target) === 1
          : focusedWindow === 1,
    },
  )
  assert.equal(rejected, false)
  assert.equal(desk.promptFor(2, resolveOwner, focusedWindow)?.id, pWin2.id)

  // Closing Tab 20 settles its page-bound files prompt immediately as 'no' without touching Window 1.
  tabOwners.delete(20)
  desk.dropForTab(20)
  assert.equal(await filesPromise, 'no')
  assert.equal(desk.promptFor(2, resolveOwner, focusedWindow), null)
  assert.equal(desk.promptFor(1, resolveOwner, focusedWindow)?.kind, 'use')

  // Answering Window 1's use prompt resolves it cleanly.
  assert.equal(await desk.answer(pWin1.id, { type: 'now' }, { windowId: 1 }), true)
  assert.equal(await usePromise, 'yes')

  // Page-bound save offer (`offer`) appears ONLY on Window 2 and drops cleanly when its tab closes.
  tabOwners.set(21, 2)
  desk.offer(
    { origin: 'https://mail.test', username: 'bia@mail.test', password: 'secret value' },
    { tabId: 21 },
  )
  assert.equal(desk.promptFor(1, resolveOwner, focusedWindow), null)
  assert.equal(desk.promptFor(2, resolveOwner, focusedWindow)?.kind, 'save')
  tabOwners.delete(21)
  desk.dropForTab(21)
  assert.equal(desk.promptFor(2, resolveOwner, focusedWindow), null)

  // Tabless `request` anchors ONLY to `focusedOrLast` and re-anchors when focus moves to Window 2.
  const requestPromise = desk.request(
    agentA,
    {
      origin: 'https://crm.test',
      name: 'sales',
      username: 'sales@crm.test',
      kind: 'password',
      password: '',
      code: '',
    },
    60_000,
  )
  assert.equal(desk.hasTablessPrompt, true)
  assert.equal(desk.promptFor(1, resolveOwner, focusedWindow)?.kind, 'add')
  assert.equal(desk.promptFor(2, resolveOwner, focusedWindow), null)

  focusedWindow = 2
  assert.equal(desk.promptFor(1, resolveOwner, focusedWindow), null)
  const addOnWin2 = desk.promptFor(2, resolveOwner, focusedWindow)
  assert.equal(addOnWin2?.kind, 'add')

  // Opening "More options" from Window 2 pins the `loginDraft` strictly to Window 2.
  await desk.answer(addOnWin2.id, { type: 'now' }, { windowId: 2 })
  assert.equal(desk.draftFor(1, resolveOwner, focusedWindow), null)
  assert.equal(desk.draftFor(2, resolveOwner, focusedWindow)?.name, 'sales')

  // Saving an unrelated account from Window 1 (`consumeDraft: false`) preserves Window 2's draft.
  await desk.save(
    {
      origin: 'https://other.test',
      name: 'personal',
      username: 'me@other.test',
      kind: 'password',
      password: 'other password',
      code: '',
    },
    false,
    { consumeDraft: false },
  )
  assert.equal(desk.draftFor(2, resolveOwner, focusedWindow)?.name, 'sales')

  // Closing Window 2 drops its draft immediately and settles the awaiting `request` as 'no'.
  desk.dropForWindow(2, (tabId) => tabOwners.get(tabId) === 2)
  assert.equal(desk.draftFor(2, resolveOwner, focusedWindow), null)
  assert.equal(await requestPromise, 'no')
})

interface FakeTabSession {
  readonly name: string
}

interface FakeTabPage extends TabPageLike<FakeTabSession> {
  readonly id: number
  destroyed: boolean
}

interface FakeBrowserWindow {
  readonly id: number
  destroyed: boolean
  visible: boolean
  minimized: boolean
  focused: boolean
}

interface FakeHostedWindow
  extends
    ManagedWindow<WindowProfileLike, FakeBrowserWindow, FakeTabPage>,
    TabHostedWindow<WindowProfileLike, FakeTabPage, FakeBrowserWindow> {
  readonly tabs: FakeWindowTabs
  closing: boolean
  destroyed: boolean
  downloadsOpen: boolean
  settingsDownloadsActive: boolean
}

interface FakeTabRecord {
  id: number
  page: FakeTabPage
  url: string
  title: string
  owner?: string | undefined
  account?: TabAccount | undefined
  lastSeen?: boolean
}

class FakeWindowTabs implements WindowTabsLike<FakeTabPage, FakeBrowserWindow> {
  readonly #window: FakeBrowserWindow
  readonly #nextId: () => number
  readonly #records = new Map<number, FakeTabRecord>()
  readonly #allowlist = new Set<string>()
  readonly #privateAllow = new Map<FakeTabSession, Set<string>>()
  readonly privateAdBlock = {
    has: (sess: FakeTabSession, host: string): boolean =>
      this.#privateAllow.get(sess)?.has(host) ?? false,
  }
  activeId: number | null = null
  closedIds: number[] = []
  releasedIds: number[] = []

  constructor(window: FakeBrowserWindow, nextId: () => number) {
    this.#window = window
    this.#nextId = nextId
  }

  get state() {
    const tabs: TabState[] = [...this.#records.values()].map((rec) => this.#toState(rec))
    return { tabs, activeId: this.activeId }
  }

  addRecord(record: FakeTabRecord): void {
    this.#records.set(record.id, record)
    this.activeId ??= record.id
  }

  takeRecord(id: number): FakeTabRecord | undefined {
    const rec = this.#records.get(id)
    if (!rec) return undefined
    this.#records.delete(id)
    if (this.activeId === id) this.activeId = this.#records.keys().next().value ?? null
    return rec
  }

  allowHost(host: string): void {
    this.#allowlist.add(host)
  }

  allowPrivateHost(sess: FakeTabSession, host: string): void {
    const set = this.#privateAllow.get(sess) ?? new Set<string>()
    set.add(host)
    this.#privateAllow.set(sess, set)
  }

  hasPage(id: number): boolean {
    return this.#records.has(id)
  }

  ownerOf(id: number): string | undefined {
    return this.#records.get(id)?.owner
  }

  ownedBy(agentId: string): number[] {
    return [...this.#records.values()].filter((r) => r.owner === agentId).map((r) => r.id)
  }

  contentsOf(id: number): FakeTabPage | undefined {
    const page = this.#records.get(id)?.page
    return page && !page.isDestroyed() ? page : undefined
  }

  stateOf(id: number): TabState | undefined {
    const rec = this.#records.get(id)
    return rec ? this.#toState(rec) : undefined
  }

  accountOf(id: number): TabAccount | undefined {
    return this.#records.get(id)?.account
  }

  windowOf(id: number): FakeBrowserWindow | undefined {
    return this.#records.has(id) && !this.#window.destroyed ? this.#window : undefined
  }

  isPrivate(id: number): boolean {
    return this.#records.get(id)?.account?.isPrivate === true
  }

  isOnScreen(id: number): boolean {
    return this.activeId === id && this.#records.has(id)
  }

  isLastSeen(id: number): boolean {
    return this.#records.get(id)?.lastSeen === true
  }

  isAdBlockAllowlisted(host: string): boolean {
    return this.#allowlist.has(host)
  }

  openFor(agentId: string, account?: TabAccount): Promise<number> {
    if (this.#window.destroyed)
      return Promise.reject(new Error('Cannot open tab on a disposed window'))
    const id = this.#nextId()
    const sess: FakeTabSession = { name: account?.isPrivate ? `priv-${id}` : 'persist:default' }
    const page: FakeTabPage = {
      id,
      session: sess,
      destroyed: false,
      isDestroyed: () => page.destroyed,
    }
    this.#records.set(id, {
      id,
      page,
      url: 'about:blank',
      title: 'New tab',
      owner: agentId,
      account,
    })
    return Promise.resolve(id)
  }

  close(id: number): void {
    if (!this.#records.delete(id)) return
    this.closedIds.push(id)
    if (this.activeId === id) this.activeId = this.#records.keys().next().value ?? null
  }

  release(id: number): void {
    const rec = this.#records.get(id)
    if (!rec || rec.owner === undefined) return
    rec.owner = undefined
    this.releasedIds.push(id)
  }

  blockAgentCertificate(): boolean {
    return false
  }

  #toState(rec: FakeTabRecord): TabState {
    return {
      id: rec.id,
      title: rec.title,
      url: rec.url,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      error: null,
      security: 'neutral',
      certificateError: null,
      agentId: rec.owner ?? null,
      account: rec.account?.isPrivate ? null : (rec.account?.name ?? null),
      isPrivate: rec.account?.isPrivate === true,
      icon: 0,
      blocked: 0,
      adBlockPaused: false,
      pinned: false,
      audible: false,
      muted: false,
      zoomPercent: 100,
    }
  }
}

function makeHostedWindow(
  id: number,
  profile: WindowProfileLike,
  nextTabId: () => number,
  options: {
    focused?: boolean
    downloadsOpen?: boolean
    settingsDownloadsActive?: boolean
    hidden?: boolean
  } = {},
): FakeHostedWindow {
  const win: FakeBrowserWindow = {
    id,
    destroyed: false,
    visible: true,
    minimized: false,
    focused: options.focused ?? false,
  }
  const tabs = new FakeWindowTabs(win, nextTabId)
  const viewWindow: DownloadsViewWindow = {
    isDestroyed: () => win.destroyed,
    isVisible: () => win.visible,
    isMinimized: () => win.minimized,
    isFocused: () => win.focused,
  }
  const controller: FakeHostedWindow = {
    id,
    profile,
    window: win,
    tabs,
    closing: false,
    destroyed: false,
    downloadsOpen: options.downloadsOpen ?? false,
    settingsDownloadsActive: options.settingsDownloadsActive ?? false,
    ownsUiSender: () => false,
    ownsPageSender: (sender) => !controller.destroyed && tabs.contentsOf(sender.id) === sender,
    hasPageId: (pageId) => !controller.destroyed && tabs.hasPage(pageId),
    isDestroyed: () => controller.destroyed || win.destroyed,
    isClosing: () => controller.closing,
    isFocused: () => !controller.isDestroyed() && win.focused,
    isViewingDownloads: () =>
      !controller.isDestroyed() &&
      !controller.closing &&
      isViewingDownloads({
        hidden: options.hidden ?? false,
        window: viewWindow,
        downloadsOpen: controller.downloadsOpen,
        settingsDownloadsActive: controller.settingsDownloadsActive,
      }),
    publish: () => undefined,
    dispose: () => {
      controller.destroyed = true
      win.destroyed = true
    },
  }
  return controller
}

void test('ProfileTabHost routes dynamically across windows, survives Window 1 close, isolates profiles, and opens a fresh window from 0 windows', async () => {
  let nextTabId = 100
  let nextWinId = 1
  const profileA: WindowProfileLike = { id: 'default' }
  const profileB: WindowProfileLike = { id: 'work' }
  const manager = new WindowManager<
    WindowProfileLike,
    FakeBrowserWindow,
    FakeTabPage,
    FakeHostedWindow
  >()

  const w1 = makeHostedWindow(nextWinId++, profileA, () => nextTabId++, { focused: true })
  const w2 = makeHostedWindow(nextWinId++, profileA, () => nextTabId++)
  const w3 = makeHostedWindow(nextWinId++, profileB, () => nextTabId++, { focused: true })
  manager.register(w1)
  manager.register(w2)
  manager.register(w3)

  let freshOpens = 0
  const host = new ProfileTabHost<
    WindowProfileLike,
    FakeTabPage,
    FakeBrowserWindow,
    FakeHostedWindow
  >(profileA.id, manager, () => {
    freshOpens++
    const fresh = makeHostedWindow(nextWinId++, profileA, () => nextTabId++)
    manager.register(fresh)
    return fresh
  })

  // Open tab in Window 1 (focused), then focus Window 2 and open a second tab there.
  const tab1 = await host.openFor('agent-1')
  assert.equal(host.windowOf(tab1), w1.window)

  w1.window.focused = false
  w2.window.focused = true
  manager.noteFocus(w2.id)
  const tab2 = await host.openFor('agent-1')
  assert.equal(host.windowOf(tab2), w2.window)

  // Profile B's tab is invisible to Profile A's TabHost.
  const tabWork = await w3.tabs.openFor('agent-1')
  assert.deepEqual(host.ownedBy('agent-1'), [tab1, tab2])
  assert.equal(host.allTabs().length, 2)
  assert.equal(host.contentsOf(tabWork), undefined)
  assert.equal(host.isOwnedBy(tabWork, 'agent-1'), false)

  // Per-window active/behind visibility and ad-block allowlist follow the owning window.
  w2.tabs.activeId = tab2
  assert.equal(host.isOnScreen(tab2), true)
  assert.equal(host.isBehind(tab2), false)
  w2.tabs.activeId = null
  assert.equal(host.isOnScreen(tab2), false)
  assert.equal(host.isBehind(tab2), true)
  w2.tabs.allowHost('ads.test')
  assert.equal(host.isAdBlockHostAllowed(tab2, 'ads.test'), true)
  assert.equal(host.isAdBlockHostAllowed(tab1, 'ads.test'), false)

  // Transferring tab1 from Window 1 to Window 2 re-routes every lookup immediately.
  const moved = w1.tabs.takeRecord(tab1)
  assert.ok(moved !== undefined)
  w2.tabs.addRecord(moved)
  assert.equal(host.windowOf(tab1), w2.window)

  // Closing Window 1 keeps Window 2's agent tabs 100% functional.
  w1.dispose()
  manager.unregister(w1.id)
  assert.deepEqual(host.ownedBy('agent-1'), [tab2, tab1])
  host.release(tab1)
  assert.deepEqual(w2.tabs.releasedIds, [tab1])
  assert.deepEqual(host.ownedBy('agent-1'), [tab2])
  host.close(tab2)
  assert.deepEqual(w2.tabs.closedIds, [tab2])
  assert.deepEqual(host.ownedBy('agent-1'), [])

  // Closing the last window (0 open windows on Profile A) triggers a fresh window on openFor.
  w2.dispose()
  manager.unregister(w2.id)
  assert.equal(manager.windowsForProfile(profileA.id).length, 0)
  const tabFresh = await host.openFor('agent-1')
  assert.equal(freshOpens, 1)
  assert.equal(manager.windowsForProfile(profileA.id).length, 1)
  assert.equal(host.isOwnedBy(tabFresh, 'agent-1'), true)
  assert.notEqual(host.windowOf(tabFresh), w3.window)
})

void test('multi-window isViewingDownloads requires a focused live window of the same profile', () => {
  let nextTabId = 500
  const profileA: WindowProfileLike = { id: 'default' }
  const profileB: WindowProfileLike = { id: 'work' }
  const manager = new WindowManager<
    WindowProfileLike,
    FakeBrowserWindow,
    FakeTabPage,
    FakeHostedWindow
  >()

  const w1 = makeHostedWindow(1, profileA, () => nextTabId++, {
    focused: false,
    settingsDownloadsActive: true,
  })
  const w2 = makeHostedWindow(2, profileA, () => nextTabId++, {
    focused: true,
    downloadsOpen: false,
  })
  const w3 = makeHostedWindow(3, profileB, () => nextTabId++, {
    focused: true,
    downloadsOpen: true,
  })
  manager.register(w1)
  manager.register(w2)
  manager.register(w3)

  // Unfocused Window 1 viewing Settings > Downloads does not count, nor does Profile B's focused Window 3.
  assert.equal(manager.isViewingDownloads('default'), false)
  assert.equal(manager.isViewingDownloads('work'), true)

  // Opening Downloads popover in focused Window 2 marks Profile A as viewing downloads.
  w2.downloadsOpen = true
  assert.equal(manager.isViewingDownloads('default'), true)

  // Minimizing or closing Window 2 stops counting as viewing downloads.
  w2.window.minimized = true
  assert.equal(manager.isViewingDownloads('default'), false)
  w2.window.minimized = false
  w2.closing = true
  assert.equal(manager.isViewingDownloads('default'), false)

  // Focusing Window 1 (which still has Settings > Downloads open) marks Profile A as viewing downloads again.
  w1.window.focused = true
  assert.equal(manager.isViewingDownloads('default'), true)
})
