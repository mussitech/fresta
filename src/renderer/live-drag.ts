/** Horizontal static baseline geometry for one item in a reorderable strip. */
export interface HorizontalDragBox<Id extends string | number> {
  id: Id
  left: number
  right: number
  width: number
  center: number
  /** Whether a dragged item may drop inside this box (e.g. a bookmark folder pill). */
  acceptsDropInto?: boolean
}

/** Static baseline snapshot captured once when a horizontal drag crosses the start threshold. */
export interface HorizontalDragSnapshot<Id extends string | number> {
  items: readonly HorizontalDragBox<Id>[]
  fromIndex: number
  draggedId: Id
  gap: number
  stride: number
  zoneMinLeft: number
  zoneMaxRight: number
}

/** Live visual state for one pointer frame during a horizontal drag. */
export interface HorizontalDragFrame<Id extends string | number> {
  draggedId: Id
  fromIndex: number
  toIndex: number
  /** Clamped horizontal translation (px) applied to the dragged item. */
  dx: number
  /** Non-zero horizontal translation (px) applied to each displaced neighbor. */
  neighborOffsets: ReadonlyMap<Id, number>
  /** Target container ID currently active for drop-into, or null while reordering. */
  dropIntoId: Id | null
}

/** Reorder command derived from a live drag frame when dropping outside drop-into mode. */
export interface HorizontalDropCommand<Id extends string | number> {
  targetId: Id
  position: 'before' | 'after'
}

export interface HorizontalDragOptions<Id extends string | number> {
  /** Whether the dragged item is allowed to drop inside items with `acceptsDropInto`. */
  canDropInto?: boolean
  /** Outer edge ratio on each side of a drop-into target reserved for reordering. */
  dropIntoEdgeRatio?: number
  /** Extra inner margin kept while already hovering the same drop-into target to prevent edge flicker. */
  dropIntoHysteresisRatio?: number
  /** Snapshot-space horizontal probe used for drop-into hit-testing; defaults to dragged center. */
  dropIntoProbeX?: number
  /** Previously active drop-into target ID from the last frame, used for hysteresis. */
  previousDropIntoId?: Id | null
}

/** Middle 50% of a folder pill accepts drop-into (25% edge on each side). */
export const DEFAULT_DROP_INTO_EDGE_RATIO = 0.25
/** Small cushion applied while already inside drop-into mode to prevent boundary jitter. */
export const DEFAULT_DROP_INTO_HYSTERESIS_RATIO = 0.08
/** Distance (px) outside the tab strip rect before a dragged tab tears off into a floating ghost. */
export const TEAR_OFF_Y = 36
/** Distance (px) outside the tab strip rect within which a torn-off tab re-docks into horizontal reorder. */
export const REDOCK_Y = 24

/**
 * Pure tear-off / re-dock hysteresis test for a tab drag gesture:
 * - Detaches when pointer travels more than `TEAR_OFF_Y` (36px) vertically outside `[stripTop, stripBottom]`
 *   (or past the horizontal window edge when `horizontal` bounds are provided for side-by-side docking).
 * - Stays detached until the pointer returns within `REDOCK_Y` (24px) of the strip so edges never flicker.
 */
export function shouldTearOffTab(
  clientY: number,
  stripTop: number,
  stripBottom: number,
  currentlyTornOff: boolean,
  horizontal?: { readonly clientX: number; readonly viewportWidth: number },
): boolean {
  if (!Number.isFinite(clientY) || !Number.isFinite(stripTop) || !Number.isFinite(stripBottom)) {
    return currentlyTornOff
  }
  const top = Math.min(stripTop, stripBottom)
  const bottom = Math.max(stripTop, stripBottom)
  const outsideY = clientY < top ? top - clientY : clientY > bottom ? clientY - bottom : 0
  let outsideX = 0
  if (
    horizontal !== undefined &&
    Number.isFinite(horizontal.clientX) &&
    Number.isFinite(horizontal.viewportWidth) &&
    horizontal.viewportWidth > 0
  ) {
    outsideX =
      horizontal.clientX < 0
        ? -horizontal.clientX
        : horizontal.clientX > horizontal.viewportWidth
          ? horizontal.clientX - horizontal.viewportWidth
          : 0
  }
  const outside = Math.max(outsideY, outsideX)
  return currentlyTornOff ? outside > REDOCK_Y : outside > TEAR_OFF_Y
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min
  if (value > max) return max
  return value
}

function measureHorizontalGap<Id extends string | number>(
  items: readonly HorizontalDragBox<Id>[],
  fallbackGap: number,
): number {
  if (items.length < 2) return fallbackGap
  let total = 0
  let count = 0
  for (let i = 1; i < items.length; i++) {
    const prev = items[i - 1]
    const curr = items[i]
    if (!prev || !curr) continue
    total += Math.max(0, curr.left - prev.right)
    count += 1
  }
  return count > 0 ? total / count : fallbackGap
}

/** Captures an ordered, immutable baseline snapshot of a single reorderable horizontal zone. */
export function createHorizontalDragSnapshot<Id extends string | number>(
  rawBoxes: readonly {
    id: Id
    left: number
    right: number
    width: number
    acceptsDropInto?: boolean
  }[],
  draggedId: Id,
  fallbackGap: number,
): HorizontalDragSnapshot<Id> | null {
  const items: HorizontalDragBox<Id>[] = rawBoxes
    .map((box) => ({
      id: box.id,
      left: box.left,
      right: box.right,
      width: box.width,
      center: box.left + box.width / 2,
      ...(box.acceptsDropInto ? { acceptsDropInto: true } : {}),
    }))
    .sort((a, b) => a.left - b.left)

  const fromIndex = items.findIndex((item) => item.id === draggedId)
  if (fromIndex === -1) return null
  const dragged = items[fromIndex]
  const first = items[0]
  const last = items.at(-1)
  if (!dragged || !first || !last) return null

  const gap = measureHorizontalGap(items, fallbackGap)
  return {
    items,
    fromIndex,
    draggedId,
    gap,
    stride: dragged.width + gap,
    zoneMinLeft: first.left,
    zoneMaxRight: last.right,
  }
}

/**
 * Resting left edge of the dragged item in snapshot coordinates when placed at `index`.
 * Handles both uniform-width strips and variable-width pills (e.g. pinned+audio tabs, bookmarks).
 */
export function slotLeftOf<Id extends string | number>(
  snapshot: HorizontalDragSnapshot<Id>,
  index: number,
): number {
  const dragged = snapshot.items[snapshot.fromIndex]
  const target = snapshot.items[index]
  if (!dragged || !target) return 0
  if (index < snapshot.fromIndex) return target.left
  if (index > snapshot.fromIndex) return target.right - dragged.width
  return dragged.left
}

function dropIntoIdOf<Id extends string | number>(
  snapshot: HorizontalDragSnapshot<Id>,
  probeX: number,
  edgeRatio: number,
  hysteresisRatio: number,
  previousDropIntoId: Id | null,
): Id | null {
  for (let i = 0; i < snapshot.items.length; i++) {
    const box = snapshot.items[i]
    if (!box || i === snapshot.fromIndex || !box.acceptsDropInto) continue
    const effectiveRatio =
      previousDropIntoId === box.id ? Math.max(0, edgeRatio - hysteresisRatio) : edgeRatio
    const edge = box.width * effectiveRatio
    if (probeX >= box.left + edge && probeX <= box.right - edge) {
      return box.id
    }
  }
  return null
}

/**
 * Computes inclusive `[minToIndex, maxToIndex]` bounds across every drop-into container so
 * reordering never jumps across a folder before `probeX` crosses its drop-into zone, and never
 * flip-flops inside inter-item gaps or between adjacent folders.
 */
function folderReorderBounds<Id extends string | number>(
  snapshot: HorizontalDragSnapshot<Id>,
  probeX: number,
  edgeRatio: number,
  hysteresisRatio: number,
  previousDropIntoId: Id | null,
): { minToIndex: number; maxToIndex: number } {
  let minToIndex = 0
  let maxToIndex = snapshot.items.length - 1
  for (let i = 0; i < snapshot.items.length; i++) {
    const box = snapshot.items[i]
    if (!box || i === snapshot.fromIndex || !box.acceptsDropInto) continue
    const effectiveRatio =
      previousDropIntoId === box.id ? Math.max(0, edgeRatio - hysteresisRatio) : edgeRatio
    const edge = box.width * effectiveRatio
    if (i > snapshot.fromIndex) {
      if (probeX < box.left + edge) {
        maxToIndex = Math.min(maxToIndex, i - 1)
      } else if (probeX > box.right - edge) {
        minToIndex = Math.max(minToIndex, i)
      }
    } else if (probeX > box.right - edge) {
      minToIndex = Math.max(minToIndex, i + 1)
    } else if (probeX < box.left + edge) {
      maxToIndex = Math.min(maxToIndex, i)
    }
  }
  return { minToIndex, maxToIndex }
}

/** Computes clamped dragged `dx`, target slot `toIndex`, drop-into state, and neighbor `translateX` shifts. */
export function computeHorizontalDragFrame<Id extends string | number>(
  snapshot: HorizontalDragSnapshot<Id>,
  rawDx: number,
  options: HorizontalDragOptions<Id> = {},
): HorizontalDragFrame<Id> {
  const dragged = snapshot.items[snapshot.fromIndex]
  if (!dragged) {
    return {
      draggedId: snapshot.draggedId,
      fromIndex: snapshot.fromIndex,
      toIndex: snapshot.fromIndex,
      dx: 0,
      neighborOffsets: new Map(),
      dropIntoId: null,
    }
  }

  const minDx = snapshot.zoneMinLeft - dragged.left
  const maxDx = snapshot.zoneMaxRight - dragged.right
  const dx = clamp(rawDx, minDx, maxDx)

  let minToIndex = 0
  let maxToIndex = snapshot.items.length - 1
  if (options.canDropInto) {
    const edgeRatio = options.dropIntoEdgeRatio ?? DEFAULT_DROP_INTO_EDGE_RATIO
    const hysteresisRatio = options.dropIntoHysteresisRatio ?? DEFAULT_DROP_INTO_HYSTERESIS_RATIO
    const probeX = options.dropIntoProbeX ?? dragged.center + rawDx
    const previousDropIntoId = options.previousDropIntoId ?? null
    const dropIntoId = dropIntoIdOf(
      snapshot,
      probeX,
      edgeRatio,
      hysteresisRatio,
      previousDropIntoId,
    )
    if (dropIntoId !== null) {
      return {
        draggedId: snapshot.draggedId,
        fromIndex: snapshot.fromIndex,
        toIndex: snapshot.fromIndex,
        dx,
        neighborOffsets: new Map(),
        dropIntoId,
      }
    }
    const bounds = folderReorderBounds(
      snapshot,
      probeX,
      edgeRatio,
      hysteresisRatio,
      previousDropIntoId,
    )
    minToIndex = bounds.minToIndex
    maxToIndex = bounds.maxToIndex
  }

  const draggedCenter = dragged.center + dx
  let toIndex = clamp(snapshot.fromIndex, minToIndex, maxToIndex)
  let bestDistance = Math.abs(draggedCenter - (slotLeftOf(snapshot, toIndex) + dragged.width / 2))
  for (let i = minToIndex; i <= maxToIndex; i++) {
    const slotCenter = slotLeftOf(snapshot, i) + dragged.width / 2
    const distance = Math.abs(draggedCenter - slotCenter)
    if (distance < bestDistance) {
      bestDistance = distance
      toIndex = i
    }
  }

  const neighborOffsets = new Map<Id, number>()
  if (toIndex > snapshot.fromIndex) {
    for (let i = snapshot.fromIndex + 1; i <= toIndex; i++) {
      const item = snapshot.items[i]
      if (item) neighborOffsets.set(item.id, -snapshot.stride)
    }
  } else if (toIndex < snapshot.fromIndex) {
    for (let i = toIndex; i < snapshot.fromIndex; i++) {
      const item = snapshot.items[i]
      if (item) neighborOffsets.set(item.id, snapshot.stride)
    }
  }

  return {
    draggedId: snapshot.draggedId,
    fromIndex: snapshot.fromIndex,
    toIndex,
    dx,
    neighborOffsets,
    dropIntoId: null,
  }
}

/** Converts a live drag frame's `(fromIndex, toIndex)` into a relative `{ targetId, position }` move command. */
export function dropCommandOf<Id extends string | number>(
  snapshot: HorizontalDragSnapshot<Id>,
  frame: Pick<HorizontalDragFrame<Id>, 'fromIndex' | 'toIndex' | 'dropIntoId'>,
): HorizontalDropCommand<Id> | null {
  if (frame.dropIntoId !== null || frame.toIndex === frame.fromIndex) return null
  const target = snapshot.items[frame.toIndex]
  if (!target) return null
  return {
    targetId: target.id,
    position: frame.toIndex < frame.fromIndex ? 'before' : 'after',
  }
}

/**
 * Exact resting offsets for the dragged item and displaced neighbors at `toIndex`.
 * Held briefly across the async IPC reorder round-trip so the DOM swap occurs with zero jump.
 */
export function settledOffsetsOf<Id extends string | number>(
  snapshot: HorizontalDragSnapshot<Id>,
  toIndex: number,
): ReadonlyMap<Id, number> {
  const offsets = new Map<Id, number>()
  const dragged = snapshot.items[snapshot.fromIndex]
  if (!dragged || toIndex === snapshot.fromIndex) return offsets

  offsets.set(snapshot.draggedId, slotLeftOf(snapshot, toIndex) - dragged.left)
  if (toIndex > snapshot.fromIndex) {
    for (let i = snapshot.fromIndex + 1; i <= toIndex; i++) {
      const item = snapshot.items[i]
      if (item) offsets.set(item.id, -snapshot.stride)
    }
  } else {
    for (let i = toIndex; i < snapshot.fromIndex; i++) {
      const item = snapshot.items[i]
      if (item) offsets.set(item.id, snapshot.stride)
    }
  }
  return offsets
}
