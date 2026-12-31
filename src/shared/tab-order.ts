export type TabZone = 'pinned' | 'agent' | 'normal'

export type DropPosition = 'before' | 'after'

export const isDropPosition = (value: unknown): value is DropPosition =>
  value === 'before' || value === 'after'

export interface TabOrderItem {
  id: number
  agentId: string | null
  pinned: boolean
}

/**
 * Visual zone of a tab on the strip:
 * 1. `pinned` — pinned human tabs at the start of the strip
 * 2. `agent` — agent-owned tabs, grouped by owner agent in first-seen order
 * 3. `normal` — unpinned human tabs
 *
 * Agent tabs can never be pinned; an agent owner always places the tab in the `agent` zone.
 */
export function tabZoneOf(tab: Pick<TabOrderItem, 'agentId' | 'pinned'>): TabZone {
  if (tab.agentId !== null) return 'agent'
  return tab.pinned ? 'pinned' : 'normal'
}

/** Whether two tabs belong to the same reorderable zone (pinned, normal, or same agent group). */
export function canReorderTogether(
  a: Pick<TabOrderItem, 'agentId' | 'pinned'>,
  b: Pick<TabOrderItem, 'agentId' | 'pinned'>,
): boolean {
  const zone = tabZoneOf(a)
  if (zone !== tabZoneOf(b)) return false
  return zone !== 'agent' || a.agentId === b.agentId
}

/**
 * Tabs as they stand on the strip: pinned tabs first, then agent groups in first-seen agent order,
 * then normal unpinned tabs.
 */
export function groupTabs<T extends TabOrderItem>(tabs: readonly T[]): [T, ...T[]][] {
  const pinned: [T][] = []
  const agentGroups = new Map<string, [T, ...T[]]>()
  const normal: [T][] = []
  for (const tab of tabs) {
    const zone = tabZoneOf(tab)
    if (zone === 'pinned') {
      pinned.push([tab])
    } else if (zone === 'agent' && tab.agentId !== null) {
      const group = agentGroups.get(tab.agentId)
      if (group) group.push(tab)
      else agentGroups.set(tab.agentId, [tab])
    } else {
      normal.push([tab])
    }
  }
  return [...pinned, ...agentGroups.values(), ...normal]
}

/** Flattened strip order enforcing the 3-zone invariant: pinned -> agent groups -> normal. */
export function sortTabsByZone<T extends TabOrderItem>(tabs: readonly T[]): T[] {
  return groupTabs(tabs).flat()
}

function canonicalIds(
  order: readonly number[],
  tabsById: ReadonlyMap<number, TabOrderItem>,
): number[] {
  const seen = new Set<number>()
  const items: TabOrderItem[] = []
  for (const id of order) {
    const item = tabsById.get(id)
    if (item && !seen.has(id)) {
      seen.add(id)
      items.push(item)
    }
  }
  return sortTabsByZone(items).map(({ id }) => id)
}

/**
 * Reorders `draggedId` before or after `targetId`, strictly within the same zone
 * (pinned among pinned, normal among normal, agent tabs within the same agent group).
 * Cross-zone or invalid moves leave the order unchanged.
 */
export function reorderTabIds(
  order: readonly number[],
  tabsById: ReadonlyMap<number, TabOrderItem>,
  draggedId: number,
  targetId: number,
  position: unknown,
): number[] {
  if (!isDropPosition(position)) return [...order]
  if (draggedId === targetId) return [...order]
  const dragged = tabsById.get(draggedId)
  const target = tabsById.get(targetId)
  if (!dragged || !target || !canReorderTogether(dragged, target)) return [...order]
  const canonical = canonicalIds(order, tabsById)
  if (!canonical.includes(draggedId) || !canonical.includes(targetId)) return [...order]
  const without = canonical.filter((id) => id !== draggedId)
  const targetIndex = without.indexOf(targetId)
  if (targetIndex === -1) return [...order]
  const insertAt = position === 'before' ? targetIndex : targetIndex + 1
  without.splice(insertAt, 0, draggedId)
  return without
}

/**
 * Computes the new tab ID order when toggling a human tab's pinned state:
 * - pinning moves it to the end of the pinned zone
 * - unpinning moves it to the start of the normal zone
 * Agent tabs cannot be pinned and leave the order unchanged.
 */
export function placePinnedTabIds(
  order: readonly number[],
  tabsById: ReadonlyMap<number, TabOrderItem>,
  id: number,
  pinned: boolean,
): number[] {
  const tab = tabsById.get(id)
  if (!tab || tab.agentId !== null || !order.includes(id)) return [...order]
  if (tab.pinned === pinned) return canonicalIds(order, tabsById)
  const others = canonicalIds(order, tabsById).filter((other) => other !== id)
  const pinnedIds: number[] = []
  const agentIds: number[] = []
  const normalIds: number[] = []
  for (const otherId of others) {
    const other = tabsById.get(otherId)
    if (!other) continue
    const zone = tabZoneOf(other)
    if (zone === 'pinned') pinnedIds.push(otherId)
    else if (zone === 'agent') agentIds.push(otherId)
    else normalIds.push(otherId)
  }
  if (pinned) return [...pinnedIds, id, ...agentIds, ...normalIds]
  return [...pinnedIds, ...agentIds, id, ...normalIds]
}

/**
 * Inserts `id` into `order` at `index` (or at the end of its zone when `index` is omitted),
 * clamping strictly to `id`'s visual zone (`pinned`, same-agent group / `agent`, or `normal`)
 * so cross-window drops never violate the 3-zone strip invariant.
 */
export function insertTabIdAt(
  order: readonly number[],
  tabsById: ReadonlyMap<number, TabOrderItem>,
  id: number,
  index?: number,
): number[] {
  const incoming = tabsById.get(id)
  if (!incoming) return canonicalIds(order, tabsById)
  const existing = canonicalIds(
    order.filter((other) => other !== id),
    tabsById,
  )
  const zone = tabZoneOf(incoming)
  let pinnedCount = 0
  let agentCount = 0
  let firstSameAgent = -1
  let lastSameAgent = -1
  for (let i = 0; i < existing.length; i++) {
    const otherId = existing[i]
    const other = otherId === undefined ? undefined : tabsById.get(otherId)
    if (!other) continue
    const otherZone = tabZoneOf(other)
    if (otherZone === 'pinned') {
      pinnedCount++
    } else if (otherZone === 'agent') {
      agentCount++
      if (zone === 'agent' && other.agentId === incoming.agentId) {
        if (firstSameAgent === -1) firstSameAgent = i
        lastSameAgent = i
      }
    }
  }
  let minIdx: number
  let maxIdx: number
  if (zone === 'pinned') {
    minIdx = 0
    maxIdx = pinnedCount
  } else if (zone === 'agent') {
    if (firstSameAgent !== -1) {
      minIdx = firstSameAgent
      maxIdx = lastSameAgent + 1
    } else {
      minIdx = pinnedCount
      maxIdx = pinnedCount + agentCount
    }
  } else {
    minIdx = pinnedCount + agentCount
    maxIdx = existing.length
  }
  const desired = index !== undefined && Number.isFinite(index) ? Math.trunc(index) : maxIdx
  let targetIdx = Math.min(maxIdx, Math.max(minIdx, desired))
  if (zone === 'agent' && firstSameAgent === -1 && targetIdx > minIdx && targetIdx < maxIdx) {
    const prevId = existing[targetIdx - 1]
    const prevAgent = prevId === undefined ? null : (tabsById.get(prevId)?.agentId ?? null)
    const nextId = existing[targetIdx]
    const nextAgent = nextId === undefined ? null : (tabsById.get(nextId)?.agentId ?? null)
    if (prevAgent !== null && prevAgent === nextAgent) {
      while (targetIdx < maxIdx) {
        const candidateId = existing[targetIdx]
        const candidateAgent =
          candidateId === undefined ? null : (tabsById.get(candidateId)?.agentId ?? null)
        if (candidateAgent !== prevAgent) break
        targetIdx++
      }
    }
  }
  const next = [...existing]
  next.splice(targetIdx, 0, id)
  return next
}
