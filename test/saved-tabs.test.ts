import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  cascadeWindowBounds,
  clampWindowBounds,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  SavedTabs,
  WINDOW_CASCADE_OFFSET,
  type SavedSession,
  type SavedTab,
} from '../src/main/saved-tabs.ts'
import { extractWebUrlFromArgv, isWebUrl, parseWebUrl } from '../src/shared/address.ts'

function makeTab(url: string, title: string, extra: Partial<SavedTab> = {}): SavedTab {
  return {
    url,
    title,
    icon: '',
    accountId: null,
    back: [],
    forward: [],
    ...extra,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

void test('SavedTabs v2 round-trips multiple windows with bounds and mirrors primary tabs/active', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'fresta-saved-tabs-v2-'))
  t.after(() => {
    rmSync(folder, { recursive: true, force: true })
  })
  const file = join(folder, 'tabs.json')
  const windows: SavedSession[] = [
    {
      tabs: [
        makeTab('https://one.test/a', 'One A', { pinned: true }),
        makeTab('https://user:secret@one.test/b', 'One B'),
      ],
      active: 1,
      bounds: { x: 100, y: 80, width: 1200, height: 820 },
    },
    {
      tabs: [makeTab('https://two.test/', 'Two', { accountId: 'acc-1' })],
      active: 0,
      bounds: { x: 126, y: 106, width: 1100, height: 760 },
    },
  ]

  const writer = new SavedTabs(file, () => windows)
  writer.finish()

  const rawText = readFileSync(file, 'utf8')
  assert.doesNotMatch(rawText, /secret/)
  const parsed: unknown = JSON.parse(rawText)
  assert.ok(isRecord(parsed))
  assert.equal(parsed['version'], 2)
  assert.ok(Array.isArray(parsed['windows']))
  assert.equal(parsed['windows'].length, 2)
  assert.ok(Array.isArray(parsed['tabs']))
  assert.equal(parsed['tabs'].length, 2)
  assert.equal(parsed['active'], 1)

  const reader = new SavedTabs(file, () => null)
  const restored = reader.readWindows()
  assert.deepEqual(restored, [
    {
      tabs: [
        makeTab('https://one.test/a', 'One A', { pinned: true }),
        makeTab('https://one.test/b', 'One B'),
      ],
      active: 1,
      bounds: { x: 100, y: 80, width: 1200, height: 820 },
    },
    {
      tabs: [makeTab('https://two.test/', 'Two', { accountId: 'acc-1' })],
      active: 0,
      bounds: { x: 126, y: 106, width: 1100, height: 760 },
    },
  ])
  assert.deepEqual(reader.read(), restored[0])
})

void test('SavedTabs reads legacy v1 { tabs, active } format seamlessly', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'fresta-saved-tabs-v1-'))
  t.after(() => {
    rmSync(folder, { recursive: true, force: true })
  })
  const file = join(folder, 'tabs.json')
  writeFileSync(
    file,
    JSON.stringify({
      tabs: [
        {
          url: 'https://legacy-a.test/',
          title: 'Legacy A',
          icon: '',
          accountId: null,
          pinned: true,
          back: [{ url: 'https://before.test/', title: 'Before' }],
          forward: [],
        },
        {
          url: 'file:///etc/passwd',
          title: 'Unsafe',
        },
        {
          url: 'https://legacy-b.test/',
          title: 'Legacy B',
          icon: '',
          accountId: 'acc-9',
          back: [],
          forward: [],
        },
        {
          url: 'https://legacy-c.test/',
          title: 'Legacy C',
          icon: '',
          accountId: null,
          back: [],
          forward: [],
        },
      ],
      active: 2,
    }),
  )

  const reader = new SavedTabs(file, () => null)
  const windows = reader.readWindows()
  assert.equal(windows.length, 1)
  const [firstWindow] = windows
  assert.ok(firstWindow !== undefined)
  assert.deepEqual(firstWindow, {
    tabs: [
      makeTab('https://legacy-a.test/', 'Legacy A', {
        pinned: true,
        back: [{ url: 'https://before.test/', title: 'Before' }],
      }),
      makeTab('https://legacy-b.test/', 'Legacy B', { accountId: 'acc-9' }),
      makeTab('https://legacy-c.test/', 'Legacy C'),
    ],
    active: 1,
  })
  assert.equal('bounds' in firstWindow, false)

  // When the persisted active index pointed at a filtered invalid URL, active falls back to 0.
  writeFileSync(
    file,
    JSON.stringify({
      version: 2,
      windows: [
        {
          tabs: [
            { url: 'https://kept-a.test/', title: 'A' },
            { url: 'javascript:alert(1)', title: 'Bad' },
            { url: 'https://kept-b.test/', title: 'B' },
          ],
          active: 1,
        },
      ],
    }),
  )
  assert.equal(reader.readWindows()[0]?.active, 0)
})

void test('SavedTabs before-quit snapshot locks persistence so subsequent window closes do not drop windows', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const folder = mkdtempSync(join(tmpdir(), 'fresta-saved-tabs-quit-'))
  t.after(() => {
    rmSync(folder, { recursive: true, force: true })
  })
  const file = join(folder, 'tabs.json')
  const win1: SavedSession = {
    tabs: [makeTab('https://win1.test/', 'Win 1')],
    active: 0,
    bounds: { x: 40, y: 40, width: 1000, height: 700 },
  }
  const win2: SavedSession = {
    tabs: [makeTab('https://win2.test/', 'Win 2')],
    active: 0,
    bounds: { x: 66, y: 66, width: 1000, height: 700 },
  }
  let liveWindows: SavedSession[] | null = [win1, win2]
  const savedTabs = new SavedTabs(file, () => liveWindows)

  // `before-quit` captures all open windows before Electron closes them one by one.
  savedTabs.finish(liveWindows)

  // Window 1 closes, then Window 2 closes (touch + finish must not overwrite the full snapshot).
  liveWindows = [win2]
  savedTabs.touch()
  t.mock.timers.tick(2000)
  savedTabs.finish([win2])
  liveWindows = []
  savedTabs.finish([])

  const restored = savedTabs.readWindows()
  assert.deepEqual(
    restored.map((win) => win.tabs.map((tab) => tab.url)),
    [['https://win1.test/'], ['https://win2.test/']],
  )
})

void test('SavedTabs.rearm unlocks persistence after last window closes without clobbering disk until next save', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const folder = mkdtempSync(join(tmpdir(), 'fresta-saved-tabs-rearm-'))
  t.after(() => {
    rmSync(folder, { recursive: true, force: true })
  })
  const file = join(folder, 'tabs.json')
  const firstSession: SavedSession[] = [
    { tabs: [makeTab('https://first.test/', 'First')], active: 0 },
  ]
  const secondSession: SavedSession[] = [
    { tabs: [makeTab('https://second.test/', 'Second')], active: 0 },
  ]
  let current: SavedSession[] | null = firstSession
  const savedTabs = new SavedTabs(file, () => current)

  // Closing the last window on macOS saves its tabs and locks SavedTabs.
  savedTabs.finish(firstSession)
  assert.deepEqual(
    savedTabs.readWindows().map((win) => win.tabs[0]?.url),
    ['https://first.test/'],
  )

  // Initial blank tab setup before rearm() must not schedule a wipe of tabs.json.
  current = [{ tabs: [makeTab('about:blank', 'New Tab')], active: 0 }]
  savedTabs.touch()
  savedTabs.rearm()
  t.mock.timers.tick(1000)
  assert.deepEqual(
    savedTabs.readWindows().map((win) => win.tabs[0]?.url),
    ['https://first.test/'],
  )

  // Async blank-only publishes after rearm() still preserve tabs.json until a real tab is opened.
  savedTabs.touch()
  t.mock.timers.tick(1000)
  assert.deepEqual(
    savedTabs.readWindows().map((win) => win.tabs[0]?.url),
    ['https://first.test/'],
  )

  // Once the new window navigates to a real web page, persistence writes the new session.
  current = secondSession
  savedTabs.touch()
  t.mock.timers.tick(1000)
  assert.deepEqual(
    savedTabs.readWindows().map((win) => win.tabs[0]?.url),
    ['https://second.test/'],
  )

  // After a real save in the re-armed session, clearing all web tabs persists empty windows normally.
  current = [{ tabs: [makeTab('about:blank', 'New Tab')], active: 0 }]
  savedTabs.touch()
  t.mock.timers.tick(1000)
  assert.deepEqual(savedTabs.readWindows(), [])
})

void test('clampWindowBounds and cascadeWindowBounds keep off-screen, oversized, and cascaded windows inside workArea', () => {
  const primary = { x: 0, y: 25, width: 1440, height: 875 }

  // Disconnected external monitor bounds clamp back onto the primary display.
  assert.deepEqual(clampWindowBounds({ x: 2560, y: 120, width: 1360, height: 880 }, primary), {
    x: 80,
    y: 25,
    width: 1360,
    height: 875,
  })

  // Oversized window shrinks to fit workArea without going off-screen.
  assert.deepEqual(clampWindowBounds({ x: -200, y: -50, width: 3000, height: 2000 }, primary), {
    x: 0,
    y: 25,
    width: 1440,
    height: 875,
  })

  // Tiny bounds clamp up to minimum window dimensions.
  assert.deepEqual(clampWindowBounds({ x: 50, y: 60, width: 100, height: 100 }, primary), {
    x: 50,
    y: 60,
    width: MIN_WINDOW_WIDTH,
    height: MIN_WINDOW_HEIGHT,
  })

  // Negative secondary-monitor coordinates stay valid within their own workArea.
  const leftMonitor = { x: -1920, y: 0, width: 1920, height: 1080 }
  assert.deepEqual(clampWindowBounds({ x: -2400, y: -20, width: 1200, height: 800 }, leftMonitor), {
    x: -1920,
    y: 0,
    width: 1200,
    height: 800,
  })

  // Cascading offsets by (+26, +26) and clamps gently against the bottom-right edge.
  assert.deepEqual(cascadeWindowBounds({ x: 100, y: 100, width: 1000, height: 700 }, primary), {
    x: 100 + WINDOW_CASCADE_OFFSET,
    y: 100 + WINDOW_CASCADE_OFFSET,
    width: 1000,
    height: 700,
  })
  assert.deepEqual(cascadeWindowBounds({ x: 430, y: 190, width: 1000, height: 700 }, primary), {
    x: 440,
    y: 200,
    width: 1000,
    height: 700,
  })
})

void test('isWebUrl, parseWebUrl, and extractWebUrlFromArgv allow only http(s) URLs and reject dangerous schemes', () => {
  assert.equal(isWebUrl('https://example.com/path?a=1'), true)
  assert.equal(isWebUrl('http://localhost:3000/'), true)
  assert.equal(isWebUrl('file:///etc/passwd'), false)
  assert.equal(isWebUrl('javascript:alert(1)'), false)
  assert.equal(isWebUrl('data:text/html,<h1>hi</h1>'), false)
  assert.equal(isWebUrl('about:blank'), false)
  assert.equal(isWebUrl('https://'), false)

  assert.equal(parseWebUrl('  https://example.com/test  '), 'https://example.com/test')
  assert.equal(
    parseWebUrl('https://alice:s3cr3t@example.com/path?x=1'),
    'https://example.com/path?x=1',
  )
  assert.equal(parseWebUrl('file:///etc/passwd'), null)
  assert.equal(parseWebUrl('javascript:alert(1)'), null)
  assert.equal(parseWebUrl(undefined), null)

  assert.equal(
    extractWebUrlFromArgv([
      '/Applications/Fresta.app/Contents/MacOS/Fresta',
      '--hidden',
      '--user-data-dir=/tmp/profile',
      'file:///etc/passwd',
      'https://alice:s3cr3t@example.com/opened',
    ]),
    'https://example.com/opened',
  )
  assert.equal(
    extractWebUrlFromArgv([
      '/Applications/Fresta.app/Contents/MacOS/Fresta',
      'javascript:alert(1)',
      'data:text/html,hi',
      '--quiet',
    ]),
    null,
  )
})
