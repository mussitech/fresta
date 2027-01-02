import { join } from 'node:path'
import type { BrowserWindow, Session, WebContents } from 'electron'
import { isLocalHost } from '../shared/address.ts'
import { isPartitionOwnedByProfile, isValidProfileId } from '../shared/profiles.ts'
import {
  mergeSettings,
  normalizeAdBlockHost,
  parseAdBlockAllow,
  parseProfileSettings,
  type AppSettings,
  type HudCorner,
  type ProfileSettings,
  type Settings,
} from '../shared/settings.ts'
import { AdBlocker, SessionAllowlist } from './ad-block.ts'
import { Agents, type AgentList } from './agents/agents.ts'
import type { ToolRunner } from './agents/run-tool.ts'
import { Bookmarks } from './bookmarks.ts'
import { CertificateAllowlist, SiteCertStore } from './certificates.ts'
import {
  Downloads,
  type DownloadDeps,
  type AskedDownload,
  type DownloadSession,
  type Verdict,
} from './downloads.ts'
import { History } from './history.ts'
import type { LegacyCopies } from './legacy-copies.ts'
import {
  Permissions,
  type ForgettablePermissionSession,
  type PermissionPageLike,
  type PermissionsRuntime,
} from './permissions.ts'
import { SavedTabs, type SavedSessionInput } from './saved-tabs.ts'
import { readProfileSettings, writeProfileSettings } from './settings-file.ts'
import { SiteIcons } from './site-icons.ts'
import { LoginDesk, type TypedLogin } from './vault/login-desk.ts'
import { PasswordViewer, type ClipboardLike } from './vault/password-viewer.ts'
import { TypedLogins } from './vault/typed-logins.ts'
import { Vault, type Cipher } from './vault/vault.ts'

/** How many closed tabs can be opened again per profile. */
const KEPT_CLOSED = 25

/** An account whose pages keep their own sign-in, apart from every other tab. */
export interface TabAccount {
  id: string
  name: string
  /** Not a saved account: a sign-in apart that is gone when the browser closes. */
  isTemporary?: boolean
  /** A private tab of the person, with those opened from it. */
  isPrivate?: boolean
}

export interface ClosedTabEntry {
  url: string
  account: TabAccount | undefined
}

/** Bounded LIFO stack of recently closed human non-private tabs, scoped to one profile. */
export class ClosedTabHistory {
  readonly #limit: number
  #entries: ClosedTabEntry[] = []

  constructor(limit = KEPT_CLOSED) {
    this.#limit = Math.max(1, Math.floor(limit))
  }

  get size(): number {
    return this.#entries.length
  }

  push(entry: ClosedTabEntry): void {
    this.#entries = [...this.#entries, entry].slice(-this.#limit)
  }

  pop(): ClosedTabEntry | undefined {
    return this.#entries.pop()
  }

  removeAccount(accountId: string): void {
    this.#entries = this.#entries.filter(({ account }) => account?.id !== accountId)
  }

  forgetUrl(url?: string): void {
    if (url === undefined) {
      this.#entries = []
      return
    }
    this.#entries = this.#entries.filter((tab) => tab.url !== url)
  }

  clear(): void {
    this.#entries = []
  }
}

/** Ephemeral private session surface required for profile-wide refcounted teardown. */
export interface PrivateSessionLike extends DownloadSession {
  clearData(): Promise<void>
}

/**
 * Profile-wide refcount tracker for ephemeral private sessions shared across tabs, popups,
 * and multiple windows of the same profile. Ensures live tab transfer never drops refcount to 0
 * and that session teardown runs exactly once when the final holder closes.
 */
export class PrivateSessionTracker<Sess extends object = Session> {
  readonly #refs = new Map<Sess, number>()
  readonly #knownPrivate = new WeakSet<Sess>()

  markPrivate(session: Sess): void {
    this.#knownPrivate.add(session)
  }

  isPrivate(session: Sess): boolean {
    return this.#knownPrivate.has(session) || (this.#refs.get(session) ?? 0) > 0
  }

  countOf(session: Sess): number {
    return this.#refs.get(session) ?? 0
  }

  retain(session: Sess): number {
    this.#knownPrivate.add(session)
    const next = (this.#refs.get(session) ?? 0) + 1
    this.#refs.set(session, next)
    return next
  }

  /** Decrements the refcount; returns `true` only on the transition from `1` to `0`. */
  release(session: Sess): boolean {
    const current = this.#refs.get(session) ?? 0
    if (current <= 0) return false
    if (current > 1) {
      this.#refs.set(session, current - 1)
      return false
    }
    this.#refs.delete(session)
    this.#knownPrivate.delete(session)
    return true
  }

  clear(): void {
    this.#refs.clear()
  }
}

/** Per-profile stores shared across all windows (`Tabs` instances) of the same profile. */
export interface TabProfileServices<Sess extends PrivateSessionLike = Session> {
  readonly profileId: string
  readonly icons: SiteIcons
  readonly certificates: CertificateAllowlist<Sess>
  readonly siteCerts: SiteCertStore
  readonly adBlock: AdBlocker
  readonly privateAdBlock: SessionAllowlist
  readonly closedHistory: ClosedTabHistory
  readonly markPrivateSession: (session: Sess) => void
  readonly retainPrivateSession: (session: Sess) => number
  readonly releasePrivateSession: (session: Sess) => boolean
  readonly isPrivateSession: (session: Sess) => boolean
  readonly privateSessionCount: (session: Sess) => number
}

/** Window-layer callbacks wired onto a `ProfileContext` by its hosting controller or manager. */
export interface ProfileContextHost<
  Page extends PermissionPageLike = WebContents,
  Sess extends PrivateSessionLike = Session,
> {
  onChange: () => void
  getSavedSession: () => SavedSessionInput | null
  isPageBehind: (page: Page) => boolean
  isViewingDownloads: () => boolean
  onHumanDownloadStart: (pageId: number) => void
  callPerson: () => void
  isPersonTyping: (pageId: number) => boolean
  /** False for a hidden browser, where no question can be answered. */
  canAsk: () => boolean
  onTypedLogin: (login: TypedLogin, pageId: number) => void
  onPrivateSessionEnd: (session: Sess) => void
}

export interface ProfileContextOptions<
  PromptTarget = BrowserWindow,
  Page extends PermissionPageLike = WebContents,
  Sess extends PrivateSessionLike = Session,
> {
  readonly id: string
  readonly dataDir: string
  readonly cipher: Cipher
  readonly clipboard: ClipboardLike
  readonly isOwner: (account: string, target?: PromptTarget) => Promise<boolean>
  readonly downloadDeps: Omit<
    DownloadDeps,
    'askWhereToSave' | 'isViewingDownloads' | 'onHumanDownloadStart' | 'mayDownload' | 'heldFolder'
  >
  readonly permissionsRuntime?: PermissionsRuntime<Page>
  /** The app's list of agents, where this profile has its own. */
  readonly agentList: AgentList
  readonly host?: Partial<ProfileContextHost<Page, Sess>>
  /** What v1.0.3 left behind, to erase from it too. Only the default profile has it. */
  readonly oldCopies?: Pick<LegacyCopies, 'erase' | 'untell' | 'sweepAccounts'>
}

const noSavedSession = (): SavedSessionInput | null => null

/**
 * Owns every per-profile store, security boundary, and service so two profiles never share
 * vault data, password unlock grace timers, permissions, allowlists, tabs history, or agents.
 */
export class ProfileContext<
  PromptTarget = BrowserWindow,
  Page extends PermissionPageLike = WebContents,
  Tools extends { dispose(): void } = ToolRunner,
  Sess extends PrivateSessionLike = Session,
> {
  readonly id: string
  readonly dataDir: string
  readonly settingsPath: string
  readonly vault: Vault
  readonly passwords: PasswordViewer<PromptTarget>
  readonly typedLogins: TypedLogins
  readonly desk: LoginDesk
  readonly permissions: Permissions<Page>
  readonly history: History
  readonly bookmarks: Bookmarks
  readonly downloads: Downloads
  readonly savedTabs: SavedTabs
  readonly closedHistory: ClosedTabHistory
  readonly certificates: CertificateAllowlist<Sess>
  readonly siteCerts: SiteCertStore
  readonly privateAdBlock: SessionAllowlist
  readonly adBlock: AdBlocker
  readonly icons: SiteIcons
  readonly agents: Agents
  readonly #privateSessions = new PrivateSessionTracker<Sess>()
  readonly #host: ProfileContextHost<Page, Sess>
  readonly oldCopies: Pick<LegacyCopies, 'erase' | 'untell' | 'sweepAccounts'> | undefined
  #settings: ProfileSettings
  #adBlockAllowSet: Set<string>
  #tools: Tools | null = null
  #disposed = false

  constructor(options: ProfileContextOptions<PromptTarget, Page, Sess>) {
    this.id = options.id
    this.oldCopies = options.oldCopies
    this.dataDir = options.dataDir
    this.settingsPath = join(options.dataDir, 'settings.json')
    this.#settings = readProfileSettings(this.settingsPath)
    this.#adBlockAllowSet = new Set(this.#settings.adBlockAllow)
    this.#host = {
      onChange: options.host?.onChange ?? (() => undefined),
      getSavedSession: options.host?.getSavedSession ?? noSavedSession,
      isPageBehind: options.host?.isPageBehind ?? (() => false),
      isViewingDownloads: options.host?.isViewingDownloads ?? (() => false),
      onHumanDownloadStart: options.host?.onHumanDownloadStart ?? (() => undefined),
      callPerson: options.host?.callPerson ?? (() => undefined),
      isPersonTyping: options.host?.isPersonTyping ?? (() => false),
      canAsk: options.host?.canAsk ?? (() => true),
      onTypedLogin: options.host?.onTypedLogin ?? (() => undefined),
      onPrivateSessionEnd: options.host?.onPrivateSessionEnd ?? (() => undefined),
    }

    const notify = (): void => {
      if (!this.#disposed) this.#host.onChange()
    }

    this.vault = new Vault(join(options.dataDir, 'accounts'), options.cipher)
    this.passwords = new PasswordViewer(this.vault, options.clipboard, options.isOwner)
    this.permissions = new Permissions<Page>(
      join(options.dataDir, 'permissions.json'),
      (page) => this.#host.isPageBehind(page),
      notify,
      options.permissionsRuntime,
    )
    this.history = new History(join(options.dataDir, 'history.json'), notify)
    this.bookmarks = new Bookmarks(join(options.dataDir, 'bookmarks.json'), notify)
    this.downloads = new Downloads(join(options.dataDir, 'downloads.json'), notify, {
      ...options.downloadDeps,
      heldFolder: join(options.dataDir, 'held-downloads'),
      mayDownload: (download, signal) => this.#mayDownload(download, signal),
      askWhereToSave: () => this.#settings.askWhereToSave,
      isViewingDownloads: () => this.#host.isViewingDownloads(),
      onHumanDownloadStart: (pageId) => {
        this.#host.onHumanDownloadStart(pageId)
      },
      isAllowedPartition: (partition) =>
        isValidProfileId(options.id) && isPartitionOwnedByProfile(partition, options.id),
    })
    this.savedTabs = new SavedTabs(join(options.dataDir, 'tabs.json'), () =>
      this.#host.getSavedSession(),
    )
    this.closedHistory = new ClosedTabHistory()
    this.certificates = new CertificateAllowlist<Sess>(notify)
    this.siteCerts = new SiteCertStore()
    this.privateAdBlock = new SessionAllowlist()
    this.adBlock = new AdBlocker(notify)
    this.icons = new SiteIcons(notify)
    this.agents = new Agents(notify, options.agentList)
    this.desk = new LoginDesk(
      this.vault,
      notify,
      () => {
        this.#host.callPerson()
      },
      () => this.#settings.agentAccounts,
      () => this.#settings,
    )
    this.typedLogins = new TypedLogins(
      (pageId) => this.#host.isPersonTyping(pageId),
      (login, pageId) => {
        this.#host.onTypedLogin(login, pageId)
      },
    )
  }

  /**
   * What is done once the accounts are read, in this order. The old copy of the file goes first, as
   * it is proven by the same bytes; only then is the file written again.
   */
  async settleAccounts(): Promise<void> {
    await this.vault.ready
    this.oldCopies?.sweepAccounts(this.vault.isReadable)
    await this.vault.reseal()
    try {
      await this.#moveUploadRules()
    } catch (error: unknown) {
      // They stay where they were and count for nothing: agents ask.
      console.error('The upload permissions were not moved:', error)
    }
  }

  /**
   * Moves the upload rules of 1.1.0 to the vault. They are removed only once the vault holds them, so
   * a stop in between repeats the move.
   */
  async #moveUploadRules(): Promise<void> {
    const origins = this.permissions.uploadSites
    if (origins.length === 0) return
    await this.vault.adoptUploadSites(origins)
    this.permissions.forgetUploadSites(origins)
  }

  #mayDownload(
    { agent, origin, name, tabId, isRetry }: AskedDownload,
    signal: AbortSignal,
  ): true | Verdict {
    if (this.desk.mayDownload(origin)) return true
    // No agent to name on a card, or nobody to answer one: it is refused.
    if (!agent || !this.#host.canAsk()) return Promise.resolve(false)
    // Without an open tab, the card shows in the window in front.
    const target = tabId === undefined ? undefined : { tabId }
    return this.desk.allowDownload(agent, { origin, name, isRetry }, target, signal)
  }

  get disposed(): boolean {
    return this.#disposed
  }

  get settings(): ProfileSettings {
    return {
      ...this.#settings,
      adBlockAllow: [...this.#settings.adBlockAllow],
    }
  }

  /** Merges this profile's settings with `AppContext`'s global `language`/`updates` for the UI. */
  settingsWith(appSettings: AppSettings): Settings {
    return mergeSettings(this.settings, appSettings)
  }

  get adBlockAllowlist(): ReadonlySet<string> {
    return this.#adBlockAllowSet
  }

  isAdBlockAllowlisted(host: string): boolean {
    return this.#adBlockAllowSet.has(host)
  }

  get tabServices(): TabProfileServices<Sess> {
    return {
      profileId: this.id,
      icons: this.icons,
      certificates: this.certificates,
      siteCerts: this.siteCerts,
      adBlock: this.adBlock,
      privateAdBlock: this.privateAdBlock,
      closedHistory: this.closedHistory,
      markPrivateSession: (own) => {
        this.markPrivateSession(own)
      },
      retainPrivateSession: (own) => this.retainPrivateSession(own),
      releasePrivateSession: (own) => this.releasePrivateSession(own),
      isPrivateSession: (own) => this.isPrivateSession(own),
      privateSessionCount: (own) => this.privateSessionCount(own),
    }
  }

  /** Marks an ephemeral session as private before its first page attaches (without incrementing refcount). */
  markPrivateSession(session: Sess): void {
    if (!this.#disposed) this.#privateSessions.markPrivate(session)
  }

  /** Increments the profile-wide refcount for a live private tab or popup holding `session`. */
  retainPrivateSession(session: Sess): number {
    if (this.#disposed) return 0
    return this.#privateSessions.retain(session)
  }

  /**
   * Decrements the profile-wide refcount for `session`. When the count reaches `0`, forgets
   * all per-profile session state, notifies the host, and clears storage cleanly.
   */
  releasePrivateSession(session: Sess): boolean {
    if (!this.#privateSessions.release(session)) return false
    this.forgetSession(session)
    this.#host.onPrivateSessionEnd(session)
    session.clearData().catch((error: unknown) => {
      console.error('A private tab was not erased:', error)
    })
    return true
  }

  isPrivateSession(session: Sess): boolean {
    return this.#privateSessions.isPrivate(session)
  }

  privateSessionCount(session: Sess): number {
    return this.#privateSessions.countOf(session)
  }

  get tools(): Tools | null {
    return this.#tools
  }

  get hasCopiedPasswords(): boolean {
    return this.passwords.hasCopied
  }

  get pendingPasswordClear(): Promise<void> | null {
    return this.passwords.pendingClear
  }

  clearCopiedPasswords(): Promise<void> {
    return this.passwords.clear()
  }

  /** Wires live window-layer delegates onto this profile (used by window controllers / managers). */
  bindHost(partial: Partial<ProfileContextHost<Page, Sess>>): void {
    Object.assign(this.#host, partial)
  }

  attachTools(tools: Tools): void {
    if (this.#disposed) {
      tools.dispose()
      return
    }
    if (this.#tools !== null && this.#tools !== tools) this.#tools.dispose()
    this.#tools = tools
  }

  /**
   * Saves per-profile preferences from Settings > Preferences, preserving main-authoritative
   * allowlist/HUD/bookmarks-bar/download-prompt state and strictly excluding global settings.
   */
  savePreferences(raw: unknown): ProfileSettings {
    if (this.#disposed) return this.settings
    const incoming = typeof raw === 'object' && raw !== null ? raw : {}
    const parsed = parseProfileSettings(
      {
        ...incoming,
        hudCorner: this.#settings.hudCorner,
        hudCompact: this.#settings.hudCompact,
        showBookmarksBar: this.#settings.showBookmarksBar,
        askWhereToSave: this.#settings.askWhereToSave,
      },
      this.#settings,
    )
    const next: ProfileSettings = { ...parsed, adBlockAllow: [...this.#settings.adBlockAllow] }
    const changed =
      next.searchEngine !== this.#settings.searchEngine ||
      next.startWith !== this.#settings.startWith ||
      next.homePage !== this.#settings.homePage ||
      next.agentAccounts !== this.#settings.agentAccounts ||
      next.agentUploads !== this.#settings.agentUploads ||
      next.agentDownloads !== this.#settings.agentDownloads ||
      next.adBlock !== this.#settings.adBlock
    if (!changed) return this.settings
    writeProfileSettings(this.settingsPath, next)
    this.#settings = next
    this.desk.settle()
    return this.settings
  }

  setBookmarksBar(show: boolean): boolean {
    return this.#updateSetting({ showBookmarksBar: show }, 'bookmarks bar setting')
  }

  setAskWhereToSave(ask: boolean): boolean {
    return this.#updateSetting({ askWhereToSave: ask }, 'download prompt setting')
  }

  setHudCompact(compact: boolean): boolean {
    return this.#updateSetting({ hudCompact: compact }, 'HUD mode')
  }

  setHudCorner(corner: HudCorner): boolean {
    return this.#updateSetting({ hudCorner: corner }, 'HUD corner')
  }

  #updateSetting(
    patch: Partial<
      Pick<ProfileSettings, 'showBookmarksBar' | 'askWhereToSave' | 'hudCompact' | 'hudCorner'>
    >,
    label: string,
  ): boolean {
    if (this.#disposed) return false
    const next = parseProfileSettings({ ...this.#settings, ...patch }, this.#settings)
    if (
      next.showBookmarksBar === this.#settings.showBookmarksBar &&
      next.askWhereToSave === this.#settings.askWhereToSave &&
      next.hudCompact === this.#settings.hudCompact &&
      next.hudCorner === this.#settings.hudCorner
    ) {
      return false
    }
    try {
      writeProfileSettings(this.settingsPath, next)
    } catch (error: unknown) {
      console.error(`Could not save ${label}:`, error)
      return false
    }
    this.#settings = next
    return true
  }

  /** Toggles `rawHost` in this profile's persistent ad-block allowlist. */
  toggleAdBlockHost(rawHost: string): boolean {
    if (this.#disposed) return false
    const host = normalizeAdBlockHost(rawHost)
    if (host === '' || isLocalHost(host)) return false
    const nextAllow = this.#adBlockAllowSet.has(host)
      ? this.#settings.adBlockAllow.filter((item) => item !== host)
      : parseAdBlockAllow([...this.#settings.adBlockAllow, host])
    const next: ProfileSettings = { ...this.#settings, adBlockAllow: nextAllow }
    writeProfileSettings(this.settingsPath, next)
    this.#settings = next
    this.#adBlockAllowSet = new Set(nextAllow)
    return true
  }

  /** Removes `rawHost` from this profile's persistent ad-block allowlist if present. */
  removeAdBlockHost(rawHost: string): boolean {
    if (this.#disposed) return false
    const host = normalizeAdBlockHost(rawHost)
    if (host === '' || !this.#adBlockAllowSet.has(host)) return false
    const nextAllow = this.#settings.adBlockAllow.filter((item) => item !== host)
    const next: ProfileSettings = { ...this.#settings, adBlockAllow: nextAllow }
    writeProfileSettings(this.settingsPath, next)
    this.#settings = next
    this.#adBlockAllowSet = new Set(nextAllow)
    return true
  }

  /** Forgets an ended ephemeral session across all per-profile session-keyed stores. */
  forgetSession(session: DownloadSession & ForgettablePermissionSession): void {
    this.downloads.forgetSession(session)
    this.permissions.forgetSession(session)
    this.certificates.forgetSession(session)
    this.siteCerts.forgetSession(session)
    this.privateAdBlock.forgetSession(session)
  }

  /** Flushes persisted profile stores, optionally finalizing saved tabs with an explicit snapshot. */
  flush(options?: { saveTabs?: boolean; savedSession?: SavedSessionInput }): void {
    this.history.save()
    this.downloads.flush()
    if (options?.saveTabs !== false) {
      this.savedTabs.finish(options?.savedSession)
    }
  }

  /** Idempotently closes and cleans all per-profile timers, watchers, and in-memory state. */
  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    const run = (label: string, fn: () => void): void => {
      try {
        fn()
      } catch (error: unknown) {
        console.error(`Could not dispose ${label} for profile "${this.id}":`, error)
      }
    }
    run('savedTabs', () => {
      this.savedTabs.finish()
    })
    run('tools', () => {
      this.#tools?.dispose()
      this.#tools = null
    })
    run('agents', () => {
      this.agents.dispose()
    })
    run('typedLogins', () => {
      this.typedLogins.dispose()
    })
    run('desk', () => {
      this.desk.dispose()
    })
    run('passwords', () => {
      void this.passwords.dispose()
    })
    run('permissions', () => {
      this.permissions.dispose()
    })
    run('adBlock', () => {
      this.adBlock.dispose()
    })
    run('icons', () => {
      this.icons.dispose()
    })
    run('closedHistory', () => {
      this.closedHistory.clear()
    })
    run('privateSessions', () => {
      this.#privateSessions.clear()
    })
    run('history', () => {
      this.history.dispose()
    })
    run('downloads', () => {
      this.downloads.dispose()
    })
  }
}
