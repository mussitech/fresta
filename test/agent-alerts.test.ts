import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  AgentAttention,
  collectWaitingAgentTargets,
  type AttentionNotification,
  type AttentionPrompt,
  type AttentionSettings,
  type FocusTargetOptions,
  type WaitingWindowLike,
} from '../src/main/agent-attention.ts'
import { Agents } from '../src/main/agents/agents.ts'
import { AppContext } from '../src/main/app-context.ts'
import {
  Permissions,
  type PermissionPageLike,
  type PermissionSessionLike,
} from '../src/main/permissions.ts'
import { LoginDesk } from '../src/main/vault/login-desk.ts'
import { Vault, type Cipher } from '../src/main/vault/vault.ts'
import { DEFAULT_APP_SETTINGS, parseAppSettings } from '../src/shared/settings.ts'

interface Harness {
  attention: AgentAttention
  settings: AttentionSettings
  hiddenOrQuiet: boolean
  windowFocused: boolean
  targetFocused: boolean
  bounces: number
  flashes: number[]
  chimes: number[]
  focusedTargets: { windowId: number; tabId: number | null; automatic: boolean }[]
  notifications: AttentionNotification[]
  closedNotifications: number[]
  canFocusTarget: (windowId: number, tabId: number | null, options: FocusTargetOptions) => boolean
}

function makeHarness(overrides?: Partial<Omit<Harness, 'attention'>>): Harness {
  const state: Omit<Harness, 'attention'> = {
    settings: { mode: 'alert', sound: true },
    hiddenOrQuiet: false,
    windowFocused: false,
    targetFocused: false,
    bounces: 0,
    flashes: [],
    chimes: [],
    focusedTargets: [],
    notifications: [],
    closedNotifications: [],
    canFocusTarget: () => true,
    ...overrides,
  }
  const harness: Harness = {
    ...state,
    attention: new AgentAttention({
      hiddenOrQuiet: () => harness.hiddenOrQuiet,
      getSettings: () => harness.settings,
      isWindowFocused: () => harness.windowFocused,
      isTargetFocused: () => harness.targetFocused,
      focusTarget: (windowId, tabId, options) => {
        if (!harness.canFocusTarget(windowId, tabId, options)) return false
        harness.focusedTargets.push({ windowId, tabId, automatic: options.automatic })
        return true
      },
      dockBounce: () => {
        harness.bounces++
      },
      flashFrame: (windowId) => {
        harness.flashes.push(windowId)
      },
      showNotification: (notification) => {
        const index = harness.notifications.push(notification) - 1
        return () => {
          harness.closedNotifications.push(index)
        }
      },
      playChime: (windowId) => {
        harness.chimes.push(windowId)
      },
      formatTitle: (agentName) => `${agentName} needs you`,
    }),
  }
  return harness
}

const samplePrompt = (overrides?: Partial<AttentionPrompt>): AttentionPrompt => ({
  key: 'ask:default:agent-1:1',
  agentName: 'Claude',
  body: 'Please solve the CAPTCHA',
  windowId: 10,
  tabId: 42,
  ...overrides,
})

void test('AppSettings agentAttention & agentAlertSound defaults, atomic round-trip, and invalid-value sanitization', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-agent-alerts-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  // Missing file falls back to safe defaults ('alert' / true).
  assert.deepEqual(DEFAULT_APP_SETTINGS, {
    language: 'system',
    updates: 'auto',
    agentAttention: 'alert',
    agentAlertSound: true,
  })
  assert.deepEqual(parseAppSettings({ agentAttention: 'loud', agentAlertSound: 'yes' }), {
    language: 'system',
    updates: 'auto',
    agentAttention: 'alert',
    agentAlertSound: true,
  })

  // Corrupted/invalid values in app.json sanitize strictly on load.
  writeFileSync(
    join(root, 'app.json'),
    JSON.stringify({
      language: 'en',
      updates: 'auto',
      agentAttention: 'invalid-mode',
      agentAlertSound: 123,
    }),
  )
  const appCtx = new AppContext({ userDataDir: root, getLocale: () => 'en-US' })
  t.after(() => {
    appCtx.dispose()
  })
  assert.equal(appCtx.settings.agentAttention, 'alert')
  assert.equal(appCtx.settings.agentAlertSound, true)

  // Persists changes atomically to app.json and survives restart.
  assert.equal(appCtx.setAgentAttention('focus').changed, true)
  assert.equal(appCtx.setAgentAttention('focus').changed, false)
  assert.equal(appCtx.setAgentAlertSound(false).changed, true)
  assert.equal(appCtx.setAgentAlertSound(false).changed, false)
  const onDisk: unknown = JSON.parse(readFileSync(join(root, 'app.json'), 'utf8'))
  assert.deepEqual(onDisk, {
    language: 'en',
    updates: 'auto',
    agentAttention: 'focus',
    agentAlertSound: false,
  })

  appCtx.dispose()
  const reloaded = new AppContext({ userDataDir: root, getLocale: () => 'en-US' })
  t.after(() => {
    reloaded.dispose()
  })
  assert.equal(reloaded.settings.agentAttention, 'focus')
  assert.equal(reloaded.settings.agentAlertSound, false)
})

void test('AgentAttention quiet mode triggers zero OS, sound, or focus side effects', () => {
  const h = makeHarness({
    settings: { mode: 'quiet', sound: true },
    windowFocused: false,
    targetFocused: false,
  })
  assert.equal(h.attention.notify(samplePrompt()), 'quiet')
  assert.equal(h.bounces, 0)
  assert.deepEqual(h.flashes, [])
  assert.deepEqual(h.notifications, [])
  assert.deepEqual(h.chimes, [])
  assert.deepEqual(h.focusedTargets, [])
})

void test('AgentAttention alert mode alerts unfocused window with clickable OS notif and no auto-focus or double chime', () => {
  const h = makeHarness({
    settings: { mode: 'alert', sound: true },
    windowFocused: false,
    targetFocused: false,
  })
  let extraCalled = 0
  const outcome = h.attention.notify(
    samplePrompt({
      onFocusExtra: () => {
        extraCalled++
      },
    }),
  )
  assert.equal(outcome, 'notified')
  assert.equal(h.bounces, 1)
  assert.deepEqual(h.flashes, [10])
  assert.deepEqual(h.chimes, [])
  assert.deepEqual(h.focusedTargets, [])
  assert.equal(h.notifications.length, 1)
  const [notif] = h.notifications
  assert.ok(notif !== undefined)
  assert.equal(notif.title, 'Claude needs you')
  assert.equal(notif.body, 'Please solve the CAPTCHA')
  assert.equal(notif.silent, false)

  // Clicking the notification brings the exact window & tab forward.
  notif.onClick()
  assert.deepEqual(h.focusedTargets, [{ windowId: 10, tabId: 42, automatic: false }])
  assert.equal(extraCalled, 1)

  // With sound disabled, OS notification is marked silent.
  h.settings = { mode: 'alert', sound: false }
  h.attention.notify(samplePrompt({ key: 'login:default:7' }))
  assert.equal(h.notifications.at(-1)?.silent, true)
  assert.deepEqual(h.chimes, [])
})

void test('AgentAttention alert mode plays soft chime once when focused on another tab with no OS notification', () => {
  const h = makeHarness({
    settings: { mode: 'alert', sound: true },
    windowFocused: true,
    targetFocused: false,
  })
  assert.equal(h.attention.notify(samplePrompt()), 'notified')
  assert.equal(h.bounces, 0)
  assert.deepEqual(h.flashes, [])
  assert.deepEqual(h.notifications, [])
  assert.deepEqual(h.focusedTargets, [])
  assert.deepEqual(h.chimes, [10])

  // With sound off, focused window stays silent.
  h.settings = { mode: 'alert', sound: false }
  h.attention.notify(samplePrompt({ key: 'perm:default:3' }))
  assert.deepEqual(h.chimes, [10])
})

void test('AgentAttention focus mode brings waiting window & tab to front unless already viewing target', () => {
  const h = makeHarness({
    settings: { mode: 'focus', sound: true },
    windowFocused: false,
    targetFocused: false,
  })
  assert.equal(h.attention.notify(samplePrompt()), 'focused')
  assert.deepEqual(h.focusedTargets, [{ windowId: 10, tabId: 42, automatic: true }])
  assert.equal(h.bounces, 1)
  assert.deepEqual(h.flashes, [10])
  assert.equal(h.notifications.length, 1)
  assert.deepEqual(h.chimes, [])

  // Focused on another tab: chimes and jumps to tab without firing OS notification.
  h.windowFocused = true
  h.targetFocused = false
  assert.equal(h.attention.notify(samplePrompt({ key: 'login:default:2', tabId: 99 })), 'focused')
  assert.deepEqual(h.chimes, [10])
  assert.equal(h.notifications.length, 1)
  assert.deepEqual(h.focusedTargets, [
    { windowId: 10, tabId: 42, automatic: true },
    { windowId: 10, tabId: 99, automatic: true },
  ])

  // Already viewing that exact tab: chimes once without redundantly calling focusTarget.
  h.targetFocused = true
  assert.equal(h.attention.notify(samplePrompt({ key: 'perm:default:5', tabId: 99 })), 'focused')
  assert.deepEqual(h.chimes, [10, 10])
  assert.equal(h.focusedTargets.length, 2)
})

void test('AgentAttention rising-edge deduplication prevents repeat alerts until key is cleared or reconciled', () => {
  const h = makeHarness({
    settings: { mode: 'alert', sound: true },
    windowFocused: false,
    targetFocused: false,
  })
  const prompt = samplePrompt()
  assert.equal(h.attention.notify(prompt), 'notified')
  assert.equal(h.attention.notify(prompt), 'duplicate')
  assert.equal(h.attention.notify(prompt), 'duplicate')
  assert.equal(h.bounces, 1)
  assert.equal(h.notifications.length, 1)

  // Clearing via reconcile allows re-firing on a subsequent prompt with the same key.
  h.attention.reconcile(new Set())
  assert.equal(h.attention.activeSize, 0)
  assert.equal(h.attention.notify(prompt), 'notified')
  assert.equal(h.bounces, 2)

  // clearForTab and clearForWindow drop matching keys cleanly.
  h.attention.clearForTab(42)
  assert.equal(h.attention.has(prompt.key), false)
  h.attention.notify(samplePrompt({ key: 'ask:w2', windowId: 22, tabId: null }))
  h.attention.clearForWindow(22)
  assert.equal(h.attention.has('ask:w2'), false)
})

void test('AgentAttention suppresses 100% of side effects under --hidden or --quiet in all modes', () => {
  for (const mode of ['quiet', 'alert', 'focus'] as const) {
    const h = makeHarness({
      settings: { mode, sound: true },
      hiddenOrQuiet: true,
      windowFocused: false,
      targetFocused: false,
    })
    assert.equal(h.attention.notify(samplePrompt({ key: `k:${mode}` })), 'suppressed')
    assert.equal(h.bounces, 0)
    assert.deepEqual(h.flashes, [])
    assert.deepEqual(h.notifications, [])
    assert.deepEqual(h.chimes, [])
    assert.deepEqual(h.focusedTargets, [])
  }
})

void test('Permissions.promptFor attaches agentName only for agent-owned pages', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-perm-agent-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  type TestPage = PermissionPageLike & { readonly id: number }
  type RequestHandler = Parameters<
    PermissionSessionLike<TestPage>['setPermissionRequestHandler']
  >[0]
  const holder: { handler: RequestHandler } = { handler: null }
  const sessionObj: PermissionSessionLike<TestPage> = {
    isPersistent: () => true,
    setPermissionCheckHandler: () => undefined,
    setPermissionRequestHandler: (handler) => {
      holder.handler = handler
    },
  }
  const makePage = (id: number): TestPage => ({
    id,
    session: sessionObj,
    isDestroyed: () => false,
    send: () => undefined,
    once: () => undefined,
    off: () => undefined,
  })

  const perms = new Permissions<TestPage>(
    join(root, 'permissions.json'),
    () => false,
    () => undefined,
  )
  t.after(() => {
    perms.dispose()
  })
  perms.watch(sessionObj)
  assert.ok(holder.handler !== null)

  const humanPage = makePage(1)
  const agentPage = makePage(2)
  const agentOf = (page: TestPage) =>
    page.id === 2 ? { id: 'agent-1', title: 'Claude' } : undefined

  holder.handler(humanPage, 'geolocation', () => undefined, {
    requestingUrl: 'https://maps.example',
  })
  const humanPrompt = perms.promptFor((p) => p.id === 1, agentOf)
  assert.ok(humanPrompt !== null)
  assert.equal(humanPrompt.agentName, undefined)
  assert.equal(humanPrompt.agentId, undefined)

  holder.handler(agentPage, 'notifications', () => undefined, {
    requestingUrl: 'https://app.example',
  })
  const agentPrompt = perms.promptFor((p) => p.id === 2, agentOf)
  assert.ok(agentPrompt !== null)
  assert.equal(agentPrompt.agentName, 'Claude')
  assert.equal(agentPrompt.agentId, 'agent-1')
  assert.equal(perms.pendingEntries().length, 2)
})

const makeFakeWindow = (
  id: number,
  options?: {
    profileId?: string
    tabOwners?: Record<number, string | undefined>
    closing?: boolean
    destroyed?: boolean
  },
): WaitingWindowLike => {
  const owners = options?.tabOwners ?? {}
  return {
    id,
    profileId: options?.profileId ?? 'default',
    isDestroyed: () => options?.destroyed === true,
    isClosing: () => options?.closing === true,
    hasTab: (tabId) => Object.prototype.hasOwnProperty.call(owners, tabId),
    ownedTabIds: (agentId) =>
      Object.entries(owners)
        .filter(([, owner]) => owner === agentId)
        .map(([tabId]) => Number(tabId)),
    ownerOfTab: (tabId) => owners[tabId],
  }
}

void test('Closing a secondary window reroutes a live prompt without re-firing alerts or stealing focus', () => {
  const h = makeHarness({
    settings: { mode: 'focus', sound: true },
    windowFocused: false,
    targetFocused: false,
  })
  const win1 = makeFakeWindow(1)
  const win2 = makeFakeWindow(2)
  const agents = [
    {
      id: 'agent-1',
      title: 'Claude',
      connected: true,
      needs: 'Solve CAPTCHA',
      needId: 1,
      needTabId: null,
    },
  ]
  const panelOpens: number[] = []

  // Prompt initially lands on secondary Window 2 (focusedOrLast).
  const initialTargets = collectWaitingAgentTargets({
    profileId: 'default',
    agents,
    loginPrompts: [],
    permissionEntries: [],
    windows: [win1, win2],
    byPageId: () => null,
    fallbackWindow: () => win2,
  })
  assert.equal(initialTargets.length, 1)
  const [first] = initialTargets
  assert.ok(first !== undefined)
  assert.equal(first.window.id, 2)

  h.attention.reconcile(new Set(initialTargets.map((item) => item.key)))
  assert.equal(
    h.attention.notify({
      key: first.key,
      agentName: first.agentName,
      body: first.body,
      windowId: first.window.id,
      tabId: first.tabId,
      onFocusExtra: () => {
        panelOpens.push(first.window.id)
      },
    }),
    'focused',
  )
  assert.equal(h.bounces, 1)
  assert.equal(h.notifications.length, 1)
  assert.deepEqual(h.focusedTargets, [{ windowId: 2, tabId: null, automatic: true }])
  assert.deepEqual(panelOpens, [2])

  // Secondary Window 2 closes; reconcile + notify keeps the surviving key on Window 1 without re-firing.
  const survivingTargets = collectWaitingAgentTargets({
    profileId: 'default',
    agents,
    loginPrompts: [],
    permissionEntries: [],
    windows: [win1],
    byPageId: () => null,
    fallbackWindow: () => win1,
  })
  assert.equal(survivingTargets.length, 1)
  const [rerouted] = survivingTargets
  assert.ok(rerouted !== undefined)
  assert.equal(rerouted.key, first.key)
  assert.equal(rerouted.window.id, 1)

  h.attention.reconcile(new Set(survivingTargets.map((item) => item.key)))
  assert.deepEqual(h.closedNotifications, [])
  assert.equal(
    h.attention.notify({
      key: rerouted.key,
      agentName: rerouted.agentName,
      body: rerouted.body,
      windowId: rerouted.window.id,
      tabId: rerouted.tabId,
      onFocusExtra: () => {
        panelOpens.push(rerouted.window.id)
      },
    }),
    'duplicate',
  )
  assert.equal(h.bounces, 1)
  assert.deepEqual(h.flashes, [2])
  assert.equal(h.notifications.length, 1)
  assert.equal(h.focusedTargets.length, 1)

  // Clicking the still-open OS notification routes to the surviving Window 1, not dead Window 2.
  h.notifications[0]?.onClick()
  assert.deepEqual(h.focusedTargets, [
    { windowId: 2, tabId: null, automatic: true },
    { windowId: 1, tabId: null, automatic: false },
  ])
  assert.deepEqual(panelOpens, [2, 1])
})

void test('Auto focus mode preserves active LoginDesk Settings draft while explicit click still navigates', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-draft-guard-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })
  const cipher: Cipher = {
    problem: () => Promise.resolve(null),
    encrypt: (text) => Promise.resolve(Buffer.from(text)),
    decrypt: (data) => Promise.resolve(data.toString()),
  }
  const vault = new Vault(join(root, 'accounts'), cipher)
  const desk = new LoginDesk(
    vault,
    () => undefined,
    () => undefined,
    () => false,
    {
      takesFiles: () => false,
      takeFiles: () => undefined,
    },
  )
  t.after(() => {
    desk.dispose()
  })

  // Agent A triggers request_login and the user opens the draft form in Settings on Window 10.
  const agentA = { id: 'agent-a', client: 'claude-code', folder: '~/a', name: 'A', title: 'A' }
  const pendingAdd = desk.request(
    agentA,
    {
      origin: 'https://bank.example',
      name: 'Bank',
      username: 'ada',
      kind: 'password',
      password: '',
      code: '',
    },
    5000,
    { windowId: 10 },
  )
  const addPrompt = desk.pendingAgentPrompts()[0]
  assert.ok(addPrompt !== undefined)
  assert.equal(desk.hasDraft(10), false)
  assert.equal(
    await desk.answer(
      addPrompt.id,
      { type: 'now' },
      {
        windowId: 10,
        resolveOwner: (target) => target.windowId ?? null,
        fallbackWindowId: 10,
      },
    ),
    true,
  )
  assert.equal(desk.hasDraft(10), true)

  // Agent B asks for attention in 'focus' mode targeting Window 10 while Settings shows the draft.
  let settingsActive = true
  let extraCalled = 0
  const h = makeHarness({
    settings: { mode: 'focus', sound: true },
    windowFocused: false,
    targetFocused: false,
    canFocusTarget: (windowId, _tabId, options) =>
      !(options.automatic && settingsActive && desk.hasDraft(windowId)),
  })
  const outcome = h.attention.notify(
    samplePrompt({
      key: 'ask:default:agent-b:1',
      windowId: 10,
      tabId: 77,
      onFocusExtra: () => {
        extraCalled++
      },
    }),
  )
  // Auto-focus is deferred (draft untouched, visual/OS cues still fired); explicit click navigates.
  assert.equal(outcome, 'notified')
  assert.equal(desk.hasDraft(10), true)
  assert.equal(h.notifications.length, 1)
  assert.deepEqual(h.focusedTargets, [])
  assert.equal(extraCalled, 0)

  h.notifications[0]?.onClick()
  assert.deepEqual(h.focusedTargets, [{ windowId: 10, tabId: 77, automatic: false }])
  assert.equal(extraCalled, 1)

  settingsActive = false
  desk.dispose()
  await pendingAdd
})

void test('Resolved or cleared prompts close OS notification handles and ignore stale notification clicks', () => {
  const h = makeHarness({
    settings: { mode: 'alert', sound: true },
    windowFocused: false,
    targetFocused: false,
  })
  let extraCalled = 0
  h.attention.notify(
    samplePrompt({
      key: 'ask:default:agent-1:1',
      windowId: 10,
      tabId: null,
      onFocusExtra: () => {
        extraCalled++
      },
    }),
  )
  h.attention.notify(samplePrompt({ key: 'login:default:2', windowId: 11, tabId: 50 }))
  assert.equal(h.notifications.length, 2)
  assert.deepEqual(h.closedNotifications, [])

  // Reconciling out the first prompt closes its OS notification and turns a stale click into a no-op.
  h.attention.reconcile(new Set(['login:default:2']))
  assert.deepEqual(h.closedNotifications, [0])
  h.notifications[0]?.onClick()
  assert.deepEqual(h.focusedTargets, [])
  assert.equal(extraCalled, 0)

  // clearAll (e.g. on will-quit) closes any remaining notification handle and ignores clicks.
  h.attention.clearAll()
  assert.deepEqual(h.closedNotifications, [0, 1])
  h.notifications[1]?.onClick()
  assert.deepEqual(h.focusedTargets, [])
})

void test('Disconnected agent in BACK_WITHIN window does not trigger permission alerts or waiting targets', () => {
  const win = makeFakeWindow(1, { tabOwners: { 42: 'agent-1' } })
  const permissionEntries = [{ id: 9, pageId: 42, body: 'Allow notifications?' }]

  // During the 45s BACK_WITHIN window, the tab is still owned by agent-1, but connected === false.
  const disconnectedTargets = collectWaitingAgentTargets({
    profileId: 'default',
    agents: [
      {
        id: 'agent-1',
        title: 'Claude',
        connected: false,
        needs: null,
        needId: 0,
        needTabId: null,
      },
    ],
    loginPrompts: [],
    permissionEntries,
    windows: [win],
    byPageId: (pageId) => (pageId === 42 ? win : null),
    fallbackWindow: () => win,
  })
  assert.deepEqual(disconnectedTargets, [])

  // Once connected === true, the exact same permission prompt resolves cleanly.
  const connectedTargets = collectWaitingAgentTargets({
    profileId: 'default',
    agents: [
      {
        id: 'agent-1',
        title: 'Claude',
        connected: true,
        needs: null,
        needId: 0,
        needTabId: null,
      },
    ],
    loginPrompts: [],
    permissionEntries,
    windows: [win],
    byPageId: (pageId) => (pageId === 42 ? win : null),
    fallbackWindow: () => win,
  })
  assert.equal(connectedTargets.length, 1)
  const [connectedTarget] = connectedTargets
  assert.ok(connectedTarget !== undefined)
  assert.equal(connectedTarget.key, 'perm:default:9')
  assert.equal(connectedTarget.window.id, 1)
  assert.equal(connectedTarget.tabId, 42)
})

void test('A sign-in question from a forgotten agent is not alerted; one that precedes its agent is', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const agents = new Agents(() => undefined)
  const gone = agents.connect('claude-code', '/tmp/project')
  gone.disconnect()
  t.mock.timers.runAll()
  agents.prune(() => false)
  assert.equal(agents.get(gone.id), undefined)
  const win = makeFakeWindow(1, {})
  const targets = collectWaitingAgentTargets({
    profileId: 'default',
    agents: agents.all(),
    hasLeft: (id) => agents.hasLeft(id),
    loginPrompts: [gone.id, 'agent-2'].map((agentId, id) => ({
      id,
      agentId,
      agentName: 'Claude',
      body: 'Sign in?',
      tabId: null,
      windowId: 1,
    })),
    permissionEntries: [],
    windows: [win],
    byPageId: () => null,
    fallbackWindow: () => win,
  })
  assert.deepEqual(
    targets.map((target) => target.agentId),
    ['agent-2'],
  )
})
