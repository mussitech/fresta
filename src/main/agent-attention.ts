import type { AgentAttentionMode } from '../shared/settings.ts'

export interface AttentionPrompt {
  /** Stable rising-edge deduplication key for this waiting prompt. */
  readonly key: string
  readonly agentName: string
  readonly body: string
  readonly windowId: number
  readonly tabId: number | null
  /** Optional extra action run after focusing (e.g. opening the agent panel for tabless prompts). */
  readonly onFocusExtra?: () => void
}

export interface AttentionSettings {
  readonly mode: AgentAttentionMode
  readonly sound: boolean
}

export interface AttentionNotification {
  readonly title: string
  readonly body: string
  readonly silent: boolean
  readonly onClick: () => void
}

export interface AttentionDeps {
  readonly hiddenOrQuiet: () => boolean
  readonly getSettings: () => AttentionSettings
  /** True when the target Fresta window is focused in the OS. */
  readonly isWindowFocused: (windowId: number) => boolean
  /** True when the target window is focused and actively showing `tabId` (not Settings or another tab). */
  readonly isTargetFocused: (windowId: number, tabId: number | null) => boolean
  /** Brings Fresta and `windowId` forward and selects `tabId` (clearing blocking overlays/settings). */
  readonly focusTarget: (windowId: number, tabId: number | null) => void
  readonly dockBounce: () => void
  readonly flashFrame: (windowId: number) => void
  readonly showNotification: (notification: AttentionNotification) => void
  readonly playChime: (windowId: number) => void
  readonly formatTitle?: (agentName: string) => string
}

export type AttentionOutcome = 'suppressed' | 'duplicate' | 'quiet' | 'notified' | 'focused'

interface TrackedPrompt {
  readonly windowId: number
  readonly tabId: number | null
}

/**
 * Pure, Electron-free rising-edge attention dispatcher for waiting AI agents.
 * Coordinates OS notifications, dock bounce, taskbar flash, soft in-app chime, and optional
 * bring-to-front focus across `ask_human`, `Permissions`, and `LoginDesk` agent prompts while
 * guaranteeing zero side effects under `--hidden` or `--quiet`.
 */
export class AgentAttention {
  readonly #deps: AttentionDeps
  readonly #active = new Map<string, TrackedPrompt>()

  constructor(deps: AttentionDeps) {
    this.#deps = deps
  }

  get activeSize(): number {
    return this.#active.size
  }

  has(key: string): boolean {
    return this.#active.has(key)
  }

  /**
   * Fires attention cues on the rising edge of `prompt.key`. Repeated calls for an already-active
   * key are no-ops until cleared via `clear`, `clearForTab`, `clearForWindow`, or `reconcile`.
   */
  notify(prompt: AttentionPrompt): AttentionOutcome {
    if (this.#deps.hiddenOrQuiet()) return 'suppressed'
    if (this.#active.has(prompt.key)) return 'duplicate'

    // Record before firing side effects so re-entrant publish/focus loops never double-fire.
    this.#active.set(prompt.key, { windowId: prompt.windowId, tabId: prompt.tabId })

    const settings = this.#deps.getSettings()
    if (settings.mode === 'quiet') return 'quiet'

    const windowFocused = this.#deps.isWindowFocused(prompt.windowId)
    const targetFocused = windowFocused && this.#deps.isTargetFocused(prompt.windowId, prompt.tabId)

    const focusAndExtra = (): void => {
      if (this.#deps.hiddenOrQuiet()) return
      this.#deps.focusTarget(prompt.windowId, prompt.tabId)
      prompt.onFocusExtra?.()
    }

    if (!windowFocused) {
      this.#deps.dockBounce()
      this.#deps.flashFrame(prompt.windowId)
      const title = this.#deps.formatTitle?.(prompt.agentName) ?? `${prompt.agentName} needs you`
      this.#deps.showNotification({
        title,
        body: prompt.body,
        silent: !settings.sound,
        onClick: focusAndExtra,
      })
    } else if (settings.sound) {
      this.#deps.playChime(prompt.windowId)
    }

    if (settings.mode === 'focus') {
      if (!targetFocused) {
        focusAndExtra()
      }
      return 'focused'
    }

    return 'notified'
  }

  clear(key: string): boolean {
    return this.#active.delete(key)
  }

  clearForTab(tabId: number): void {
    for (const [key, tracked] of [...this.#active]) {
      if (tracked.tabId === tabId) this.#active.delete(key)
    }
  }

  clearForWindow(windowId: number): void {
    for (const [key, tracked] of [...this.#active]) {
      if (tracked.windowId === windowId) this.#active.delete(key)
    }
  }

  /** Drops any tracked key absent from `liveKeys` so future prompts can notify cleanly. */
  reconcile(liveKeys: ReadonlySet<string>): void {
    for (const key of [...this.#active.keys()]) {
      if (!liveKeys.has(key)) this.#active.delete(key)
    }
  }

  clearAll(): void {
    this.#active.clear()
  }
}
