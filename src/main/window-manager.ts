import type { BrowserWindow, WebContents } from 'electron'
import type { ProfileContext } from './profile-context.ts'
import type { WindowBounds } from './saved-tabs.ts'
import type { WindowController } from './window-controller.ts'

export interface WindowOpenOptions {
  readonly bounds?: WindowBounds
  readonly userInitiated?: boolean
  readonly background?: boolean
}

export interface WindowProfileLike {
  readonly id: string
}

/** Structural contract for a managed browser window, allowing Electron-free unit testing. */
export interface ManagedWindow<
  Profile extends WindowProfileLike = ProfileContext,
  Win = BrowserWindow,
  Sender = WebContents,
> {
  readonly id: number
  readonly profile: Profile
  readonly window: Win
  ownsUiSender(sender: Sender): boolean
  ownsPageSender(sender: Sender): boolean
  hasPageId(pageId: number): boolean
  isDestroyed(): boolean
  isClosing?(): boolean
  isFocused(): boolean
  isViewingDownloads(): boolean
  publish(): void
  dispose(): void
}

export interface ResolvedWindow<C, Profile> {
  readonly controller: C
  readonly profile: Profile
}

export interface WindowManagerOptions<
  C extends ManagedWindow<Profile, Win, Sender>,
  Profile extends WindowProfileLike,
  Win,
  Sender,
  OpenOptions = undefined,
> {
  readonly createWindow?: (profile: Profile, options?: OpenOptions) => C
  readonly onLastProfileWindowClosed?: (profile: Profile) => void
}

/**
 * Owns the live registry of browser windows, tracks MRU focus order, and routes IPC senders,
 * page IDs, broadcasts, and profile-scoped queries across windows without global singletons.
 */
export class WindowManager<
  Profile extends WindowProfileLike = ProfileContext,
  Win = BrowserWindow,
  Sender = WebContents,
  C extends ManagedWindow<Profile, Win, Sender> = ManagedWindow<Profile, Win, Sender>,
  OpenOptions = undefined,
> {
  readonly #windows = new Map<number, C>()
  /** Window IDs in most-recently-focused-first order. */
  #focusOrder: number[] = []
  readonly #activeProfiles = new Set<string>()
  readonly #createWindow: ((profile: Profile, options?: OpenOptions) => C) | undefined
  readonly #onLastProfileWindowClosed: ((profile: Profile) => void) | undefined
  #disposed = false

  constructor(options: WindowManagerOptions<C, Profile, Win, Sender, OpenOptions> = {}) {
    this.#createWindow = options.createWindow
    this.#onLastProfileWindowClosed = options.onLastProfileWindowClosed
  }

  get disposed(): boolean {
    return this.#disposed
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
  WindowOpenOptions
>
