import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { SavedTabs } from '../src/main/saved-tabs.ts'
import {
  canReorderTogether,
  groupTabs,
  placePinnedTabIds,
  reorderTabIds,
  sortTabsByZone,
  tabZoneOf,
  type TabOrderItem,
} from '../src/shared/tab-order.ts'

const tab = (
  id: number,
  options: { pinned?: boolean; agentId?: string | null } = {},
): TabOrderItem => ({
  id,
  pinned: options.pinned ?? false,
  agentId: options.agentId ?? null,
})

const mapOf = (items: readonly TabOrderItem[]): Map<number, TabOrderItem> =>
  new Map(items.map((item) => [item.id, item]))

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const isUnknownArray = (value: unknown): value is unknown[] => Array.isArray(value)

void test('3-zone grouping orders pinned, then agent groups in first-seen order, then normal', () => {
  const items = [
    tab(1),
    tab(2, { agentId: 'claude' }),
    tab(3, { pinned: true }),
    tab(4),
    tab(5, { agentId: 'codex' }),
    tab(6, { agentId: 'claude', pinned: true }),
    tab(7, { pinned: true }),
  ]
  assert.equal(tabZoneOf(tab(3, { pinned: true })), 'pinned')
  assert.equal(tabZoneOf(tab(6, { agentId: 'claude', pinned: true })), 'agent')
  assert.equal(tabZoneOf(tab(1)), 'normal')

  const groups = groupTabs(items).map((group) => group.map(({ id }) => id))
  assert.deepEqual(groups, [[3], [7], [2, 6], [5], [1], [4]])
  assert.deepEqual(
    sortTabsByZone(items).map(({ id }) => id),
    [3, 7, 2, 6, 5, 1, 4],
  )
})

void test('placePinnedTabIds puts pinned tabs at end of pinned zone and unpinned at start of normal', () => {
  const items = [
    tab(1, { pinned: true }),
    tab(2, { pinned: true }),
    tab(10, { agentId: 'claude' }),
    tab(3),
    tab(4),
  ]
  const order = items.map(({ id }) => id)
  const byId = mapOf(items)

  assert.deepEqual(placePinnedTabIds(order, byId, 4, true), [1, 2, 4, 10, 3])
  assert.deepEqual(placePinnedTabIds(order, byId, 1, false), [2, 10, 1, 3, 4])
  assert.deepEqual(placePinnedTabIds(order, byId, 2, true), order)
  assert.deepEqual(placePinnedTabIds(order, byId, 10, true), order)
})

void test('reorderTabIds reorders within each zone and blocks cross-zone or no-op moves', () => {
  const items = [
    tab(1, { pinned: true }),
    tab(2, { pinned: true }),
    tab(10, { agentId: 'claude' }),
    tab(11, { agentId: 'claude' }),
    tab(20, { agentId: 'codex' }),
    tab(3),
    tab(4),
    tab(5),
  ]
  const order = items.map(({ id }) => id)
  const byId = mapOf(items)

  // Pinned reorder
  assert.deepEqual(reorderTabIds(order, byId, 1, 2, 'after'), [2, 1, 10, 11, 20, 3, 4, 5])
  assert.deepEqual(reorderTabIds(order, byId, 2, 1, 'before'), [2, 1, 10, 11, 20, 3, 4, 5])

  // Normal reorder
  assert.deepEqual(reorderTabIds(order, byId, 3, 5, 'after'), [1, 2, 10, 11, 20, 4, 5, 3])
  assert.deepEqual(reorderTabIds(order, byId, 5, 3, 'before'), [1, 2, 10, 11, 20, 5, 3, 4])

  // Same-agent reorder
  assert.deepEqual(reorderTabIds(order, byId, 10, 11, 'after'), [1, 2, 11, 10, 20, 3, 4, 5])

  // Cross-zone and cross-agent moves are blocked
  assert.equal(canReorderTogether(tab(3), tab(1, { pinned: true })), false)
  assert.equal(
    canReorderTogether(tab(10, { agentId: 'claude' }), tab(20, { agentId: 'codex' })),
    false,
  )
  assert.deepEqual(reorderTabIds(order, byId, 3, 1, 'before'), order)
  assert.deepEqual(reorderTabIds(order, byId, 1, 3, 'after'), order)
  assert.deepEqual(reorderTabIds(order, byId, 10, 20, 'before'), order)
  assert.deepEqual(reorderTabIds(order, byId, 10, 3, 'before'), order)

  // No-op and malformed position moves preserve exact order
  assert.deepEqual(reorderTabIds(order, byId, 3, 3, 'before'), order)
  assert.deepEqual(reorderTabIds(order, byId, 3, 4, 'before'), order)
  assert.deepEqual(reorderTabIds(order, byId, 4, 3, 'after'), order)
  assert.deepEqual(reorderTabIds(order, byId, 3, 5, 'sideways'), order)
  assert.deepEqual(reorderTabIds(order, byId, 3, 5, null), order)
  assert.deepEqual(reorderTabIds(order, byId, 3, 5, undefined), order)
})

void test('SavedTabs omits pinned when unpinned and preserves pinned: true and order on round-trip', () => {
  const folder = mkdtempSync(join(tmpdir(), 'saved-tabs-pin-'))
  try {
    const file = join(folder, 'tabs.json')
    const writer = new SavedTabs(file, () => ({
      tabs: [
        {
          url: 'https://pinned.test/a',
          title: 'Pinned A',
          icon: '',
          accountId: null,
          pinned: true,
          back: [],
          forward: [],
        },
        {
          url: 'https://normal.test/b',
          title: 'Normal B',
          icon: '',
          accountId: null,
          pinned: false,
          back: [],
          forward: [],
        },
      ],
      active: 1,
    }))
    writer.finish()

    const raw = readFileSync(file, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    assert.ok(isRecord(parsed) && isUnknownArray(parsed['tabs']))
    const [firstRaw, secondRaw] = parsed['tabs']
    assert.ok(isRecord(firstRaw))
    assert.equal(firstRaw['pinned'], true)
    assert.ok(isRecord(secondRaw))
    assert.equal('pinned' in secondRaw, false)

    const restored = writer.read()
    assert.deepEqual(restored, {
      tabs: [
        {
          url: 'https://pinned.test/a',
          title: 'Pinned A',
          icon: '',
          accountId: null,
          pinned: true,
          back: [],
          forward: [],
        },
        {
          url: 'https://normal.test/b',
          title: 'Normal B',
          icon: '',
          accountId: null,
          back: [],
          forward: [],
        },
      ],
      active: 1,
    })
    assert.equal('pinned' in (restored.tabs[1] ?? {}), false)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

void test('SavedTabs.read ignores non-boolean pinned values', () => {
  const folder = mkdtempSync(join(tmpdir(), 'saved-tabs-pin-invalid-'))
  try {
    const file = join(folder, 'tabs.json')
    writeFileSync(
      file,
      JSON.stringify({
        tabs: [
          { url: 'https://a.test/', title: 'A', pinned: 'true' },
          { url: 'https://b.test/', title: 'B', pinned: 1 },
          { url: 'https://c.test/', title: 'C', pinned: false },
          { url: 'https://d.test/', title: 'D', pinned: true },
        ],
        active: 0,
      }),
    )
    const reader = new SavedTabs(file, () => ({ tabs: [], active: 0 }))
    const restored = reader.read()
    assert.equal(restored.tabs.length, 4)
    assert.equal('pinned' in (restored.tabs[0] ?? {}), false)
    assert.equal('pinned' in (restored.tabs[1] ?? {}), false)
    assert.equal('pinned' in (restored.tabs[2] ?? {}), false)
    assert.equal(restored.tabs[3]?.pinned, true)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
