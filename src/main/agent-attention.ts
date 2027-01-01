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

export interface FocusTargetOptions {
  /** True when triggered automatically by `'focus'` mode; false on explicit user click. */
  readonly automatic: boolean
}

export interface AttentionDeps {
  readonly hiddenOrQuiet: () => boolean
  readonly getSettings: () => AttentionSettings
  /** True when the target Fresta window is focused in the OS. */
  readonly isWindowFocused: (windowId: number) => boolean
  /** True when the target window is focused and actively showing `tabId` (not Settings or another tab). */
  readonly isTargetFocused: (windowId: number, tabId: number | null) => boolean
  /**
   * Brings Fresta and `windowId` forward and selects `tabId` (clearing blocking overlays/settings).
   * Returning `false` signals that automatic focusing was deferred (e.g. active Settings login draft).
   */
  readonly focusTarget: (
    windowId: number,
    tabId: number | null,
    options: FocusTargetOptions,
  ) => boolean
  readonly dockBounce: () => void
  readonly flashFrame: (windowId: number) => void
  /** Shows an OS notification and optionally returns a disposer that closes it when resolved/stale. */
  readonly showNotification: (notification: AttentionNotification) => (() => void) | undefined
  readonly playChime: (windowId: number) => void
  readonly formatTitle?: (agentName: string) => string
}

export type AttentionOutcome = 'suppressed' | 'duplicate' | 'quiet' | 'notified' | 'focused'

interface TrackedPrompt {
  windowId: number
  tabId: number | null
  onFocusExtra: (() => void) | undefined
  disposeNotification: (() => void) | undefined
}

export interface WaitingAgentLike {
  readonly id: string
  readonly title: string
  readonly connected: boolean
  readonly needs: string | null
  readonly needId: number
  readonly needTabId: number | null
}

export interface WaitingLoginPromptLike {
  readonly id: number
  readonly agentId: string
  readonly agentName: string
  readonly body: string
  readonly tabId: number | null
  readonly windowId: number | null
}

export interface WaitingPermissionEntryLike {
  readonly id: number
  readonly pageId: number
  readonly body: string
}

export interface WaitingWindowLike {
  readonly id: number
  readonly profileId: string
  isDestroyed(): boolean
  isClosing(): boolean
  hasTab(tabId: number): boolean
  ownedTabIds(agentId: string): readonly number[]
  ownerOfTab(tabId: number): string | undefined
}

export interface ResolvedWaitingAgentTarget<W extends WaitingWindowLike> {
  readonly kind: 'ask' | 'login' | 'perm'
  readonly key: string
  readonly agentId: string
  readonly agentName: string
  readonly body: string
  readonly window: W
  readonly tabId: number | null
  /** The tab the request came from; null when `tabId` is only a guess at where to go. */
  readonly askedTabId: number | null
  readonly openPanel: boolean
}

export interface ResolveWaitingAgentsInput<W extends WaitingWindowLike> {
  readonly profileId: string
  readonly agents: readonly WaitingAgentLike[]
  readonly loginPrompts: readonly WaitingLoginPromptLike[]
  readonly permissionEntries: readonly WaitingPermissionEntryLike[]
  readonly windows: readonly W[]
  readonly byPageId: (pageId: number) => W | null
  readonly fallbackWindow: () => W | null
  readonly preferredAgentId?: string
}

/**
 * Single source of truth for resolving waiting agent prompts across `ask_human`, `LoginDesk`, and
 * site `Permissions` to their live target window/tab. Shared by automatic alerts (`syncAttention`)
 * and toolbar pill routing (`focus-waiting-agent`) so both always agree.
 */
export function collectWaitingAgentTargets<W extends WaitingWindowLike>(
  input: ResolveWaitingAgentsInput<W>,
): ResolvedWaitingAgentTarget<W>[] {
  const {
    profileId,
    agents,
    loginPrompts,
    permissionEntries,
    windows,
    byPageId,
    fallbackWindow,
    preferredAgentId,
  } = input
  const isLive = (win: W | null): win is W =>
    win !== null && win.profileId === profileId && !win.isDestroyed() && !win.isClosing()

  const resolveAgentTab = (
    agentId: string,
    preferredTabId: number | null,
  ): { window: W; tabId: number | null } | null => {
    if (preferredTabId !== null) {
      const owner = byPageId(preferredTabId)
      if (isLive(owner)) return { window: owner, tabId: preferredTabId }
    }
    for (const win of windows) {
      if (!isLive(win)) continue
      const fallbackTab = win.ownedTabIds(agentId).at(-1)
      if (fallbackTab !== undefined) return { window: win, tabId: fallbackTab }
    }
    const fallback = fallbackWindow()
    return isLive(fallback) ? { window: fallback, tabId: null } : null
  }

  const agentById = new Map<string, WaitingAgentLike>()
  for (const agent of agents) agentById.set(agent.id, agent)

  const results: ResolvedWaitingAgentTarget<W>[] = []

  // 1. ask_human waiting prompts (connected agents only)
  for (const agent of agents) {
    if (!agent.connected || agent.needs === null || agent.needId === 0) continue
    if (preferredAgentId !== undefined && agent.id !== preferredAgentId) continue
    const target = resolveAgentTab(agent.id, agent.needTabId)
    if (!target) continue
    results.push({
      kind: 'ask',
      key: `ask:${profileId}:${agent.id}:${agent.needId}`,
      agentId: agent.id,
      agentName: agent.title,
      body: agent.needs,
      window: target.window,
      tabId: target.tabId,
      askedTabId: target.tabId === agent.needTabId ? agent.needTabId : null,
      openPanel: target.tabId === null,
    })
  }

  // 2. LoginDesk agent prompts (sign-in, account creation/change, add account, file upload; connected agents only)
  for (const entry of loginPrompts) {
    if (preferredAgentId !== undefined && entry.agentId !== preferredAgentId) continue
    if (!agentById.get(entry.agentId)?.connected) continue
    const explicitWin =
      entry.windowId !== null
        ? (windows.find((win) => win.id === entry.windowId && isLive(win)) ?? null)
        : null
    const resolved = resolveAgentTab(entry.agentId, entry.tabId)
    const fallback = fallbackWindow()
    const win = explicitWin ?? resolved?.window ?? (isLive(fallback) ? fallback : null)
    if (!win) continue
    const tabId =
      entry.tabId !== null && win.hasTab(entry.tabId)
        ? entry.tabId
        : resolved?.window.id === win.id
          ? resolved.tabId
          : null
    results.push({
      kind: 'login',
      key: `login:${profileId}:${entry.id}`,
      agentId: entry.agentId,
      agentName: entry.agentName,
      body: entry.body,
      window: win,
      tabId,
      askedTabId: tabId === entry.tabId ? entry.tabId : null,
      openPanel: false,
    })
  }

  // 3. Permissions prompts on agent-owned tabs (strictly gated on agent.connected === true)
  for (const entry of permissionEntries) {
    const owner = byPageId(entry.pageId)
    if (!isLive(owner)) continue
    const ownerAgentId = owner.ownerOfTab(entry.pageId)
    if (ownerAgentId === undefined) continue
    if (preferredAgentId !== undefined && ownerAgentId !== preferredAgentId) continue
    const agent = agentById.get(ownerAgentId)
    if (!agent || !agent.connected) continue
    results.push({
      kind: 'perm',
      key: `perm:${profileId}:${entry.id}`,
      agentId: agent.id,
      agentName: agent.title,
      body: entry.body,
      window: owner,
      tabId: entry.pageId,
      askedTabId: entry.pageId,
      openPanel: false,
    })
  }

  return results
}

/**
 * The request of each waiting agent, in the order of the targets: the one its card says, and the
 * one that `focus-waiting-agent` goes to.
 */
export function requestsOf<W extends WaitingWindowLike>(
  targets: readonly ResolvedWaitingAgentTarget<W>[],
): ReadonlyMap<string, ResolvedWaitingAgentTarget<W>> {
  const requests = new Map<string, ResolvedWaitingAgentTarget<W>>()
  for (const target of targets) {
    if (!requests.has(target.agentId)) requests.set(target.agentId, target)
  }
  return requests
}

/**
 * The first request after the one of the agent shown last, round the list, that is not already in
 * front of the person; nothing when all of them are.
 */
export function nextRequest<T extends { readonly agentId: string }>(
  requests: readonly T[],
  lastShown: string | null,
  isInFront: (request: T) => boolean,
): T | undefined {
  const after = requests.findIndex(({ agentId }) => agentId === lastShown) + 1
  return [...requests.slice(after), ...requests.slice(0, after)].find(
    (request) => !isInFront(request),
  )
}

/**
 * The sign-in or permission question that each agent's card says: the one that
 * `focus-waiting-agent` goes to, as both read the same targets in the same order.
 */
export function firstQuestions<W extends WaitingWindowLike>(
  targets: readonly ResolvedWaitingAgentTarget<W>[],
): ReadonlyMap<string, string> {
  const questions = new Map<string, string>()
  for (const { kind, agentId, body } of targets) {
    if (kind !== 'ask' && !questions.has(agentId)) questions.set(agentId, body)
  }
  return questions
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
   * key update its live routing target (e.g. after a secondary window closes or a tab transfers)
   * without re-firing alerts until cleared via `clear`, `clearForTab`, `clearForWindow`, or
   * `reconcile`.
   */
  notify(prompt: AttentionPrompt): AttentionOutcome {
    if (this.#deps.hiddenOrQuiet()) return 'suppressed'
    const existing = this.#active.get(prompt.key)
    if (existing) {
      existing.windowId = prompt.windowId
      existing.tabId = prompt.tabId
      existing.onFocusExtra = prompt.onFocusExtra
      return 'duplicate'
    }

    // Record before firing side effects so re-entrant publish/focus loops never double-fire.
    const tracked: TrackedPrompt = {
      windowId: prompt.windowId,
      tabId: prompt.tabId,
      onFocusExtra: prompt.onFocusExtra,
      disposeNotification: undefined,
    }
    this.#active.set(prompt.key, tracked)

    const settings = this.#deps.getSettings()
    if (settings.mode === 'quiet') return 'quiet'

    const windowFocused = this.#deps.isWindowFocused(prompt.windowId)
    const targetFocused = windowFocused && this.#deps.isTargetFocused(prompt.windowId, prompt.tabId)

    const focusOnClick = (): void => {
      if (this.#deps.hiddenOrQuiet()) return
      const current = this.#active.get(prompt.key)
      if (!current) return
      if (this.#deps.focusTarget(current.windowId, current.tabId, { automatic: false })) {
        current.onFocusExtra?.()
      }
    }

    if (!windowFocused) {
      this.#deps.dockBounce()
      this.#deps.flashFrame(prompt.windowId)
      const title = this.#deps.formatTitle?.(prompt.agentName) ?? `${prompt.agentName} needs you`
      const dispose = this.#deps.showNotification({
        title,
        body: prompt.body,
        silent: !settings.sound,
        onClick: focusOnClick,
      })
      if (dispose) {
        if (this.#active.get(prompt.key) === tracked) {
          tracked.disposeNotification = dispose
        } else {
          dispose()
        }
      }
    } else if (settings.sound) {
      this.#deps.playChime(prompt.windowId)
    }

    if (settings.mode === 'focus') {
      if (!targetFocused) {
        if (!this.#deps.focusTarget(tracked.windowId, tracked.tabId, { automatic: true })) {
          return 'notified'
        }
        tracked.onFocusExtra?.()
      }
      return 'focused'
    }

    return 'notified'
  }

  clear(key: string): boolean {
    return this.#remove(key)
  }

  clearForTab(tabId: number): void {
    for (const [key, tracked] of [...this.#active]) {
      if (tracked.tabId === tabId) this.#remove(key)
    }
  }

  clearForWindow(windowId: number): void {
    for (const [key, tracked] of [...this.#active]) {
      if (tracked.windowId === windowId) this.#remove(key)
    }
  }

  /** Drops any tracked key absent from `liveKeys` and closes stale OS notifications. */
  reconcile(liveKeys: ReadonlySet<string>): void {
    for (const key of [...this.#active.keys()]) {
      if (!liveKeys.has(key)) this.#remove(key)
    }
  }

  clearAll(): void {
    for (const key of [...this.#active.keys()]) {
      this.#remove(key)
    }
  }

  #remove(key: string): boolean {
    const tracked = this.#active.get(key)
    if (!tracked) return false
    this.#active.delete(key)
    const dispose = tracked.disposeNotification
    tracked.disposeNotification = undefined
    dispose?.()
    return true
  }
}
