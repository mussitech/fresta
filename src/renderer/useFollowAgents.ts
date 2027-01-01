import { useEffect, useRef } from 'react'
import type { BrowserState } from '../shared/types.ts'

const isTyping = (): boolean =>
  document.activeElement instanceof HTMLInputElement && document.activeElement.value !== ''

/**
 * Shows the tab an agent just opened, at full size, when that interrupts nothing: the person is on
 * an empty new tab, or is already watching that agent. Each tab comes forward by itself only once.
 */
export function useFollowAgents(state: BrowserState): void {
  const known = useRef(new Set<number>())
  useEffect(() => {
    const active = state.tabs.find((tab) => tab.id === state.activeId)
    const isEmpty = active?.agentId === null && active.url === ''
    // An empty tab that is still loading takes no tab yet: none counts as seen until it has loaded.
    if (!active || (isEmpty && active.loading)) return
    const opened = state.tabs.filter(
      (tab) => tab.agentId !== null && tab.url !== '' && !known.current.has(tab.id),
    )
    for (const tab of opened) known.current.add(tab.id)
    if (state.settingsTab?.active || isTyping()) return
    const next = opened.find((tab) =>
      active.agentId === null ? isEmpty && !active.isPrivate : tab.agentId === active.agentId,
    )
    if (next) void window.browser.run({ type: 'select-tab', id: next.id })
  }, [state])
}
