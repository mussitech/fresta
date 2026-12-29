import type { TabState } from './types.ts'

/** Tabs as they stand on the strip: all those of an agent together, where its first one is. */
export function groupTabs(tabs: readonly TabState[]): [TabState, ...TabState[]][] {
  const groups = new Map<string | number, [TabState, ...TabState[]]>()
  for (const tab of tabs) {
    const key = tab.agentId ?? tab.id
    const group = groups.get(key)
    if (group) group.push(tab)
    else groups.set(key, [tab])
  }
  return [...groups.values()]
}
