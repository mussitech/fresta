import type { BrowserWindow, Session, WebContents } from 'electron'
import type { TabsState, TabState } from '../../shared/types.ts'
import type { TabAccount } from '../profile-context.ts'
import type { WindowProfileLike } from '../window-manager.ts'

export interface AdBlockAllowlistLike<Sess = Session> {
  has(session: Sess, host: string): boolean
}

export interface TabPageLike<Sess = unknown> {
  readonly session: Sess
  isDestroyed(): boolean
}

/** Per-window tab container surface required by `ProfileTabHost`. */
export interface WindowTabsLike<Page extends TabPageLike = WebContents, Win = BrowserWindow> {
  readonly state: TabsState
  readonly privateAdBlock: AdBlockAllowlistLike<Page['session']>
  ownerOf(id: number): string | undefined
  ownedBy(agentId: string): number[]
  contentsOf(id: number): Page | undefined
  stateOf(id: number): TabState | undefined
  accountOf(id: number): TabAccount | undefined
  /** The agent's tab that opened this one as a pop-up. */
  openerOf?(id: number): number | undefined
  windowOf(id: number): Win | undefined
  isPrivate(id: number): boolean
  isOnScreen(id: number): boolean
  isLastSeen(id: number): boolean
  isAdBlockAllowlisted(host: string): boolean
  openFor(agentId: string, account?: TabAccount): Promise<number>
  close(id: number): void
  release(id: number): void
  blockAgentCertificate(tabId: number, url: string): boolean
}

/** Managed window entry backed by a `WindowTabsLike` instance. */
export interface TabHostedWindow<
  Profile extends WindowProfileLike = WindowProfileLike,
  Page extends TabPageLike = WebContents,
  Win = BrowserWindow,
> {
  readonly id: number
  readonly profile: Profile
  readonly tabs: WindowTabsLike<Page, Win>
  isDestroyed(): boolean
  isClosing?(): boolean
}

/** Read-only `WindowManager` subset used by `ProfileTabHost` for dynamic routing. */
export interface TabWindowRegistry<W> {
  focusedOrLast(profileId?: string): W | null
  windowsForProfile(profileId: string): readonly W[]
  byPageId(pageId: number): W | null
}

/**
 * Dynamic, profile-scoped tab host consumed by `ToolRunner` and `AgentPage`.
 * Every tab lookup resolves the current owning window through `WindowManager` so closing one
 * window or transferring a tab between windows never leaves a stale window reference.
 */
export interface TabHost<Page = WebContents, Win = BrowserWindow> {
  allTabs(): TabState[]
  ownerOf(id: number): string | undefined
  ownedBy(agentId: string): number[]
  isOwnedBy(id: number, agentId: string): boolean
  contentsOf(id: number): Page | undefined
  stateOf(id: number): TabState | undefined
  urlOf(id: number): string | undefined
  titleOf(id: number): string | undefined
  accountOf(id: number): TabAccount | undefined
  openerOf?(id: number): number | undefined
  windowOf(id: number): Win | undefined
  isPrivate(id: number): boolean
  isOnScreen(id: number): boolean
  isBehind(id: number): boolean
  isLastSeen(id: number): boolean
  isAdBlockHostAllowed(id: number, host: string): boolean
  openFor(agentId: string, account?: TabAccount): Promise<number>
  close(id: number): void
  release(id: number): void
  blockAgentCertificate(tabId: number, url: string): boolean
}

/**
 * Multi-window `TabHost` adapter scoped strictly to a single `profileId`.
 * Opens new agent tabs in `focusedOrLast(profileId)` (materializing a fresh window when zero live
 * windows exist) and routes every `tabId` operation dynamically via `byPageId(tabId)`.
 */
export class ProfileTabHost<
  Profile extends WindowProfileLike = WindowProfileLike,
  Page extends TabPageLike = WebContents,
  Win = BrowserWindow,
  W extends TabHostedWindow<Profile, Page, Win> = TabHostedWindow<Profile, Page, Win>,
> implements TabHost<Page, Win> {
  readonly #profileId: string
  readonly #windows: TabWindowRegistry<W>
  readonly #openWindow: () => W | null

  constructor(profileId: string, windows: TabWindowRegistry<W>, openWindow: () => W | null) {
    this.#profileId = profileId
    this.#windows = windows
    this.#openWindow = openWindow
  }

  allTabs(): TabState[] {
    const tabs: TabState[] = []
    for (const win of this.#windows.windowsForProfile(this.#profileId)) {
      if (win.isDestroyed() || win.isClosing?.() === true) continue
      tabs.push(...win.tabs.state.tabs)
    }
    return tabs
  }

  ownerOf(id: number): string | undefined {
    return this.#ownerOf(id)?.tabs.ownerOf(id)
  }

  ownedBy(agentId: string): number[] {
    const ids: number[] = []
    for (const win of this.#windows.windowsForProfile(this.#profileId)) {
      if (win.isDestroyed() || win.isClosing?.() === true) continue
      for (const id of win.tabs.ownedBy(agentId)) ids.push(id)
    }
    return ids
  }

  isOwnedBy(id: number, agentId: string): boolean {
    return this.ownerOf(id) === agentId
  }

  contentsOf(id: number): Page | undefined {
    return this.#ownerOf(id)?.tabs.contentsOf(id)
  }

  stateOf(id: number): TabState | undefined {
    return this.#ownerOf(id)?.tabs.stateOf(id)
  }

  urlOf(id: number): string | undefined {
    return this.stateOf(id)?.url
  }

  titleOf(id: number): string | undefined {
    return this.stateOf(id)?.title
  }

  accountOf(id: number): TabAccount | undefined {
    return this.#ownerOf(id)?.tabs.accountOf(id)
  }

  openerOf(id: number): number | undefined {
    return this.#ownerOf(id)?.tabs.openerOf?.(id)
  }

  windowOf(id: number): Win | undefined {
    return this.#ownerOf(id)?.tabs.windowOf(id)
  }

  isPrivate(id: number): boolean {
    return this.#ownerOf(id)?.tabs.isPrivate(id) ?? false
  }

  isOnScreen(id: number): boolean {
    return this.#ownerOf(id)?.tabs.isOnScreen(id) ?? false
  }

  isBehind(id: number): boolean {
    const owner = this.#ownerOf(id)
    if (!owner) return false
    return owner.tabs.contentsOf(id) !== undefined && !owner.tabs.isOnScreen(id)
  }

  isLastSeen(id: number): boolean {
    return this.#ownerOf(id)?.tabs.isLastSeen(id) ?? false
  }

  isAdBlockHostAllowed(id: number, host: string): boolean {
    const owner = this.#ownerOf(id)
    if (!owner) return false
    if (owner.tabs.isPrivate(id)) {
      const current = owner.tabs.contentsOf(id)
      return (
        current !== undefined &&
        !current.isDestroyed() &&
        owner.tabs.privateAdBlock.has(current.session, host)
      )
    }
    return owner.tabs.isAdBlockAllowlisted(host)
  }

  async openFor(agentId: string, account?: TabAccount): Promise<number> {
    const target = this.#windows.focusedOrLast(this.#profileId) ?? this.#openWindow()
    if (
      !target ||
      target.isDestroyed() ||
      target.isClosing?.() === true ||
      target.profile.id !== this.#profileId
    ) {
      throw new Error('Could not open a browser window for this profile.')
    }
    return target.tabs.openFor(agentId, account)
  }

  close(id: number): void {
    this.#ownerOf(id)?.tabs.close(id)
  }

  release(id: number): void {
    this.#ownerOf(id)?.tabs.release(id)
  }

  blockAgentCertificate(tabId: number, url: string): boolean {
    return this.#ownerOf(tabId)?.tabs.blockAgentCertificate(tabId, url) ?? false
  }

  #ownerOf(id: number): W | null {
    const owner = this.#windows.byPageId(id)
    if (
      !owner ||
      owner.isDestroyed() ||
      owner.isClosing?.() === true ||
      owner.profile.id !== this.#profileId
    ) {
      return null
    }
    return owner
  }
}
