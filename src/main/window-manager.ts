import type { BrowserWindow, WebContents } from 'electron'
import type { ProfileContext } from './profile-context.ts'
import type { WindowBounds } from './saved-tabs.ts'
import type { TransferredTab } from './tabs.ts'
import type { WindowController } from './window-controller.ts'

export interface WindowOpenOptions {
  readonly bounds?: WindowBounds
  readonly userInitiated?: boolean
  readonly background?: boolean
}

export type TabTransferDestination =
  | { readonly kind: 'new'; readonly bounds?: WindowBounds }
  | { readonly kind: 'window'; readonly windowId: number; readonly index?: number }

export interface TransferableTabLike {
  readonly id: number
  readonly sourceIndex?: number
  readonly wasActive?: boolean
}

export interface WindowProfileLike {
  readonly id: string
}

/** Structural contract for a managed browser window, allowing Electron-free unit testing. */
export interface ManagedWindow<
  Profile extends WindowProfileLike = ProfileContext,
  Win = BrowserWindow,
  Sender = WebContents,
  Tab extends TransferableTabLike = TransferableTabLike,
> {
  readonly id: number
  readonly profile: Profile
  readonly window: Win
  readonly tabCount?: number
  readonly hasNoTabs?: boolean
  ownsUiSender(sender: Sender): boolean
  ownsPageSender(sender: Sender): boolean
  hasPageId(pageId: number): boolean
  isDestroyed(): boolean
  isClosing?(): boolean
  isFocused(): boolean
  isViewingDownloads(): boolean
  publish(): void
  dispose(): void
  prepareTabForTransfer?(tabId: number): void
  detachTabForTransfer?(tabId: number): Tab | null
  adoptTransferredTab?(tab: Tab, options?: { index?: number; activate?: boolean }): boolean
  discardTransferredTab?(tab: Tab): void
  afterTabAdopted?(): void
  closeIfEmptyAfterTransfer?(): void
}

export interface ResolvedWindow<C, Profile> {
  readonly controller: C
  readonly profile: Profile
}

export interface WindowManagerOptions<
  C extends ManagedWindow<Profile, Win, Sender, Tab>,
  Profile extends WindowProfileLike,
  Win,
  Sender,
  OpenOptions = undefined,
  Tab extends TransferableTabLike = TransferableTabLike,
> {
  readonly createWindow?: (profile: Profile, options?: OpenOptions) => C
  readonly createWindowForTransfer?: (
    profile: Profile,
    source: C,
    tab: Tab,
    bounds?: WindowBounds,
  ) => C | null
  readonly onTabTransferred?: (profile: Profile, source: C, target: C, tabId: number) => void
  readonly onLastProfileWindowClosed?: (profile: Profile) => void
}

/**
 * Owns the live registry of browser windows, tracks MRU focus order, and routes IPC senders,
 * page IDs, broadcasts, and profile-scoped queries across windows without global singletons.
 */
export class WindowManager<
  Profile extends WindowProfileLike,
  Win,
  Sender,
  C extends ManagedWindow<Profile, Win, Sender, Tab>,
  OpenOptions = undefined,
  Tab extends TransferableTabLike = TransferableTabLike,
> {
  readonly #windows = new Map<number, C>()
  /** Window IDs in most-recently-focused-first order. */
  #focusOrder: number[] = []
  readonly #activeProfiles = new Set<string>()
  readonly #createWindow: ((profile: Profile, options?: OpenOptions) => C) | undefined
  readonly #createWindowForTransfer:
    ((profile: Profile, source: C, tab: Tab, bounds?: WindowBounds) => C | null) | undefined
  readonly #onTabTransferred:
    ((profile: Profile, source: C, target: C, tabId: number) => void) | undefined
  readonly #onLastProfileWindowClosed: ((profile: Profile) => void) | undefined
  #transferring = false
  #disposed = false

  constructor(options: WindowManagerOptions<C, Profile, Win, Sender, OpenOptions, Tab> = {}) {
    this.#createWindow = options.createWindow
    this.#createWindowForTransfer = options.createWindowForTransfer
    this.#onTabTransferred = options.onTabTransferred
    this.#onLastProfileWindowClosed = options.onLastProfileWindowClosed
  }

  get disposed(): boolean {
    return this.#disposed
  }

  get isTransferring(): boolean {
    return this.#transferring
  }

  get size(): number {
    return this.allWindows().length
  }

  /** Creates and registers a window for `profile` using the configured window factory. */
  openWindow(profile: Profile, options?: OpenOptions): C {
    if (this.#disposed) throw new Error('WindowManager is disposed')
    if (!this.#createWindow) {
      throw new Error('WindowManager has no window factory configured')
    }
    const controller = this.#createWindow(profile, options)
    try {
      this.register(controller)
    } catch (error: unknown) {
      controller.dispose()
      throw error
    }
    return controller
  }

  register(controller: C): void {
    if (this.#disposed) throw new Error('WindowManager is disposed')
    if (controller.isDestroyed()) {
      throw new Error(`Window ${controller.id} is destroyed`)
    }
    const existing = this.#windows.get(controller.id)
    if (existing !== undefined && existing !== controller) {
      throw new Error(`Window ${controller.id} is already registered`)
    }
    this.#windows.set(controller.id, controller)
    this.#activeProfiles.add(controller.profile.id)
    if (existing === controller) {
      if (controller.isFocused()) this.#moveToFront(controller.id)
      return
    }
    if (controller.isFocused()) this.#moveToFront(controller.id)
    else this.#focusOrder.push(controller.id)
  }

  unregister(id: number): C | undefined {
    const controller = this.#windows.get(id)
    if (!controller) return undefined
    this.#windows.delete(id)
    this.#focusOrder = this.#focusOrder.filter((entry) => entry !== id)
    if (
      !this.#disposed &&
      this.windowsForProfile(controller.profile.id).length === 0 &&
      this.#activeProfiles.delete(controller.profile.id)
    ) {
      this.#onLastProfileWindowClosed?.(controller.profile)
    }
    return controller
  }

  /** Moves `id` to the front of the MRU focus stack when live. */
  noteFocus(id: number): void {
    const controller = this.#windows.get(id)
    if (!controller || controller.isDestroyed()) return
    this.#moveToFront(id)
  }

  /** Resolves a trusted UI screen (chrome, overlay, or drop-list) to its window and profile. */
  resolveSender(sender: Sender): ResolvedWindow<C, Profile> | null {
    for (const controller of this.#windows.values()) {
      if (controller.isDestroyed()) continue
      if (controller.ownsUiSender(sender)) {
        return { controller, profile: controller.profile }
      }
    }
    return null
  }

  /** Resolves a web-page tab or popup sender to its owning window and profile. */
  resolvePageSender(sender: Sender): ResolvedWindow<C, Profile> | null {
    for (const controller of this.#windows.values()) {
      if (controller.isDestroyed()) continue
      if (controller.ownsPageSender(sender)) {
        return { controller, profile: controller.profile }
      }
    }
    return null
  }

  isUiSender(sender: Sender): boolean {
    return this.resolveSender(sender) !== null
  }

  byBrowserWindow(win: Win): C | null {
    for (const controller of this.#windows.values()) {
      if (controller.isDestroyed()) continue
      if (controller.window === win) return controller
    }
    return null
  }

  /** Matches any screen belonging to a live window: chrome, overlay, drop-list, tab, or popup. */
  byScreen(webContents: Sender): C | null {
    return (
      this.resolveSender(webContents)?.controller ??
      this.resolvePageSender(webContents)?.controller ??
      null
    )
  }

  byPageId(pageId: number): C | null {
    for (const controller of this.#windows.values()) {
      if (controller.isDestroyed()) continue
      if (controller.hasPageId(pageId)) return controller
    }
    return null
  }

  /**
   * Returns the currently focused live non-closing window, or the most recently focused one.
   * When `profileId` is given, strictly filters to that profile and never falls back across profiles.
   */
  focusedOrLast(profileId?: string): C | null {
    const matches = (controller: C | undefined): controller is C =>
      controller !== undefined &&
      !controller.isDestroyed() &&
      controller.isClosing?.() !== true &&
      (profileId === undefined || controller.profile.id === profileId)

    for (const id of this.#focusOrder) {
      const controller = this.#windows.get(id)
      if (matches(controller) && controller.isFocused()) return controller
    }
    for (const id of this.#focusOrder) {
      const controller = this.#windows.get(id)
      if (matches(controller)) return controller
    }
    return null
  }

  windowsForProfile(profileId: string): C[] {
    const result: C[] = []
    for (const controller of this.#windows.values()) {
      if (!controller.isDestroyed() && controller.profile.id === profileId) {
        result.push(controller)
      }
    }
    return result
  }

  allWindows(): C[] {
    const result: C[] = []
    for (const controller of this.#windows.values()) {
      if (!controller.isDestroyed()) result.push(controller)
    }
    return result
  }

  /**
   * Live windows in front-to-back MRU focus order (actively focused windows first, then `#focusOrder`,
   * then any remaining registered windows). When `profileId` is given, strictly filters to that profile.
   */
  windowsInZOrder(profileId?: string): C[] {
    const result: C[] = []
    const seen = new Set<number>()
    const pushIfValid = (controller: C | undefined, requireFocused: boolean): void => {
      if (!controller || seen.has(controller.id) || controller.isDestroyed()) return
      if (profileId !== undefined && controller.profile.id !== profileId) return
      if (requireFocused && !controller.isFocused()) return
      seen.add(controller.id)
      result.push(controller)
    }
    for (const id of this.#focusOrder) pushIfValid(this.#windows.get(id), true)
    for (const id of this.#focusOrder) pushIfValid(this.#windows.get(id), false)
    for (const controller of this.#windows.values()) pushIfValid(controller, false)
    return result
  }

  /** True when another live, non-closing window of `profileId` exists besides `excludingId`. */
  hasOtherOpenWindow(profileId: string, excludingId: number): boolean {
    for (const controller of this.#windows.values()) {
      if (
        controller.id !== excludingId &&
        !controller.isDestroyed() &&
        controller.isClosing?.() !== true &&
        controller.profile.id === profileId
      ) {
        return true
      }
    }
    return false
  }

  publishProfile(profileId: string): void {
    for (const controller of this.windowsForProfile(profileId)) {
      if (!controller.isDestroyed()) controller.publish()
    }
  }

  publishAll(): void {
    for (const controller of this.allWindows()) {
      if (!controller.isDestroyed()) controller.publish()
    }
  }

  isViewingDownloads(profileId: string): boolean {
    return this.windowsForProfile(profileId).some(
      (controller) => controller.isClosing?.() !== true && controller.isViewingDownloads(),
    )
  }

  /**
   * Moves a live tab from `sourceWindowId` to an existing window of the SAME profile or a
   * newly created window without reloading its page. Strictly refuses cross-profile transfers,
   * same-window transfers, and detaching a sole tab into a new window; rolls back on failure.
   */
  transferTab(sourceWindowId: number, tabId: number, destination: TabTransferDestination): boolean {
    if (this.#disposed || this.#transferring) return false
    const source = this.#windows.get(sourceWindowId)
    if (!source || source.isDestroyed() || source.isClosing?.() === true) return false
    if (!source.detachTabForTransfer || !source.adoptTransferredTab || !source.hasPageId(tabId)) {
      return false
    }

    if (destination.kind === 'window') {
      if (destination.windowId === sourceWindowId) return false
      if (
        destination.index !== undefined &&
        (!Number.isInteger(destination.index) || destination.index < 0)
      ) {
        return false
      }
      const target = this.#windows.get(destination.windowId)
      if (!target || target.isDestroyed() || target.isClosing?.() === true) return false
      // Electron Session partitions are immutable: cross-profile tab transfer is strictly forbidden.
      if (target.profile.id !== source.profile.id) return false
      if (!target.adoptTransferredTab) return false
    } else {
      if (source.tabCount === undefined || source.tabCount <= 1) return false
      if (!this.#createWindowForTransfer) return false
    }

    this.#transferring = true
    let mutated = false
    try {
      source.prepareTabForTransfer?.(tabId)
      const transferred = source.detachTabForTransfer(tabId)
      if (transferred === null) return false
      mutated = true

      const rollback = (): false => {
        let restored = false
        if (!source.isDestroyed() && source.isClosing?.() !== true) {
          try {
            restored =
              source.adoptTransferredTab?.(transferred, {
                ...(transferred.sourceIndex !== undefined && transferred.sourceIndex >= 0
                  ? { index: transferred.sourceIndex }
                  : {}),
                activate: transferred.wasActive !== false,
              }) ?? false
          } catch (rollbackError: unknown) {
            console.error(
              `Could not roll back tab ${tabId} into window ${source.id}:`,
              rollbackError,
            )
            restored = false
          }
        }
        if (!restored) {
          source.discardTransferredTab?.(transferred)
        }
        return false
      }

      let finalizedTarget: C
      if (destination.kind === 'window') {
        const target = this.#windows.get(destination.windowId)
        if (
          !target ||
          target.isDestroyed() ||
          target.isClosing?.() === true ||
          target.profile.id !== source.profile.id ||
          !target.adoptTransferredTab
        ) {
          return rollback()
        }
        let adopted = false
        try {
          adopted = target.adoptTransferredTab(transferred, {
            ...(destination.index !== undefined ? { index: destination.index } : {}),
            activate: true,
          })
        } catch (error: unknown) {
          console.error(`Could not adopt tab ${tabId} into window ${target.id}:`, error)
          adopted = false
        }
        if (!adopted) return rollback()
        finalizedTarget = target
      } else {
        let created: C | null = null
        let adopted = false
        try {
          created =
            this.#createWindowForTransfer?.(
              source.profile,
              source,
              transferred,
              destination.bounds,
            ) ?? null
          adopted = created !== null && !created.isDestroyed() && created.hasPageId(tabId)
        } catch (error: unknown) {
          console.error(`Could not open window for transferred tab ${tabId}:`, error)
          adopted = false
        }
        if (!adopted || created === null) {
          if (created !== null) {
            this.unregister(created.id)
            if (!created.isDestroyed()) created.dispose()
          }
          return rollback()
        }
        finalizedTarget = created
      }

      this.noteFocus(finalizedTarget.id)
      finalizedTarget.afterTabAdopted?.()
      if (source.hasNoTabs === true) {
        source.closeIfEmptyAfterTransfer?.()
      }
      this.#onTabTransferred?.(source.profile, source, finalizedTarget, tabId)
      return true
    } finally {
      this.#transferring = false
      if (mutated && !this.#isDisposed()) {
        this.publishProfile(source.profile.id)
      }
    }
  }

  #isDisposed(): boolean {
    return this.#disposed
  }

  /** Idempotently disposes every registered window and clears the registry. */
  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    const live = [...this.#windows.values()]
    this.#windows.clear()
    this.#focusOrder = []
    this.#activeProfiles.clear()
    for (const controller of live) {
      try {
        controller.dispose()
      } catch (error: unknown) {
        console.error(`Could not dispose window ${controller.id}:`, error)
      }
    }
  }

  #moveToFront(id: number): void {
    this.#focusOrder = [id, ...this.#focusOrder.filter((entry) => entry !== id)]
  }
}

export type BrowserWindowManager = WindowManager<
  ProfileContext,
  BrowserWindow,
  WebContents,
  WindowController,
  WindowOpenOptions,
  TransferredTab
>
