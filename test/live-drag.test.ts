import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  computeHorizontalDragFrame,
  createHorizontalDragSnapshot,
  dropCommandOf,
  settledOffsetsOf,
  slotLeftOf,
  type HorizontalDragFrame,
} from '../src/renderer/live-drag.ts'

function boxesFromWidths<Id extends string | number>(
  entries: readonly { id: Id; width: number; acceptsDropInto?: boolean }[],
  gap: number,
  startLeft = 0,
): { id: Id; left: number; right: number; width: number; acceptsDropInto?: boolean }[] {
  let cursor = startLeft
  return entries.map((entry) => {
    const left = cursor
    const right = left + entry.width
    cursor = right + gap
    return {
      id: entry.id,
      left,
      right,
      width: entry.width,
      ...(entry.acceptsDropInto ? { acceptsDropInto: true } : {}),
    }
  })
}

void test('live-drag computes target slot, neighbor shift signs, drop commands, and settled offsets', () => {
  // Three uniform 100px tabs with 4px gap: [0..100], [104..204], [208..308], stride = 104
  const raw = boxesFromWidths(
    [
      { id: 1, width: 100 },
      { id: 2, width: 100 },
      { id: 3, width: 100 },
    ],
    4,
  )

  const snapFromFirst = createHorizontalDragSnapshot(raw, 1, 4)
  assert.ok(snapFromFirst)
  assert.equal(snapFromFirst.fromIndex, 0)
  assert.equal(snapFromFirst.gap, 4)
  assert.equal(snapFromFirst.stride, 104)

  // Moving right slightly stays in slot 0 with zero neighbor shifts
  const stay = computeHorizontalDragFrame(snapFromFirst, 40)
  assert.equal(stay.dx, 40)
  assert.equal(stay.toIndex, 0)
  assert.equal(stay.neighborOffsets.size, 0)
  assert.equal(dropCommandOf(snapFromFirst, stay), null)

  // Moving right past midpoint of slot 1 slides tab 2 LEFT (-stride)
  const toMiddle = computeHorizontalDragFrame(snapFromFirst, 60)
  assert.equal(toMiddle.toIndex, 1)
  assert.equal(toMiddle.neighborOffsets.get(2), -104)
  assert.equal(toMiddle.neighborOffsets.has(3), false)
  assert.deepEqual(dropCommandOf(snapFromFirst, toMiddle), { targetId: 2, position: 'after' })

  // Moving right past midpoint of slot 2 slides both tab 2 and tab 3 LEFT (-stride)
  const toEnd = computeHorizontalDragFrame(snapFromFirst, 200)
  assert.equal(toEnd.toIndex, 2)
  assert.equal(toEnd.neighborOffsets.get(2), -104)
  assert.equal(toEnd.neighborOffsets.get(3), -104)
  assert.deepEqual(dropCommandOf(snapFromFirst, toEnd), { targetId: 3, position: 'after' })
  assert.deepEqual(
    [...settledOffsetsOf(snapFromFirst, 2)],
    [
      [1, 208],
      [2, -104],
      [3, -104],
    ],
  )

  // Dragging last tab LEFT slides neighbors RIGHT (+stride)
  const snapFromLast = createHorizontalDragSnapshot(raw, 3, 4)
  assert.ok(snapFromLast)
  const toStart = computeHorizontalDragFrame(snapFromLast, -180)
  assert.equal(toStart.toIndex, 0)
  assert.equal(toStart.neighborOffsets.get(1), 104)
  assert.equal(toStart.neighborOffsets.get(2), 104)
  assert.deepEqual(dropCommandOf(snapFromLast, toStart), { targetId: 1, position: 'before' })
})

void test('live-drag clamps dx strictly within zone bounds (preventing cross-zone float)', () => {
  // Normal zone starting at x=200 (pinned/agent tabs live to the left of x=200)
  const raw = boxesFromWidths(
    [
      { id: 10, width: 120 },
      { id: 11, width: 120 },
    ],
    4,
    200,
  )

  const snapLeftTab = createHorizontalDragSnapshot(raw, 10, 4)
  assert.ok(snapLeftTab)
  // Dragging leftmost normal tab far left into pinned zone clamps to dx = 0
  const blockedLeft = computeHorizontalDragFrame(snapLeftTab, -300)
  assert.equal(blockedLeft.dx, 0)
  assert.equal(blockedLeft.toIndex, 0)
  assert.equal(blockedLeft.neighborOffsets.size, 0)

  // Dragging leftmost normal tab far right clamps to right edge of normal zone (dx = 124)
  const clampedRight = computeHorizontalDragFrame(snapLeftTab, 500)
  assert.equal(clampedRight.dx, 124)
  assert.equal(clampedRight.toIndex, 1)
  assert.equal(clampedRight.neighborOffsets.get(11), -124)

  // Single-item zone cannot float anywhere
  const solo = createHorizontalDragSnapshot([{ id: 99, left: 100, right: 136, width: 36 }], 99, 4)
  assert.ok(solo)
  assert.equal(computeHorizontalDragFrame(solo, -80).dx, 0)
  assert.equal(computeHorizontalDragFrame(solo, 80).dx, 0)
})

void test('live-drag handles variable-width items accurately in both directions', () => {
  // Narrow item (40px) beside wide item (176px) with 2px gap: [0..40], [42..218]
  const raw = boxesFromWidths(
    [
      { id: 'short', width: 40 },
      { id: 'long', width: 176 },
    ],
    2,
  )

  // Drag wide item LEFT past narrow item: minDx = -42, slotLeft(0) = 0, slotLeft(1) = 42
  const wideSnap = createHorizontalDragSnapshot(raw, 'long', 2)
  assert.ok(wideSnap)
  assert.equal(slotLeftOf(wideSnap, 0), 0)
  assert.equal(slotLeftOf(wideSnap, 1), 42)
  const wideMovedLeft = computeHorizontalDragFrame(wideSnap, -42)
  assert.equal(wideMovedLeft.dx, -42)
  assert.equal(wideMovedLeft.toIndex, 0)
  assert.equal(wideMovedLeft.neighborOffsets.get('short'), 178)
  // Settled positions: long -> [0..176], short -> [178..218] (exact 2px gap)
  const wideSettled = settledOffsetsOf(wideSnap, 0)
  assert.equal(wideSettled.get('long'), -42)
  assert.equal(wideSettled.get('short'), 178)

  // Drag narrow item RIGHT past wide item: maxDx = 178, slotLeft(1) = 218 - 40 = 178
  const narrowSnap = createHorizontalDragSnapshot(raw, 'short', 2)
  assert.ok(narrowSnap)
  assert.equal(slotLeftOf(narrowSnap, 1), 178)
  const narrowMovedRight = computeHorizontalDragFrame(narrowSnap, 178)
  assert.equal(narrowMovedRight.dx, 178)
  assert.equal(narrowMovedRight.toIndex, 1)
  assert.equal(narrowMovedRight.neighborOffsets.get('long'), -42)
})

void test('live-drag supports bookmark folder drop-into mode with hysteresis and excludes folders', () => {
  // link-a: [0..80], folder: [82..162] (width 80, middle 50% = [102..142]), link-b: [164..244]
  const raw = boxesFromWidths(
    [
      { id: 'link-a', width: 80 },
      { id: 'folder', width: 80, acceptsDropInto: true },
      { id: 'link-b', width: 80 },
    ],
    2,
  )

  const linkSnap = createHorizontalDragSnapshot(raw, 'link-a', 2)
  assert.ok(linkSnap)

  // Outer left 25% of folder (probeX = 95 < 102) stays before folder without sliding folder away
  const beforeFolder = computeHorizontalDragFrame(linkSnap, 55, {
    canDropInto: true,
    dropIntoProbeX: 95,
    previousDropIntoId: null,
  })
  assert.equal(beforeFolder.dropIntoId, null)
  assert.equal(beforeFolder.toIndex, 0)
  assert.equal(beforeFolder.neighborOffsets.size, 0)

  // Entering middle 50% of folder (probeX = 110 in [102..142]) activates drop-into and holds neighbors at 0
  const intoFolder = computeHorizontalDragFrame(linkSnap, 70, {
    canDropInto: true,
    dropIntoProbeX: 110,
    previousDropIntoId: null,
  })
  assert.equal(intoFolder.dropIntoId, 'folder')
  assert.equal(intoFolder.neighborOffsets.size, 0)
  assert.equal(dropCommandOf(linkSnap, intoFolder), null)

  // Hysteresis keeps drop-into active on a slight tremor into the 17%..25% band (probeX = 98 in [95.6..148.4])
  const heldByHysteresis = computeHorizontalDragFrame(linkSnap, 58, {
    canDropInto: true,
    dropIntoProbeX: 98,
    previousDropIntoId: 'folder',
  })
  assert.equal(heldByHysteresis.dropIntoId, 'folder')
  assert.equal(heldByHysteresis.neighborOffsets.size, 0)

  // Moving past the right hysteresis exit (probeX = 152 > 148.4) resumes live neighbor sliding past folder
  const exitedPastFolder = computeHorizontalDragFrame(linkSnap, 112, {
    canDropInto: true,
    dropIntoProbeX: 152,
    previousDropIntoId: 'folder',
  })
  assert.equal(exitedPastFolder.dropIntoId, null)
  assert.equal(exitedPastFolder.toIndex, 1)
  assert.equal(exitedPastFolder.neighborOffsets.get('folder'), -82)

  // Dragging a folder over another folder never enters drop-into mode (canDropInto: false)
  const twoFolders = boxesFromWidths(
    [
      { id: 'folder-1', width: 80, acceptsDropInto: true },
      { id: 'folder-2', width: 80, acceptsDropInto: true },
    ],
    2,
  )
  const folderSnap = createHorizontalDragSnapshot(twoFolders, 'folder-1', 2)
  assert.ok(folderSnap)
  const folderOverFolder = computeHorizontalDragFrame(folderSnap, 82, {
    canDropInto: false,
    dropIntoProbeX: 122,
  })
  assert.equal(folderOverFolder.dropIntoId, null)
  assert.equal(folderOverFolder.toIndex, 1)
  assert.equal(folderOverFolder.neighborOffsets.get('folder-2'), -82)
})

void test('live-drag off-center grab across links, inter-item gaps, and adjacent folders is strictly monotonic with zero flip-flops', () => {
  // Off-center grab at startX = 10 on [link-a (0..80), link-b (82..162), folder (164..244)]
  const raw = boxesFromWidths(
    [
      { id: 'link-a', width: 80 },
      { id: 'link-b', width: 80 },
      { id: 'folder', width: 80, acceptsDropInto: true },
    ],
    2,
  )
  const snap = createHorizontalDragSnapshot(raw, 'link-a', 2)
  assert.ok(snap)

  const startX = 10
  const transitions: string[] = []
  let prevDropInto: string | null = null
  for (let clientX = startX; clientX <= 260; clientX += 1) {
    const rawDx = clientX - startX
    const frame: HorizontalDragFrame<string> = computeHorizontalDragFrame(snap, rawDx, {
      canDropInto: true,
      previousDropIntoId: prevDropInto,
    })
    prevDropInto = frame.dropIntoId
    const label = frame.dropIntoId !== null ? `into:${frame.dropIntoId}` : `slot:${frame.toIndex}`
    if (transitions.at(-1) !== label) transitions.push(label)
  }
  assert.deepEqual(transitions, ['slot:0', 'slot:1', 'into:folder', 'slot:2'])

  // Adjacent folders [link-a, folder-1, folder-2, link-b] never flip-flop across the inter-folder gap
  const adjRaw = boxesFromWidths(
    [
      { id: 'link-a', width: 80 },
      { id: 'folder-1', width: 80, acceptsDropInto: true },
      { id: 'folder-2', width: 80, acceptsDropInto: true },
      { id: 'link-b', width: 80 },
    ],
    2,
  )
  const adjSnap = createHorizontalDragSnapshot(adjRaw, 'link-a', 2)
  assert.ok(adjSnap)

  const adjTransitions: string[] = []
  let adjPrevDropInto: string | null = null
  for (let rawDx = 0; rawDx <= 280; rawDx += 1) {
    const frame: HorizontalDragFrame<string> = computeHorizontalDragFrame(adjSnap, rawDx, {
      canDropInto: true,
      previousDropIntoId: adjPrevDropInto,
    })
    adjPrevDropInto = frame.dropIntoId
    const label = frame.dropIntoId !== null ? `into:${frame.dropIntoId}` : `slot:${frame.toIndex}`
    if (adjTransitions.at(-1) !== label) adjTransitions.push(label)
  }
  assert.deepEqual(adjTransitions, [
    'slot:0',
    'into:folder-1',
    'slot:1',
    'into:folder-2',
    'slot:2',
    'slot:3',
  ])
})
