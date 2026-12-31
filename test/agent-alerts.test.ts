import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  AgentAttention,
  type AttentionNotification,
  type AttentionPrompt,
  type AttentionSettings,
} from '../src/main/agent-attention.ts'
import { AppContext } from '../src/main/app-context.ts'
import {
  Permissions,
  type PermissionPageLike,
  type PermissionSessionLike,
} from '../src/main/permissions.ts'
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
  focusedTargets: { windowId: number; tabId: number | null }[]
  notifications: AttentionNotification[]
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
    ...overrides,
  }
  const harness: Harness = {
    ...state,
    attention: new AgentAttention({
      hiddenOrQuiet: () => harness.hiddenOrQuiet,
      getSettings: () => harness.settings,
      isWindowFocused: () => harness.windowFocused,
      isTargetFocused: () => harness.targetFocused,
      focusTarget: (windowId, tabId) => {
        harness.focusedTargets.push({ windowId, tabId })
      },
      dockBounce: () => {
        harness.bounces++
      },
      flashFrame: (windowId) => {
        harness.flashes.push(windowId)
      },
      showNotification: (notification) => {
        harness.notifications.push(notification)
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
  assert.deepEqual(h.focusedTargets, [{ windowId: 10, tabId: 42 }])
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
  assert.deepEqual(h.focusedTargets, [{ windowId: 10, tabId: 42 }])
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
    { windowId: 10, tabId: 42 },
    { windowId: 10, tabId: 99 },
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
