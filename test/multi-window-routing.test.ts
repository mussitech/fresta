import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import {
  ProfileTabHost,
  type TabHostedWindow,
  type TabPageLike,
  type WindowTabsLike,
} from '../src/main/agents/tab-host.ts'
import {
  Permissions,
  type PermissionPageLike,
  type PermissionSessionLike,
} from '../src/main/permissions.ts'
import type { TabAccount } from '../src/main/profile-context.ts'
import { LoginDesk } from '../src/main/vault/login-desk.ts'
import type { LoginOwnerResolver } from '../src/main/vault/prompt-targets.ts'
import { Vault, type Cipher } from '../src/main/vault/vault.ts'
import {
  WindowManager,
  type ManagedWindow,
  type WindowProfileLike,
} from '../src/main/window-manager.ts'
import type { LoginForm } from '../src/shared/logins.ts'
import type { TabState } from '../src/shared/types.ts'

const makeCipher = (onEncrypt?: () => Promise<void>): Cipher => ({
  problem: () => Promise.resolve(null),
  encrypt: async (text) => {
    await onEncrypt?.()
    return Buffer.from(Buffer.from(text).map((byte) => byte ^ 0x5a))
  },
  decrypt: (data) => Promise.resolve(Buffer.from(data.map((byte) => byte ^ 0x5a)).toString()),
})

const noop = (): void => undefined
const agentA = { id: 'agent-1', client: 'claude-code', folder: '~/shop', name: 'A', title: 'A' }
const agentB = { id: 'agent-2', client: 'codex', folder: '~/pay', name: 'B', title: 'B' }

const form = (origin: string, name: string, username: string, password = ''): LoginForm => ({
  origin,
  name,
  username,
  kind: 'password',
  password,
  code: '',
})

function tempDir(t: TestContext, prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })
  return root
}

function setupDesk(t: TestContext) {
  let gate: PromiseWithResolvers<undefined> | null = null
  const vault = new Vault(
    join(tempDir(t, 'fresta-mw-'), 'accounts'),
    makeCipher(async () => {
      if (!gate) return
      const active = gate
      gate = null
      await active.promise
    }),
  )
  const desk = new LoginDesk(
    vault,
    noop,
    noop,
    () => 'ask',
    () => ({ agentUploads: 'ask', agentDownloads: 'any-site' }),
  )
  t.after(() => {
    desk.dispose()
  })
  const pauseNextSave = (): PromiseWithResolvers<undefined> => {
    gate = Promise.withResolvers<undefined>()
    return gate
  }
  return { vault, desk, pauseNextSave }
}

const resolverOf =
  (tabOwners: Map<number, number>): LoginOwnerResolver =>
  (target) =>
    target.tabId !== undefined ? (tabOwners.get(target.tabId) ?? null) : (target.windowId ?? null)

interface FakePermSession extends PermissionSessionLike<FakePermPage> {
  requestHandler: Parameters<PermissionSessionLike<FakePermPage>['setPermissionRequestHandler']>[0]
}
interface FakePermPage extends PermissionPageLike {
  readonly id: number
  readonly session: FakePermSession
}

const permPage = (id: number, session: FakePermSession): FakePermPage => ({
  id,
  session,
  isDestroyed: () => false,
  send: noop,
  once: noop,
  on: noop,
  off: noop,
})

void test('Permissions.promptFor isolates per window, re-checks ownsPage after systemAllows, and drops on close', async (t) => {
  const behind = new Set<number>()
  const session: FakePermSession = {
    requestHandler: null,
    isPersistent: () => true,
    setPermissionCheckHandler: noop,
    setPermissionRequestHandler: (handler) => void (session.requestHandler = handler),
  }
  const page1 = permPage(11, session)
  const page2 = permPage(22, session)
  let win2Owns = true
  const owns1 = (page: FakePermPage): boolean => page === page1
  const owns2 = (page: FakePermPage): boolean => win2Owns && page === page2
  let holdAllow: PromiseWithResolvers<boolean> | null = null

  const permissions = new Permissions<FakePermPage>(
    join(tempDir(t, 'fresta-mw-perm-'), 'permissions.json'),
    (page) => behind.has(page.id),
    noop,
    {
      getAllPages: () => [page1, page2],
      systemAllows: () => (holdAllow ? holdAllow.promise : Promise.resolve(true)),
    },
  )
  t.after(() => {
    permissions.dispose()
  })
  permissions.watch(session)
  assert.ok(session.requestHandler !== null)

  let settled2: boolean | null = null
  session.requestHandler(page2, 'media', (ok) => void (settled2 = ok), {
    requestingUrl: 'https://chat.test/room',
    mediaTypes: ['video'],
  })
  assert.equal(permissions.promptFor(owns1), null)
  const prompt2 = permissions.promptFor(owns2)
  assert.equal(prompt2?.origin, 'https://chat.test')

  behind.add(page2.id)
  assert.equal(permissions.promptFor(owns2), null)
  behind.delete(page2.id)

  // Cross-window answer is rejected; losing ownership during systemAllows also aborts grant.
  await permissions.answer(prompt2.id, 'always', owns1)
  assert.equal(settled2, null)
  holdAllow = Promise.withResolvers<boolean>()
  const pendingAnswer = permissions.answer(prompt2.id, 'always', owns2)
  win2Owns = false
  holdAllow.resolve(true)
  await pendingAnswer
  assert.equal(settled2, null)
  assert.equal(permissions.rules.length, 0)
  win2Owns = true

  let settled1: boolean | null = null
  session.requestHandler(page1, 'geolocation', (ok) => void (settled1 = ok), {
    requestingUrl: 'https://maps.test',
  })
  permissions.dropFor(owns2)
  assert.equal(settled2, false)
  assert.equal(permissions.promptFor(owns2), null)
  assert.equal(settled1, null)
  assert.equal(permissions.promptFor(owns1)?.origin, 'https://maps.test')
})

void test('LoginDesk isolates prompts/offers/drafts per window, anchors tabless requests to fallback, and drops cleanly', async (t) => {
  const { vault, desk } = setupDesk(t)
  const login = await vault.save(form('https://shop.test', 'admin', 'ana@shop.test', 'pass-1'))
  const tabOwners = new Map<number, number>([
    [10, 1],
    [20, 2],
  ])
  const resolveOwner = resolverOf(tabOwners)
  let focused: number | null = 1

  const useP = desk.allow(agentA, login, 60_000, { tabId: 10 })
  const filesP = desk.allowFiles(agentA, { origin: 'https://docs.test', paths: ['/a'] }, 60_000, {
    tabId: 20,
  })
  const p1 = desk.promptFor(1, resolveOwner, focused)
  const p2 = desk.promptFor(2, resolveOwner, focused)
  assert.equal(p1?.kind, 'use')
  assert.equal(p2?.kind, 'files')

  assert.equal(
    await desk.answer(p2.id, { type: 'now' }, { windowId: 1, resolveOwner, fallbackWindowId: 1 }),
    false,
  )
  tabOwners.delete(20)
  desk.dropForTab(20)
  assert.equal(await filesP, 'closed')
  assert.equal(desk.promptFor(2, resolveOwner, focused), null)
  assert.equal(await desk.answer(p1.id, { type: 'now' }, { windowId: 1 }), true)
  assert.equal(await useP, 'yes')

  tabOwners.set(21, 2)
  desk.offer({ origin: 'https://mail.test', username: 'b@m.test', password: 'pw' }, { tabId: 21 })
  assert.equal(desk.promptFor(1, resolveOwner, focused), null)
  assert.equal(desk.promptFor(2, resolveOwner, focused)?.kind, 'save')
  tabOwners.delete(21)
  desk.dropForTab(21)
  assert.equal(desk.promptFor(2, resolveOwner, focused), null)

  const reqP = desk.request(agentA, form('https://crm.test', 'sales', 's@crm.test'), 60_000)
  assert.equal(desk.hasTablessPrompt, true)
  assert.equal(desk.promptFor(1, resolveOwner, focused)?.kind, 'add')
  focused = 2
  const add2 = desk.promptFor(2, resolveOwner, focused)
  assert.equal(add2?.kind, 'add')
  await desk.answer(add2.id, { type: 'now' }, { windowId: 2 })
  assert.equal(desk.draftFor(1), null)
  assert.equal(desk.draftFor(2)?.name, 'sales')

  await desk.save(form('https://other.test', 'me', 'me@o.test', 'pw'), false, {
    consumeDraft: false,
    windowId: 1,
  })
  assert.equal(desk.draftFor(2)?.name, 'sales')
  desk.dropForWindow(2, (tabId) => tabOwners.get(tabId) === 2)
  assert.equal(desk.draftFor(2), null)
  assert.equal(await reqP, 'closed')
})

void test('a form asked for the same account in one window is a new one', async (t) => {
  const { desk } = setupDesk(t)
  const wanted = form('https://crm.test', 'sales', 's@crm.test')
  const askedBy = async (agent: typeof agentA) => {
    const ended = desk.request(agent, wanted, 60_000)
    const prompt = desk.prompt
    assert.ok(prompt)
    await desk.answer(prompt.id, { type: 'now' }, { windowId: 1 })
    // The call takes up the form it now waits on, as it does long before a person asks for another.
    await setImmediate()
    return { ended, asked: desk.draftFor(1)?.asked }
  }
  const first = await askedBy(agentA)
  const second = await askedBy(agentB)

  // The screen keys the form by it: what was typed in the first never shows in the second.
  assert.notEqual(second.asked, first.asked)
  assert.equal(await first.ended, 'closed')
  desk.dropDraft({ windowId: 1 })
  await second.ended
})

void test('LoginDesk.save blocks cross-window TOCTOU, keeps concurrent drafts isolated, and settles denied saves immediately', async (t) => {
  const { vault, desk, pauseNextSave } = setupDesk(t)
  const resolveOwner = resolverOf(
    new Map([
      [10, 1],
      [20, 2],
    ]),
  )
  const formA = form('https://crm.test', 'sales', 's@crm.test', 'pass-a')
  const formB = form('https://pay.test', 'billing', 'b@pay.test', 'pass-b')

  const reqA = desk.request(agentA, { ...formA, password: '' }, 60_000, { tabId: 10 })
  const reqB = desk.request(agentB, { ...formB, password: '' }, 60_000, { tabId: 20 })
  const pA = desk.promptFor(1, resolveOwner, 1)
  const pB = desk.promptFor(2, resolveOwner, 1)
  assert.ok(pA && pB)

  const answerOpt = (windowId: number) => ({ windowId, resolveOwner, fallbackWindowId: 1 })
  // Window 1 opens "More options" and pauses inside vault.save() while Window 2 opens its own draft.
  await desk.answer(pA.id, { type: 'now' }, answerOpt(1))
  const gate = pauseNextSave()
  const saveWin1 = desk.save(formA, true, { consumeDraft: true, windowId: 1 })
  await desk.answer(pB.id, { type: 'now' }, answerOpt(2))
  assert.equal(desk.draftFor(1)?.name, 'sales')
  assert.equal(desk.draftFor(2)?.name, 'billing')

  // Completing Window 1's save lets the site and preserves Window 2's draft for Agent B.
  gate.resolve(undefined)
  assert.equal(await saveWin1, true)
  const savedA = vault.list('https://crm.test')[0]
  assert.ok(savedA)
  assert.equal(vault.isSiteAllowed('https://crm.test', 'sign-in'), true)
  assert.equal(await reqA, 'yes')
  assert.equal(desk.draftFor(1), null)
  assert.equal(desk.draftFor(2)?.name, 'billing')

  // Saving Window 2's draft without the option settles Agent B for this time only.
  assert.equal(await desk.save(formB, false, { consumeDraft: true, windowId: 2 }), true)
  assert.equal(desk.draftFor(2), null)
  assert.equal(await reqB, 'yes')
  const savedB = vault.list('https://pay.test')[0]
  assert.ok(savedB)
  assert.equal(vault.isSiteAllowed('https://pay.test', 'sign-in'), false)

  // Direct callers omitting windowId fall back to windowId = 0 consistently between answer() and save().
  const formZero = form('https://zero.test', 'zero', 'z@zero.test', 'pass-z')
  const reqZero = desk.request(agentA, { ...formZero, password: '' }, 60_000)
  const pZero = desk.prompt
  assert.ok(pZero)
  assert.equal(await desk.answer(pZero.id, { type: 'now' }), true)
  assert.equal(await desk.save(formZero, true), true)
  assert.equal(desk.draftFor(0), null)
  assert.equal(await reqZero, 'yes')
})

void test('LoginDesk preserves colliding targets on tab close, handles answer-cancel race, and guards forget/dropDraft per window', async (t) => {
  const { vault, desk, pauseNextSave } = setupDesk(t)
  const login = await vault.save(form('https://shop.test', 'admin', 'ana@shop.test', 'pass-1'))
  const tabOwners = new Map<number, number>([
    [10, 1],
    [20, 2],
  ])
  const resolveOwner = resolverOf(tabOwners)
  const answerOpt = (windowId: number) => ({ windowId, resolveOwner, fallbackWindowId: 1 })

  // Colliding tabless + Tab 20 callers: closing Tab 20 re-anchors to Window 1 without cancelling tabless.
  const tablessP = desk.allow(agentA, login, 60_000)
  const tabBoundP = desk.allow(agentA, login, 60_000, { tabId: 20 })
  assert.equal(desk.promptFor(2, resolveOwner, 1)?.kind, 'use')
  tabOwners.delete(20)
  desk.dropForTab(20)
  const surviving = desk.promptFor(1, resolveOwner, 1)
  assert.equal(surviving?.kind, 'use')
  assert.equal(await desk.answer(surviving.id, { type: 'now' }, answerOpt(1)), true)
  assert.deepEqual(await Promise.all([tablessP, tabBoundP]), ['yes', 'yes'])

  // Cancelling a prompt mid-await causes answer() to return false cleanly.
  tabOwners.set(20, 2)
  const raceP = desk.allow(agentB, login, 60_000, { tabId: 20 })
  const racePrompt = desk.promptFor(2, resolveOwner, 1)
  assert.ok(racePrompt)
  const gate = pauseNextSave()
  const answering = desk.answer(racePrompt.id, { type: 'always' }, answerOpt(2))
  desk.dropForTab(20)
  gate.resolve(undefined)
  assert.equal(await answering, false)
  assert.equal(await raceP, 'closed')

  // Cancelling request() mid-answer drops any newly created draft without refusing, and skips vault.allow on fill.
  const moreReq = desk.request(agentB, form('https://more.test', 'ops', 'o@m.test'), 60_000, {
    tabId: 20,
  })
  const morePrompt = desk.promptFor(2, resolveOwner, 1)
  assert.ok(morePrompt)
  const moreAnswering = desk.answer(morePrompt.id, { type: 'now' }, answerOpt(2))
  desk.dropForTab(20)
  assert.equal(await moreAnswering, false)
  assert.equal(await moreReq, 'closed')
  assert.equal(desk.draftFor(2), null)

  const fillReq = desk.request(agentB, form('https://more.test', 'ops', 'o@m.test'), 60_000, {
    tabId: 20,
  })
  const fillPrompt = desk.promptFor(2, resolveOwner, 1)
  assert.ok(fillPrompt)
  const fillGate = pauseNextSave()
  const fillAnswering = desk.answer(
    fillPrompt.id,
    { type: 'fill', username: 'o@m.test', password: 'pw', allowAgents: true },
    answerOpt(2),
  )
  desk.dropForTab(20)
  fillGate.resolve(undefined)
  assert.equal(await fillAnswering, false)
  assert.equal(await fillReq, 'closed')
  const savedFill = vault.list('https://more.test')[0]
  assert.ok(savedFill)
  assert.equal(vault.isAllowed(savedFill.id, agentB), false)

  // dropDraft({ windowId }) only drops its window; forget(agentId) cancels active agent drafts.
  const reqA = desk.request(agentA, form('https://a.test', 'acc-a', 'a@a.test'), 60_000, {
    tabId: 10,
  })
  const reqB = desk.request(agentB, form('https://b.test', 'acc-b', 'b@b.test'), 60_000, {
    tabId: 20,
  })
  const pA = desk.promptFor(1, resolveOwner, 1)
  const pB = desk.promptFor(2, resolveOwner, 1)
  assert.ok(pA && pB)
  await desk.answer(pA.id, { type: 'now' }, { windowId: 1 })
  await desk.answer(pB.id, { type: 'now' }, { windowId: 2 })

  desk.dropDraft({ windowId: 99 })
  assert.equal(desk.draftFor(1)?.name, 'acc-a')
  assert.equal(desk.draftFor(2)?.name, 'acc-b')
  desk.dropDraft({ windowId: 1 })
  assert.equal(desk.draftFor(1), null)
  assert.equal(await reqA, 'no')
  assert.equal(desk.draftFor(2)?.name, 'acc-b')
  desk.forget(agentB.id)
  assert.equal(desk.draftFor(2), null)
  assert.equal(await reqB, 'closed')
})

interface FakeTabPage extends TabPageLike<{ readonly name: string }> {
  readonly id: number
}
interface FakeWin {
  readonly id: number
  destroyed: boolean
  focused: boolean
}
interface FakeTabRec {
  id: number
  page: FakeTabPage
  owner?: string | undefined
  account?: TabAccount | undefined
}
interface FakeHostedWindow
  extends
    ManagedWindow<WindowProfileLike, FakeWin, FakeTabPage>,
    TabHostedWindow<WindowProfileLike, FakeTabPage, FakeWin> {
  readonly tabs: WindowTabsLike<FakeTabPage, FakeWin> & {
    activeId: number | null
    closedIds: number[]
    releasedIds: number[]
    allowHost: (host: string) => void
    addRecord: (rec: FakeTabRec) => void
    takeRecord: (id: number) => FakeTabRec | undefined
  }
  closing: boolean
  destroyed: boolean
}

const BASE_TAB: Omit<TabState, 'id' | 'agentId' | 'isPrivate'> = {
  title: 'New tab',
  url: 'about:blank',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  error: null,
  security: 'neutral',
  certificateError: null,
  account: null,
  icon: 0,
  blocked: 0,
  adBlockPaused: false,
  pinned: false,
  audible: false,
  muted: false,
  zoomPercent: 100,
}

const tabStateOf = (r: FakeTabRec): TabState => ({
  ...BASE_TAB,
  id: r.id,
  agentId: r.owner ?? null,
  isPrivate: r.account?.isPrivate === true,
})

function makeWin(
  id: number,
  profile: WindowProfileLike,
  nextTabId: () => number,
  focused = false,
): FakeHostedWindow {
  const win: FakeWin = { id, destroyed: false, focused }
  const records = new Map<number, FakeTabRec>()
  const allowlist = new Set<string>()
  const tabs: FakeHostedWindow['tabs'] = {
    activeId: null,
    closedIds: [],
    releasedIds: [],
    privateAdBlock: { has: () => false },
    get state() {
      return { tabs: [...records.values()].map(tabStateOf), activeId: tabs.activeId }
    },
    allowHost: (host) => void allowlist.add(host),
    addRecord: (rec) => {
      records.set(rec.id, rec)
      tabs.activeId ??= rec.id
    },
    takeRecord: (tabId) => {
      const rec = records.get(tabId)
      if (!rec) return undefined
      records.delete(tabId)
      if (tabs.activeId === tabId) tabs.activeId = records.keys().next().value ?? null
      return rec
    },
    ownerOf: (tabId) => records.get(tabId)?.owner,
    ownedBy: (agentId) => [...records.values()].filter((r) => r.owner === agentId).map((r) => r.id),
    contentsOf: (tabId) => records.get(tabId)?.page,
    stateOf: (tabId) => {
      const rec = records.get(tabId)
      return rec ? tabStateOf(rec) : undefined
    },
    accountOf: (tabId) => records.get(tabId)?.account,
    windowOf: (tabId) => (records.has(tabId) && !win.destroyed ? win : undefined),
    isPrivate: (tabId) => records.get(tabId)?.account?.isPrivate === true,
    isOnScreen: (tabId) => tabs.activeId === tabId && records.has(tabId),
    isLastSeen: () => false,
    isAdBlockAllowlisted: (host) => allowlist.has(host),
    openFor: (agentId, account) => {
      if (win.destroyed) return Promise.reject(new Error('Disposed'))
      const tabId = nextTabId()
      records.set(tabId, {
        id: tabId,
        page: { id: tabId, session: { name: 'persist:default' }, isDestroyed: () => false },
        owner: agentId,
        account,
      })
      return Promise.resolve(tabId)
    },
    close: (tabId) => {
      if (!records.delete(tabId)) return
      tabs.closedIds.push(tabId)
      if (tabs.activeId === tabId) tabs.activeId = records.keys().next().value ?? null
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
  const ctrl: FakeHostedWindow = {
    id,
    profile,
    window: win,
    tabs,
    closing: false,
    destroyed: false,
    ownsUiSender: () => false,
    ownsPageSender: (s) => !ctrl.destroyed && tabs.contentsOf(s.id) === s,
    hasPageId: (pid) => !ctrl.destroyed && records.has(pid),
    isDestroyed: () => ctrl.destroyed || win.destroyed,
    isClosing: () => ctrl.closing,
    isFocused: () => !ctrl.isDestroyed() && win.focused,
    isViewingDownloads: () => false,
    publish: () => undefined,
    dispose: () => {
      ctrl.destroyed = true
      win.destroyed = true
    },
  }
  return ctrl
}

void test('ProfileTabHost routes across windows, skips closing windows, survives Window 1 close, and opens from 0 windows', async () => {
  let nextTabId = 100
  let nextWinId = 1
  const profileA: WindowProfileLike = { id: 'default' }
  const profileB: WindowProfileLike = { id: 'work' }
  const manager = new WindowManager<WindowProfileLike, FakeWin, FakeTabPage, FakeHostedWindow>()
  const w1 = makeWin(nextWinId++, profileA, () => nextTabId++, true)
  const w2 = makeWin(nextWinId++, profileA, () => nextTabId++)
  const w3 = makeWin(nextWinId++, profileB, () => nextTabId++, true)
  manager.register(w1)
  manager.register(w2)
  manager.register(w3)

  let freshOpens = 0
  const host = new ProfileTabHost<WindowProfileLike, FakeTabPage, FakeWin, FakeHostedWindow>(
    profileA.id,
    manager,
    () => {
      freshOpens++
      const fresh = makeWin(nextWinId++, profileA, () => nextTabId++)
      manager.register(fresh)
      return fresh
    },
  )

  const tab1 = await host.openFor('agent-1')
  assert.equal(host.windowOf(tab1), w1.window)
  w1.window.focused = false
  w2.window.focused = true
  manager.noteFocus(w2.id)
  const tab2 = await host.openFor('agent-1')
  assert.equal(host.windowOf(tab2), w2.window)

  const tabWork = await w3.tabs.openFor('agent-1')
  assert.deepEqual(host.ownedBy('agent-1'), [tab1, tab2])
  assert.equal(host.contentsOf(tabWork), undefined)
  w1.closing = true
  assert.deepEqual(host.ownedBy('agent-1'), [tab2])
  assert.equal(host.allTabs().length, 1)
  assert.equal(host.windowOf(tab1), undefined)
  w1.closing = false

  w2.tabs.activeId = tab2
  w2.tabs.allowHost('ads.test')
  assert.equal(host.isOnScreen(tab2), true)
  assert.equal(host.isBehind(tab2), false)
  assert.equal(host.isAdBlockHostAllowed(tab2, 'ads.test'), true)
  assert.equal(host.isAdBlockHostAllowed(tab1, 'ads.test'), false)

  const moved = w1.tabs.takeRecord(tab1)
  assert.ok(moved !== undefined)
  w2.tabs.addRecord(moved)
  assert.equal(host.windowOf(tab1), w2.window)

  w1.dispose()
  manager.unregister(w1.id)
  host.release(tab1)
  host.close(tab2)
  assert.deepEqual(w2.tabs.releasedIds, [tab1])
  assert.deepEqual(w2.tabs.closedIds, [tab2])

  w2.dispose()
  manager.unregister(w2.id)
  const tabFresh = await host.openFor('agent-1')
  assert.equal(freshOpens, 1)
  assert.equal(host.isOwnedBy(tabFresh, 'agent-1'), true)
  assert.notEqual(host.windowOf(tabFresh), w3.window)
})
