import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import {
  collectWaitingAgentTargets,
  firstQuestions,
  nextRequest,
  requestsOf,
  type WaitingWindowLike,
} from '../src/main/agent-attention.ts'
import { Agent, Agents } from '../src/main/agents/agents.ts'
import {
  Permissions,
  type PermissionPageLike,
  type PermissionSessionLike,
} from '../src/main/permissions.ts'
import { readSettings, writeSettings } from '../src/main/settings-file.ts'
import { bodyOfAgentPrompt } from '../src/main/vault/prompt-targets.ts'
import {
  clampHudPosition,
  HUD_COMPACT_SIZE,
  HUD_MARGIN,
  HUD_WIDTH,
  hudBounds,
  hudBoundsForCorner,
  hudLine,
  nearestHudCorner,
  updateOverlayBounds,
  type HudArea,
  type HudBounds,
} from '../src/shared/hud.ts'
import { texts } from '../src/main/language.ts'
import { questionOf, siteLabel } from '../src/shared/permissions.ts'
import { HUD_CORNERS, parseSettings } from '../src/shared/settings.ts'
import { PANEL_WIDTH, TOOLBAR_HEIGHT } from '../src/shared/types.ts'

const CONTENT: HudArea = { left: 0, top: TOOLBAR_HEIGHT, right: 1360, bottom: 880 }
const WINDOW_SIZE = { width: 1360, height: 880 }
const FIND_SIZE = { width: 372, height: 72 }
const UPDATE_WIDTH = 396

const rectsOverlap = (a: HudBounds, b: HudBounds): boolean =>
  a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y

test('clampHudPosition keeps the HUD inside the visible page area, survives tiny viewports, and handles non-finite inputs', () => {
  assert.deepEqual(clampHudPosition(200.4, 300.6, HUD_WIDTH, 120, CONTENT), { x: 200, y: 301 })
  assert.deepEqual(clampHudPosition(-500, -100, HUD_WIDTH, 120, CONTENT), {
    x: HUD_MARGIN,
    y: TOOLBAR_HEIGHT + HUD_MARGIN,
  })
  assert.deepEqual(clampHudPosition(5000, 5000, HUD_WIDTH, 120, CONTENT), {
    x: CONTENT.right - HUD_WIDTH - HUD_MARGIN,
    y: CONTENT.bottom - 120 - HUD_MARGIN,
  })

  // Viewport narrower than HUD + 2*margin but >= HUD width clamps inside [left, right - width].
  const tight: HudArea = { left: 0, top: TOOLBAR_HEIGHT, right: HUD_WIDTH + 6, bottom: 214 }
  assert.deepEqual(clampHudPosition(100, 500, HUD_WIDTH, 120, tight), { x: 6, y: 94 })

  // Tiny viewport smaller than HUD never overlaps the toolbar.
  const tiny: HudArea = { left: 0, top: TOOLBAR_HEIGHT, right: 200, bottom: 140 }
  assert.deepEqual(clampHudPosition(100, 100, HUD_WIDTH, 120, tiny), { x: 0, y: TOOLBAR_HEIGHT })

  // +Infinity clamps to max, -Infinity clamps to min, and NaN falls back to min.
  assert.deepEqual(
    clampHudPosition(Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, HUD_WIDTH, 100, CONTENT),
    { x: CONTENT.right - HUD_WIDTH - HUD_MARGIN, y: TOOLBAR_HEIGHT + HUD_MARGIN },
  )
  assert.deepEqual(
    clampHudPosition(Number.NaN, Number.POSITIVE_INFINITY, HUD_WIDTH, 100, CONTENT),
    { x: HUD_MARGIN, y: CONTENT.bottom - 100 - HUD_MARGIN },
  )
})

test('hudBounds docks cleanly in all 4 corners and respects the toolbar and open side panel', () => {
  assert.deepEqual(hudBounds('bottom-right', HUD_WIDTH, 120, CONTENT), {
    x: 1360 - HUD_WIDTH - HUD_MARGIN,
    y: 880 - 120 - HUD_MARGIN,
    width: HUD_WIDTH,
    height: 120,
  })
  assert.deepEqual(hudBounds('bottom-left', HUD_WIDTH, 120, CONTENT), {
    x: HUD_MARGIN,
    y: 880 - 120 - HUD_MARGIN,
    width: HUD_WIDTH,
    height: 120,
  })
  assert.deepEqual(hudBounds('top-right', HUD_COMPACT_SIZE, HUD_COMPACT_SIZE, CONTENT), {
    x: 1360 - HUD_COMPACT_SIZE - HUD_MARGIN,
    y: TOOLBAR_HEIGHT + HUD_MARGIN,
    width: HUD_COMPACT_SIZE,
    height: HUD_COMPACT_SIZE,
  })
  assert.deepEqual(hudBounds('top-left', HUD_COMPACT_SIZE, HUD_COMPACT_SIZE, CONTENT), {
    x: HUD_MARGIN,
    y: TOOLBAR_HEIGHT + HUD_MARGIN,
    width: HUD_COMPACT_SIZE,
    height: HUD_COMPACT_SIZE,
  })

  const withPanel: HudArea = {
    left: 0,
    top: TOOLBAR_HEIGHT,
    right: 1360 - PANEL_WIDTH,
    bottom: 880,
  }
  assert.deepEqual(hudBounds('bottom-right', HUD_COMPACT_SIZE, HUD_COMPACT_SIZE, withPanel), {
    x: 1360 - PANEL_WIDTH - HUD_COMPACT_SIZE - HUD_MARGIN,
    y: 880 - HUD_COMPACT_SIZE - HUD_MARGIN,
    width: HUD_COMPACT_SIZE,
    height: HUD_COMPACT_SIZE,
  })
})

test('overlay collision helpers keep Find and Update cards clear of the HUD in all 4 corners', () => {
  const findRect: HudBounds = {
    x: CONTENT.right - FIND_SIZE.width,
    y: TOOLBAR_HEIGHT,
    width: FIND_SIZE.width,
    height: FIND_SIZE.height,
  }
  for (const corner of HUD_CORNERS) {
    for (const [w, h] of [
      [HUD_WIDTH, 120],
      [HUD_COMPACT_SIZE, HUD_COMPACT_SIZE],
    ] as const) {
      const hud = hudBoundsForCorner(corner, w, h, CONTENT, FIND_SIZE)
      assert.equal(rectsOverlap(hud, findRect), false)
      const update = updateOverlayBounds(WINDOW_SIZE, UPDATE_WIDTH, 160, TOOLBAR_HEIGHT, hud)
      assert.equal(rectsOverlap(update, hud), false)
    }
  }

  // Top-right HUD shifts below Find by Find's height + margin; top-left stays at toolbar edge when wide.
  const topRightCompact = hudBoundsForCorner(
    'top-right',
    HUD_COMPACT_SIZE,
    HUD_COMPACT_SIZE,
    CONTENT,
    FIND_SIZE,
  )
  assert.equal(topRightCompact.y, TOOLBAR_HEIGHT + FIND_SIZE.height + HUD_MARGIN)
  assert.equal(
    hudBoundsForCorner('top-left', HUD_WIDTH, 120, CONTENT, FIND_SIZE).y,
    TOOLBAR_HEIGHT + HUD_MARGIN,
  )

  // Narrow 640px window avoids horizontal collisions with both Find (top-left) and Update (bottom-right).
  const narrowArea: HudArea = { left: 0, top: TOOLBAR_HEIGHT, right: 640, bottom: 480 }
  const narrowFind: HudBounds = {
    x: 640 - FIND_SIZE.width,
    y: TOOLBAR_HEIGHT,
    width: FIND_SIZE.width,
    height: FIND_SIZE.height,
  }
  const narrowTopLeft = hudBoundsForCorner('top-left', HUD_WIDTH, 120, narrowArea, FIND_SIZE)
  assert.equal(rectsOverlap(narrowTopLeft, narrowFind), false)

  const narrowBottomRight = hudBoundsForCorner('bottom-right', HUD_WIDTH, 120, narrowArea)
  const narrowUpdate = updateOverlayBounds(
    { width: 640, height: 480 },
    UPDATE_WIDTH,
    160,
    TOOLBAR_HEIGHT,
    narrowBottomRight,
  )
  assert.equal(rectsOverlap(narrowUpdate, narrowBottomRight), false)
  assert.equal(narrowUpdate.y, narrowBottomRight.y - 160)

  // Bottom-left HUD stacks Update cleanly above it; hidden HUD keeps Update anchored to bottom.
  const bottomLeftHud = hudBoundsForCorner('bottom-left', HUD_WIDTH, 120, CONTENT)
  assert.equal(
    updateOverlayBounds(WINDOW_SIZE, UPDATE_WIDTH, 160, TOOLBAR_HEIGHT, bottomLeftHud).y,
    bottomLeftHud.y - 160,
  )
  assert.equal(
    updateOverlayBounds(WINDOW_SIZE, UPDATE_WIDTH, 160, TOOLBAR_HEIGHT, null).y,
    WINDOW_SIZE.height - 160,
  )
})

test('nearestHudCorner selects the closest quadrant and breaks exact ties deterministically', () => {
  const w = HUD_COMPACT_SIZE
  const h = HUD_COMPACT_SIZE

  assert.equal(nearestHudCorner({ x: 40, y: 120, width: w, height: h }, CONTENT), 'top-left')
  assert.equal(nearestHudCorner({ x: 1200, y: 120, width: w, height: h }, CONTENT), 'top-right')
  assert.equal(nearestHudCorner({ x: 40, y: 780, width: w, height: h }, CONTENT), 'bottom-left')
  assert.equal(nearestHudCorner({ x: 1200, y: 780, width: w, height: h }, CONTENT), 'bottom-right')

  const midX = (CONTENT.left + CONTENT.right) / 2 - w / 2
  const midY = (CONTENT.top + CONTENT.bottom) / 2 - h / 2
  assert.equal(nearestHudCorner({ x: midX, y: midY, width: w, height: h }, CONTENT), 'bottom-right')
})

test('settings validate and persist hudCorner and hudCompact with safe defaults', () => {
  for (const corner of HUD_CORNERS) {
    const parsed = parseSettings({ hudCorner: corner, hudCompact: true })
    assert.equal(parsed.hudCorner, corner)
    assert.equal(parsed.hudCompact, true)
  }

  const base = parseSettings({ hudCorner: 'top-left', hudCompact: true })
  const invalid = parseSettings({ hudCorner: 'toString', hudCompact: 'yes' }, base)
  assert.equal(invalid.hudCorner, 'top-left')
  assert.equal(invalid.hudCompact, true)

  const invalidDefaults = parseSettings({ hudCorner: 'center', hudCompact: 1 })
  assert.equal(invalidDefaults.hudCorner, 'bottom-right')
  assert.equal(invalidDefaults.hudCompact, false)

  const dir = mkdtempSync(join(tmpdir(), 'fresta-hud-settings-'))
  try {
    const file = join(dir, 'settings.json')
    writeSettings(file, parseSettings({ hudCorner: 'top-right', hudCompact: true }))
    const loaded = readSettings(file)
    assert.equal(loaded.hudCorner, 'top-right')
    assert.equal(loaded.hudCompact, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

const SAID = 'Your request is sent. Now the notifications.'
const LONG = 'a'.repeat(400)
const readingTime = (text: string): number => 5000 + text.length * 60

function startAgent(t: TestContext): Agent {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const agent = new Agent(
    { id: 'agent-1', name: 'Claude', folder: '~/fresta', color: '#5aa9ff', client: 'claude-code' },
    () => undefined,
  )
  agent.greet()
  return agent
}

const said = (agent: Agent): string | undefined => {
  const line = hudLine(agent.state, Date.now())
  return line !== null && 'text' in line ? line.text : undefined
}

const say = (agent: Agent, message: string): Promise<void> =>
  agent.during('Writing to you', () => {
    agent.log('message', message)
    return Promise.resolve()
  })

test('a message stays, with the card, for its reading time and no longer', async (t) => {
  const agent = startAgent(t)
  await say(agent, LONG)
  const at = Date.now()
  // The screen reads the clock of another process, which may be a little behind.
  assert.equal(hudLine(agent.state, at - 500)?.kind, 'message')
  assert.equal(hudLine(agent.state, at - 60_000), null)
  t.mock.timers.tick(20_000)
  t.mock.timers.tick(readingTime(LONG) - 20_001)
  assert.equal(said(agent), LONG)
  assert.notEqual(agent.doing, null)
  t.mock.timers.tick(1)
  assert.equal(said(agent), undefined)
  assert.equal(agent.doing, null)
})

test('what was said while the person had control shows after Continue, even if it went quiet', async (t) => {
  const agent = startAgent(t)
  await say(agent, 'Before')
  agent.setPaused(true)
  assert.equal(hudLine(agent.state, Date.now())?.kind, 'paused')
  await say(agent, SAID)
  t.mock.timers.tick(60_000)
  assert.equal(agent.doing, null)
  agent.setPaused(false)
  t.mock.timers.tick(0)
  assert.equal(said(agent), SAID)
  assert.notEqual(agent.doing, null)
  t.mock.timers.tick(readingTime(SAID))
  assert.equal(said(agent), undefined)
  assert.equal(agent.doing, null)
})

test('a request or a question takes the card, and nothing older comes back after the answer', async (t) => {
  const agent = startAgent(t)
  agent.ask('Solve the captcha')
  await say(agent, 'Still waiting for you')
  assert.equal(said(agent), 'Solve the captcha')
  agent.resolveNeed()
  assert.equal(said(agent), undefined)

  await say(agent, SAID)
  agent.setQuestion('Can it use the account "work"?')
  assert.equal(said(agent), 'Can it use the account "work"?')
  agent.setQuestion(null)
  assert.equal(said(agent), undefined)
})

test('an agent that leaves, even during a pause, is read until the end', async (t) => {
  const agent = startAgent(t)
  agent.setPaused(true)
  await say(agent, LONG)
  t.mock.timers.tick(60_000)
  agent.disconnect()
  t.mock.timers.tick(8_000)
  assert.equal(said(agent), LONG)
  assert.notEqual(agent.doing, null)
  t.mock.timers.tick(readingTime(LONG))
  assert.equal(agent.doing, null)
})

type Page = PermissionPageLike & { readonly id: number }

const REQUESTS = {
  request: {
    text: 'Solve the captcha',
    open: (agent: Agent) => {
      agent.ask('Solve the captcha')
    },
    answer: (agent: Agent) => {
      agent.resolveNeed()
    },
  },
  question: {
    text: 'Let maps.example know your location?',
    open: (agent: Agent) => {
      agent.setQuestion('Let maps.example know your location?')
    },
    answer: (agent: Agent) => {
      agent.setQuestion(null)
    },
  },
}

type Step = 'pause' | 'say' | 'open' | 'answer' | 'continue'

/** What is done, in order, and whether what was said is still owed to the person at the end. */
const CASES: [string, Step[], boolean][] = [
  ['before', ['say', 'open', 'answer'], false],
  ['before, paused, answered first', ['pause', 'say', 'open', 'answer', 'continue'], true],
  ['before, paused, continued first', ['pause', 'say', 'open', 'continue', 'answer'], true],
  ['during', ['open', 'say', 'answer'], false],
  ['during, paused, answered first', ['pause', 'open', 'say', 'answer', 'continue'], false],
  ['during, paused, continued first', ['pause', 'open', 'say', 'continue', 'answer'], false],
  ['during, after Continue', ['pause', 'open', 'continue', 'say', 'answer'], false],
  ['after', ['open', 'answer', 'say'], true],
  ['after, paused, answered first', ['pause', 'open', 'answer', 'say', 'continue'], true],
  ['after, paused, continued first', ['pause', 'open', 'continue', 'answer', 'say'], true],
  // Only the newest counts: the one before it does not come back in its place.
  ['before and during', ['say', 'open', 'say', 'answer'], false],
  ['before and during, paused', ['pause', 'say', 'open', 'say', 'answer', 'continue'], false],
  [
    'before, and during after Continue',
    ['pause', 'say', 'open', 'continue', 'say', 'answer'],
    false,
  ],
]

/** An agent of the real registry, on a clock of the test's own. */
function connectAgent(t: TestContext): Agent {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const agents = new Agents(() => undefined)
  t.after(() => {
    agents.dispose()
  })
  return agents.connect('claude-code', '/work/one')
}

/** Does the steps, and gives back the last message said. */
async function walk(
  agent: Agent,
  request: (typeof REQUESTS)['request'],
  steps: Step[],
  after: () => void,
): Promise<string> {
  let messages = 0
  let newest = ''
  for (const step of steps) {
    if (step === 'pause') agent.setPaused(true)
    else if (step === 'continue') agent.setPaused(false)
    else if (step === 'say') await say(agent, (newest = `Message ${++messages}`))
    else request[step](agent)
    after()
  }
  return newest
}

test('only the newest message counts, whatever a pause and a request or a question do', async (t) => {
  for (const [kind, request] of Object.entries(REQUESTS)) {
    for (const [name, steps, isOwed] of CASES) {
      await t.test(`${kind}: ${name}`, async (t) => {
        const agent = connectAgent(t)
        const newest = await walk(agent, request, steps, () => undefined)
        t.mock.timers.tick(0)
        assert.equal(said(agent), isOwed ? newest : undefined)
      })
      // The card goes quiet between the steps, and still says nothing that it should not.
      await t.test(`${kind}: ${name}, slowly`, async (t) => {
        const agent = connectAgent(t)
        let isOpen = false
        let done = 0
        await walk(agent, request, steps, () => {
          const step = steps[done++]
          if (step === 'open') isOpen = true
          if (step === 'answer') isOpen = false
          if (isOpen) assert.equal(said(agent), request.text)
          t.mock.timers.tick(60_000)
        })
        assert.equal(said(agent), undefined)
      })
    }
  }
})

test('a question names the site that asked and leads to its tab, in any window', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-hud-question-'))
  const holder: {
    ask: Parameters<PermissionSessionLike<Page>['setPermissionRequestHandler']>[0]
  } = { ask: null }
  const session: PermissionSessionLike<Page> = {
    isPersistent: () => true,
    setPermissionCheckHandler: () => undefined,
    setPermissionRequestHandler: (handler) => {
      holder.ask = handler
    },
  }
  const permissions = new Permissions<Page>(
    join(root, 'permissions.json'),
    () => false,
    () => undefined,
  )
  t.after(() => {
    permissions.dispose()
    rmSync(root, { recursive: true, force: true })
  })
  permissions.watch(session)
  const agents = new Agents(() => undefined)
  t.after(() => {
    agents.dispose()
  })
  const claude = agents.connect('claude-code', '/work/one')
  const codex = agents.connect('codex', '/work/two')

  const windowOf = (id: number, tabs: Record<number, string>): WaitingWindowLike => ({
    id,
    profileId: 'default',
    isDestroyed: () => false,
    isClosing: () => false,
    hasTab: (tabId) => tabId in tabs,
    ownedTabIds: (agentId) =>
      Object.keys(tabs)
        .map(Number)
        .filter((tabId) => tabs[tabId] === agentId),
    ownerOfTab: (tabId) => tabs[tabId],
  })
  // The first agent asks from a tab that is not its last one; the second, from the other window.
  const windows = [
    windowOf(1, { 11: claude.id, 12: claude.id }),
    windowOf(2, { 21: codex.id, 22: codex.id }),
  ]
  const ask = (id: number, url: string): void => {
    holder.ask?.(
      { id, session, isDestroyed: () => false, send: () => undefined, once: () => 0, off: () => 0 },
      'geolocation',
      () => undefined,
      { requestingUrl: url },
    )
  }
  ask(11, 'https://maps.example/here')
  ask(21, 'https://shop.example/near')

  const targets = collectWaitingAgentTargets({
    profileId: 'default',
    agents: agents.all(),
    loginPrompts: [],
    permissionEntries: permissions.pendingEntries().map((entry) => ({
      id: entry.id,
      pageId: entry.page.id,
      body: questionOf(entry.permissions, texts(), entry.origin),
    })),
    windows,
    byPageId: (pageId) => windows.find((win) => win.hasTab(pageId)) ?? null,
    fallbackWindow: () => windows[0] ?? null,
  })
  const questions = firstQuestions(targets)
  for (const agent of [claude, codex]) agent.setQuestion(questions.get(agent.id) ?? null)

  assert.equal(said(claude), 'Let maps.example know your location?')
  assert.equal(said(codex), 'Let shop.example know your location?')
  assert.deepEqual(
    targets.map(({ agentId, window, tabId }) => [agentId, window.id, tabId]),
    [
      [claude.id, 1, 11],
      [codex.id, 2, 21],
    ],
  )

  // The card names the tab that asked; with no tab known, where the click goes is not claimed.
  claude.ask('Solve the captcha', 12)
  codex.ask('Read me the code')
  const requests = [
    ...requestsOf(
      collectWaitingAgentTargets({
        profileId: 'default',
        agents: agents.all(),
        loginPrompts: [],
        permissionEntries: [],
        windows,
        byPageId: (pageId) => windows.find((win) => win.hasTab(pageId)) ?? null,
        fallbackWindow: () => windows[0] ?? null,
      }),
    ).values(),
  ]
  assert.deepEqual(
    requests.map(({ tabId, askedTabId }) => [tabId, askedTabId]),
    [
      [12, 12],
      [22, null],
    ],
  )

  // Each click goes to the next one, round the list, past what is already in front.
  const after = (last: string | null, front?: string): string | undefined =>
    nextRequest(requests, last, ({ agentId }) => agentId === front)?.agentId
  assert.equal(after(null), claude.id)
  assert.equal(after(claude.id), codex.id)
  assert.equal(after(codex.id), claude.id)
  assert.equal(after(null, claude.id), codex.id)
  assert.equal(
    nextRequest(requests.slice(0, 1), null, () => true),
    undefined,
  )
})

test('a question about an account names its site, and a long host keeps its end', () => {
  const asked = { id: 1, origin: 'https://bank.example', agentId: 'agent-1', agent: 'Claude' }
  for (const prompt of [
    { ...asked, kind: 'use', folder: '~/a', name: 'work', username: '', env: '' },
    { ...asked, kind: 'change', folder: '~/a', name: 'work', username: '', env: '' },
    { ...asked, kind: 'add', name: 'work', username: 'me', saved: 0 },
  ] as const) {
    assert.match(bodyOfAgentPrompt(prompt), /bank\.example/)
  }
  const long = siteLabel(`https://paypal.example.${'a'.repeat(60)}.evil.example`)
  assert.ok(long.endsWith('.evil.example'))
})

test('a question during a pause does not take away what was not read yet', async (t) => {
  const agent = startAgent(t)
  agent.setPaused(true)
  await say(agent, SAID)
  agent.setQuestion('Let maps.example know your location?')
  t.mock.timers.tick(60_000)
  agent.setPaused(false)
  assert.equal(said(agent), 'Let maps.example know your location?')
  agent.setQuestion(null)
  t.mock.timers.tick(0)
  assert.equal(said(agent), SAID)
  assert.notEqual(agent.doing, null)
})

test('an agent that leaves while quiet is still there to say goodbye', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const agents: Agents = new Agents(() => {
    // As the window does on each change, for an agent with no tab left.
    agents.prune(() => false)
  })
  const agent = agents.connect('claude-code', '/work/one')
  agent.setPaused(true)
  t.mock.timers.tick(60_000)
  assert.equal(agent.doing, null)
  agent.disconnect()
  assert.deepEqual(agents.all(), [agent])
  assert.notEqual(agent.doing, null)
})
