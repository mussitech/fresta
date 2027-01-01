import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { session, WebContentsView, type Rectangle, type Session, type WebContents } from 'electron'
import { AdBlocker, SessionAllowlist } from './ad-block.ts'
import {
  CertificateAllowlist,
  certOriginOf,
  isCertificateErrorCode,
  SiteCertStore,
  toSiteCertificate,
  type RawCertificate,
} from './certificates.ts'
import { installContextMenu } from './context-menu.ts'
import { HIDDEN } from './hidden.ts'
import {
  ClosedTabHistory,
  PrivateSessionTracker,
  type TabAccount,
  type TabProfileServices,
} from './profile-context.ts'
import type { SavedSession, Trail } from './saved-tabs.ts'
import { SiteIcons } from './site-icons.ts'
import { isLocalHost, securityOf, type PageSecurity } from '../shared/address.ts'
import { keptAddress } from '../shared/bookmarks.ts'
import { MAX_ZOOM_LEVEL, MIN_ZOOM_LEVEL, zoomPercentOf } from '../shared/menu.ts'
import { DEFAULT_PROFILE_ID, partitionOfAccount, partitionOfProfile } from '../shared/profiles.ts'
import { normalizeAdBlockHost, siteHostOf } from '../shared/settings.ts'
import {
  insertTabIdAt,
  isDropPosition,
  placePinnedTabIds,
  reorderTabIds,
  sortTabsByZone,
  tabZoneOf,
  type DropPosition,
  type TabOrderItem,
} from '../shared/tab-order.ts'
import {
  AGENT_FRAME,
  TOOLBAR_HEIGHT,
  type CertificateProblem,
  type SiteCertificate,
  type SiteInfoState,
  type TabCommand,
  type TabsState,
  type TabState,
} from '../shared/types.ts'
import { texts } from './language.ts'

export type { TabAccount }

/** Chromium's code for a load that was replaced by another one, such as a redirect. */
const ERR_ABORTED = -3

const PAGE_PREFERENCES = {
  preload: join(__dirname, '../preload/page.js'),
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: true,
  // Not supported by Electron, though pages are told that they are. Without passkeys a site offers
  // the password instead of waiting forever, and without floating pages it does not try to open one.
  disableBlinkFeatures: 'WebAuth,DocumentPictureInPictureAPI',
  // By default a page takes the keyboard when it loads, even from an address being typed.
  focusOnNavigation: false,
}

/** An agent's tab works at full speed out of sight. */
const AGENT_PREFERENCES = {
  ...PAGE_PREFERENCES,
  backgroundThrottling: false,
  // The agent answers dialogs itself; a native one would show the window.
  disableDialogs: true,
}

/** How long the end of a renderer is waited for before the address is asked all the same. */
const RENDERER_GONE_LIMIT = 2000

const isBlank = (page: WebContents): boolean => ['', 'about:blank'].includes(page.getURL())
const isWebUrl = (url: string): boolean => /^https?:\/\//i.test(url) || url === 'about:blank'
const isOptionalBoolean = (value: unknown): value is boolean | undefined =>
  value === undefined || typeof value === 'boolean'
const isZoomStep = (value: unknown): value is -1 | 0 | 1 =>
  value === -1 || value === 0 || value === 1
/** Electron 45 clears `view.webContents` to `undefined` once its WebContents is destroyed. */
const pageOfView = (view: { readonly webContents?: WebContents }): WebContents | undefined =>
  view.webContents

export interface PendingCertificate extends CertificateProblem {
  origin: string
  fingerprint: string
  certificate: SiteCertificate | null
}

/**
 * Live `WebContentsView` and full per-tab metadata detached from a source `Tabs` instance
 * for zero-reload adoption into another window of the same profile.
 */
export interface TransferredTab {
  readonly id: number
  readonly profileId: string
  readonly view: WebContentsView
  readonly sourceIndex: number
  readonly wasActive: boolean
  readonly account: TabAccount | undefined
  readonly owner: string | undefined
  readonly pinned: boolean
  readonly asleep:
    { url: string; title: string; isRestored: boolean; trail: Trail | null } | undefined
  readonly address: string | undefined
  readonly error: string | undefined
  readonly stagedCert: PendingCertificate | undefined
  readonly certError: PendingCertificate | undefined
  readonly isEnded: boolean
  readonly navGen: number
  readonly audible: boolean
  readonly wasLastSeen: boolean
  readonly isPrivate: boolean
  readonly privateSession: Session | null
  /** Releases the source's retained private-session refcount hold once (idempotent). */
  releasePrivateHold(): void
}

function sameUrl(a: string, b: string): boolean {
  if (a === b) return true
  return URL.canParse(a) && URL.canParse(b) && new URL(a).href === new URL(b).href
}

/**
 * What the screen of `page` holds of `origins`, in any of its frames. A crashed page has nothing on
 * it; one that cannot be read, or with a frame that says nothing of where it came from, may have it.
 * So may a pop-up left on an `about:blank` of no origin, which a page can write in.
 */
function onScreenOf(
  page: WebContents,
  origins: ReadonlySet<string>,
  isPopup = false,
): 'shows' | 'clear' | 'unknown' {
  if (page.isCrashed()) return 'clear'
  try {
    const frames = page.mainFrame.framesInSubtree
    const isThere = frames.some(
      ({ url, origin }) => origins.has(certOriginOf(url)) || origins.has(certOriginOf(origin)),
    )
    if (isThere) return 'shows'
    const isOpaque =
      frames.some(({ url, origin }) => origin === 'null' && /^(data|blob):/.test(url)) ||
      (isPopup && page.mainFrame.origin === 'null' && page.mainFrame.url === 'about:blank')
    return isOpaque ? 'unknown' : 'clear'
  } catch {
    return 'unknown'
  }
}

/**
 * Ends a renderer at once. Not `forcefullyCrashRenderer`: on Linux that one has the renderer crash
 * itself, and while its core is dumped, which may take minutes, it is not said to be gone.
 */
function endRenderer(pid: number): void {
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    // Gone already, which is what was wanted.
  }
}

function sameOrigin(a: string, b: string): boolean {
  if (!URL.canParse(a) || !URL.canParse(b)) return false
  const originA = new URL(a).origin
  const originB = new URL(b).origin
  return originA !== 'null' && originA === originB
}

export class Tabs {
  readonly #profileId: string
  readonly #window: Electron.BrowserWindow
  readonly #onChange: () => void
  readonly #resolve: (input: string) => string
  readonly #views = new Map<number, WebContentsView>()
  readonly #popups = new Map<
    number,
    { window: Electron.BrowserWindow; page: WebContents; account: TabAccount | undefined }
  >()
  readonly #errors = new Map<number, string>()
  readonly #stagedCerts = new Map<number, PendingCertificate>()
  readonly #certErrors = new Map<number, PendingCertificate>()
  /** Tabs and pop-ups asked again for an exception taken back, with nothing new open yet. */
  readonly #ended = new Set<number>()
  readonly #navGen = new Map<number, number>()
  readonly #owners = new Map<number, string>()
  readonly #accounts = new Map<number, TabAccount>()
  /** Explicit visual order of tab IDs: pinned -> agent groups -> normal. */
  #order: number[] = []
  readonly #pinned = new Set<number>()
  readonly #audible = new Set<number>()
  readonly #sessions = new WeakSet<Session>()
  readonly #privateHolds = new Map<number, Session>()
  readonly #tabCleanups = new Map<number, (() => void)[]>()
  readonly #markPrivateSession: (own: Session) => void
  readonly #retainPrivateSession: (own: Session) => number
  readonly #releasePrivateSession: (own: Session) => boolean
  readonly #isPrivateSession: (own: Session) => boolean
  readonly #privateSessionCount: (own: Session) => number
  readonly #lastSeen = new Map<string, number>()
  /** Where each tab is, for when its page is gone. */
  readonly #addresses = new Map<number, string>()
  /** Tabs whose page did not open yet: where they go, and the title to show meanwhile. */
  readonly #asleep = new Map<
    number,
    { url: string; title: string; isRestored: boolean; trail: Trail | null }
  >()
  readonly #closedHistory: ClosedTabHistory
  #activeId: number | null = null
  /** The tabs that the person is closing, unlike those that an agent or a page closes. */
  readonly #dismissed = new Set<number>()
  readonly #pendingWake = new Set<number>()
  /** The agent's tab that opened each of its pop-ups. */
  readonly #openers = new Map<number, number>()
  /** Blank tabs opened via `target="_blank"` mapped to their human opener until a real page commits. */
  readonly #spawnedFrom = new Map<number, number>()
  #covered = false
  #panelWidth = 0
  #topHeight = TOOLBAR_HEIGHT
  #front: WebContentsView | null = null
  /** The tab that gets the keyboard once its page is there. */
  #awaited: number | null = null
  #disposed = false
  readonly #onResize = (): void => {
    this.#layout()
  }
  readonly #onFirstFocus = (): void => {
    this.focusActive()
  }
  readonly #onChromeInput = (_event: Electron.Event, { type }: Electron.Input): void => {
    if (type === 'keyDown') this.#awaited = null
  }
  readonly icons: SiteIcons
  readonly certificates: CertificateAllowlist<Session>
  readonly siteCerts: SiteCertStore
  readonly adBlock: AdBlocker
  readonly privateAdBlock: SessionAllowlist
  /** Checks whether a normalized host is in the persistent global ad-block allowlist. */
  isAdBlockAllowlisted: (host: string) => boolean = () => false
  /** Views that stay above every page, the last one on top. */
  overlays: WebContentsView[] = []
  /** Called when input reaches a tab, from the person or from an agent. */
  onTabInput: (id: number) => void = () => undefined
  /** Called when a page opened, and again when it says another title. */
  onVisit: (id: number, url: string, title: string) => void = () => undefined
  onTitle: (id: number, url: string, title: string) => void = () => undefined
  /** Called when the person closes the last tab. */
  onLastClosed: () => void = () => undefined
  /** Called before the first page of each session. */
  onSession: (session: Session, partition: string) => void = () => undefined
  /** Called when an ephemeral private session is erased after its last tab closes. */
  onSessionEnd: (session: Session) => void = () => undefined
  /** Called when a page closed whose session keeps nothing on disk. */
  onPassingPageGone: (session: Session) => void = () => undefined
  /** Called when the page of a tab opens another tab, before that one loads anything. */
  onOpened: (id: number, openerId: number) => void = () => undefined
  /** A pop-up window that `onOpened` told of is gone. */
  onPopupClosed: (id: number) => void = () => undefined
  /** Called when a human tab (or another pop-up) opens a real pop-up window. */
  onPopup: (popup: Electron.BrowserWindow) => void = () => undefined
  /** Called when a tab's WebContents is added to the window; may return a per-tab cleanup hook. */
  onTabAdded: (
    page: WebContents,
    window: Electron.BrowserWindow,
    isActive: boolean,
  ) => (() => void) | undefined = () => undefined
  /** Called when a tab becomes the active tab. */
  onTabSelected: (page: WebContents) => void = () => undefined
  /** Called when a tab is closed and removed from the window. */
  onTabRemoved: (tabId: number, page?: WebContents) => void = () => undefined
  /** Optional async gate awaited before the first non-blank load in a session. */
  beforeFirstLoad: (session: Session) => Promise<void> | undefined = () => undefined

  constructor(
    window: Electron.BrowserWindow,
    resolve: (input: string) => string,
    onChange: () => void,
    services?: TabProfileServices,
  ) {
    this.#profileId = services?.profileId ?? DEFAULT_PROFILE_ID
    this.#resolve = resolve
    this.#window = window
    this.#onChange = onChange
    this.icons =
      services?.icons ??
      new SiteIcons(() => {
        this.#onChange()
      })
    this.certificates = services?.certificates ?? new CertificateAllowlist<Session>()
    this.siteCerts = services?.siteCerts ?? new SiteCertStore()
    this.adBlock =
      services?.adBlock ??
      new AdBlocker(() => {
        this.#refresh()
      })
    this.privateAdBlock = services?.privateAdBlock ?? new SessionAllowlist()
    this.#closedHistory = services?.closedHistory ?? new ClosedTabHistory()
    if (services) {
      this.#markPrivateSession = (own) => {
        services.markPrivateSession(own)
      }
      this.#retainPrivateSession = (own) => services.retainPrivateSession(own)
      this.#releasePrivateSession = (own) => {
        const ended = services.releasePrivateSession(own)
        if (ended) {
          this.#sessions.delete(own)
          this.onSessionEnd(own)
        }
        return ended
      }
      this.#isPrivateSession = (own) => services.isPrivateSession(own)
      this.#privateSessionCount = (own) => services.privateSessionCount(own)
    } else {
      const localPrivate = new PrivateSessionTracker()
      this.#markPrivateSession = (own) => {
        localPrivate.markPrivate(own)
      }
      this.#retainPrivateSession = (own) => localPrivate.retain(own)
      this.#releasePrivateSession = (own) => {
        if (!localPrivate.release(own)) return false
        this.#sessions.delete(own)
        this.onSessionEnd(own)
        own.clearData().catch((error: unknown) => {
          console.error('A private tab was not erased:', error)
        })
        return true
      }
      this.#isPrivateSession = (own) => localPrivate.isPrivate(own)
      this.#privateSessionCount = (own) => localPrivate.countOf(own)
    }
    window.on('resize', this.#onResize)
    // The first tab opens before the window can have the keyboard.
    window.once('focus', this.#onFirstFocus)
    // Whoever starts typing in the toolbar meanwhile keeps the keyboard.
    window.webContents.on('before-input-event', this.#onChromeInput)
  }

  get state(): TabsState {
    const tabs: TabState[] = []
    for (const id of this.#order) {
      const page = this.contentsOf(id)
      if (page) tabs.push(this.#describe(id, page))
    }
    return { tabs, activeId: this.#activeId }
  }

  get isEmpty(): boolean {
    return this.#views.size === 0
  }

  get count(): number {
    return this.#views.size
  }

  get activeId(): number | null {
    return this.#activeId
  }

  stateOf(id: number): TabState | undefined {
    const page = this.contentsOf(id)
    return page && this.#describe(id, page)
  }

  contentsOf(id: number): WebContents | undefined {
    const page: WebContents | undefined = this.#views.get(id)?.webContents
    return page && !page.isDestroyed() ? page : undefined
  }

  hasPage(id: number): boolean {
    return !this.#disposed && (this.#views.has(id) || this.#popups.has(id))
  }

  /** Whether a tab or pop-up of this window is in `own`. */
  usesSession(own: Session): boolean {
    const views = [...this.#views.values()].map(pageOfView)
    const pages = [...views, ...[...this.#popups.values()].map(({ page }) => page)]
    return pages.some((page) => page !== undefined && !page.isDestroyed() && page.session === own)
  }

  /** Whether `page` is an open tab or popup owned by this window. */
  ownsPage(page: WebContents): boolean {
    if (this.#disposed || page.isDestroyed()) return false
    return (
      this.#views.get(page.id)?.webContents === page || this.#popups.get(page.id)?.page === page
    )
  }

  windowOf(id: number): Electron.BrowserWindow | undefined {
    const popup = this.#popups.get(id)
    if (popup) return popup.window.isDestroyed() ? undefined : popup.window
    if (!this.#views.has(id)) return undefined
    return this.#window.isDestroyed() ? undefined : this.#window
  }

  idOf(page: WebContents): number | undefined {
    return this.#views.get(page.id)?.webContents === page ? page.id : undefined
  }

  /**
   * Decides whether a certificate error can be bypassed.
   * Agent tabs and pop-ups are always rejected; human tabs only pass if explicitly allowed
   * for this exact `(session, origin, fingerprint)`.
   */
  handleCertificateError(
    page: WebContents,
    url: string,
    error: string,
    certificate: RawCertificate,
    isMainFrame: boolean,
  ): boolean {
    const id = this.idOf(page)
    if (id === undefined || page.isDestroyed()) return false
    const isAgent = this.#owners.has(id)
    const parsed = URL.canParse(url) ? new URL(url) : null
    const origin = certOriginOf(url)
    const host = parsed?.host ?? url
    if (this.certificates.isAllowed(page.session, origin, certificate.fingerprint, isAgent)) {
      return true
    }
    if (isMainFrame) {
      this.#stagedCerts.set(id, {
        url,
        host,
        origin,
        error,
        fingerprint: certificate.fingerprint,
        issuer: certificate.issuerName,
        certificate: toSiteCertificate(certificate),
      })
    }
    return false
  }

  /** Whether `tabId` is an agent tab targeting an origin with an active bad-cert bypass in its session. */
  isAgentCertBlocked(tabId: number, url: string): boolean {
    if (!this.#owners.has(tabId)) return false
    const page = this.contentsOf(tabId)
    if (!page || page.isDestroyed()) return false
    const origin = certOriginOf(url)
    return origin !== '' && this.certificates.hasOrigin(page.session, origin)
  }

  /**
   * Blocks an agent tab from loading an origin whose invalid certificate was bypassed by a human
   * tab in the same session, staging a tab certificate error instead of reusing a hot TLS socket.
   */
  blockAgentCertificate(tabId: number, url: string): boolean {
    if (!this.#owners.has(tabId)) return false
    const page = this.contentsOf(tabId)
    if (!page || page.isDestroyed() || !URL.canParse(url)) return false
    const parsed = new URL(url)
    const origin = certOriginOf(url)
    if (origin === '' || !this.certificates.hasOrigin(page.session, origin)) return false
    const info = this.certificates.allowedInfo(page.session, origin)
    const error = info?.error || 'net::ERR_CERT_AUTHORITY_INVALID'
    const certificate = info?.certificate ?? null
    this.#bumpNavGen(tabId)
    this.#stagedCerts.delete(tabId)
    this.#asleep.delete(tabId)
    this.#errors.set(tabId, error)
    this.#certErrors.set(tabId, {
      url: parsed.href,
      host: parsed.host,
      origin,
      error,
      fingerprint: certificate?.fingerprint ?? '',
      issuer: certificate?.issuer ?? '',
      certificate,
    })
    this.#refresh()
    return true
  }

  /** Allows the pending invalid certificate on the active human tab's session and loads its URL. */
  allowCertificate(tabId: number): boolean {
    if (tabId !== this.#activeId) return false
    const page = this.contentsOf(tabId)
    const pending = this.#certErrors.get(tabId)
    if (!page || page.isDestroyed() || !pending || this.#owners.has(tabId)) return false
    if (
      !pending.certificate ||
      !this.certificates.allow(page.session, pending.origin, pending.fingerprint, false, {
        certificate: pending.certificate,
        error: pending.error,
        // Nor an agent's session of its own: it ends with its tabs, so Settings never lists it.
        isPrivate: this.isPrivateSession(page.session) || !page.session.isPersistent(),
      })
    ) {
      return false
    }
    this.#errors.delete(tabId)
    this.#certErrors.delete(tabId)
    this.#stagedCerts.delete(tabId)
    this.#head(tabId, pending.url)
    this.#load(page, pending.url)
    this.#awaited = tabId
    this.#refresh()
    return true
  }

  /** Connection security details for the active tab, or null when neutral or covered by settings. */
  siteInfoFor(tabId: number): SiteInfoState | null {
    if (this.#covered || tabId !== this.#activeId) return null
    const page = this.contentsOf(tabId)
    if (!page || page.isDestroyed()) return null
    const asleep = this.#asleep.get(tabId)
    const certError = this.#certErrors.get(tabId) ?? null
    const rawUrl = certError?.url ?? asleep?.url ?? page.getURL()
    const url = rawUrl === 'about:blank' ? '' : rawUrl
    const security = this.#securityOf(tabId, page, url)
    if (security === 'neutral') return null
    const parsed = URL.canParse(url) ? new URL(url) : null
    const host = certError?.host ?? parsed?.host ?? url
    if (security === 'bad-cert') {
      if (certError !== null) {
        return {
          tabId,
          host,
          security,
          certificate: certError.certificate ? { ...certError.certificate } : null,
          error: certError.error,
        }
      }
      const origin = certOriginOf(url)
      const info = origin !== '' ? this.certificates.allowedInfo(page.session, origin) : null
      return {
        tabId,
        host,
        security,
        certificate: info?.certificate ?? null,
        error: info?.error ?? null,
      }
    }
    if (security === 'secure') {
      return {
        tabId,
        host,
        security,
        certificate: parsed ? this.siteCerts.get(page.session, parsed.hostname) : null,
        error: null,
      }
    }
    return { tabId, host, security, certificate: null, error: null }
  }

  /** The exception that the active tab of the person goes by, which its site card takes back. */
  exceptionOf(tabId: number): { session: Session; origin: string } | null {
    if (this.#covered || tabId !== this.#activeId) return null
    const page = this.contentsOf(tabId)
    if (!page || page.isDestroyed() || this.#owners.has(tabId)) return null
    const asleep = this.#asleep.get(tabId)
    const url = asleep?.url ?? (page.getURL() === 'about:blank' ? '' : page.getURL())
    const origin = certOriginOf(url)
    if (origin === '' || !this.certificates.hasOrigin(page.session, origin)) return null
    return { session: page.session, origin }
  }

  /**
   * Leaves what shows one of `origins` in `own`, once its exception was taken back and its
   * connections are closed. A pop-up that shows it closes. A tab that shows it, and what cannot be
   * told free of it or is still loading, asks its address again, most after its renderer is ended:
   * nothing on the way can open after that, and the page cannot refuse. A page that fails does not
   * spare the others: it is said at the end.
   */
  leaveOrigins(own: Session, origins: ReadonlySet<string>, awaitedTabId?: number): void {
    if (this.#disposed) return
    const failures: unknown[] = []
    const attempt = (act: () => void): void => {
      try {
        act()
      } catch (error) {
        failures.push(error)
      }
    }
    // Those to ask again, and whether each shows the site.
    const doubted = new Map<WebContents, boolean>()
    const clear: WebContents[] = []
    const sort = (page: WebContents, screen: 'shows' | 'clear' | 'unknown'): void => {
      if (screen === 'clear' && !page.isLoading() && !page.isCrashed()) clear.push(page)
      else doubted.set(page, screen === 'shows')
    }
    for (const { window, page } of [...this.#popups.values()]) {
      attempt(() => {
        if (page.isDestroyed() || page.session !== own) return
        const url = page.getURL()
        const screen = onScreenOf(page, origins, true)
        // Destroyed, not closed: a page may refuse to be closed. One that waits for its first page
        // has no address to ask for again, and nothing to lose.
        if (screen === 'shows' || origins.has(certOriginOf(url)) || (!url && page.isLoading())) {
          window.destroy()
        } else if (url) sort(page, screen)
      })
    }
    for (const [id, view] of this.#views) {
      attempt(() => {
        const page = pageOfView(view)
        if (!page || page.isDestroyed() || page.session !== own) return
        const asleep = this.#asleep.get(id)
        // Brought back and never opened.
        if (asleep?.isRestored && !page.isLoading()) return
        const isOfSite = origins.has(certOriginOf(asleep?.url ?? page.getURL()))
        sort(page, isOfSite ? 'shows' : onScreenOf(page, origins))
      })
    }
    attempt(() => {
      // A renderer is ended with all its pages: one that is clear spares it, unless a page in it
      // shows the site, or has a `#`, which loaded over itself asks the server for nothing.
      const spared = new Set(clear.map((page) => page.getOSProcessId()))
      const ended = new Set(
        [...doubted]
          .filter(([page, shows]) => {
            return shows || page.getURL().includes('#') || !spared.has(page.getOSProcessId())
          })
          // 0 is a page with no renderer.
          .flatMap(([page]) => page.getOSProcessId() || []),
      )
      for (const page of [...clear, ...doubted.keys()]) {
        const isEnded = ended.has(page.getOSProcessId())
        if (!isEnded && !doubted.has(page)) continue
        attempt(() => {
          this.#ended.add(page.id)
          this.#leave(page, origins, isEnded)
          if (page.id === awaitedTabId) this.#awaited = page.id
        })
      }
      // Once each is waited for.
      for (const pid of ended) endRenderer(pid)
    })
    this.#refresh()
    if (failures.length > 0) {
      throw new AggregateError(failures, 'Pages of a removed exception may still be open')
    }
  }

  /**
   * Asks again for what `page`, a tab or a pop-up, has; with `isEnded`, once its renderer is gone. A
   * load asked for before that is lost with it. The event that says so may come late or never: the
   * time limit asks then, and a late event asks once more.
   */
  #leave(page: WebContents, origins: ReadonlySet<string>, isEnded: boolean): void {
    const ask = (): void => {
      if (page.isDestroyed()) return
      if (this.#views.get(page.id)?.webContents === page) this.#askAgain(page, origins)
      else {
        const url = page.getURL()
        page.loadURL(isWebUrl(url) ? url : 'about:blank').catch(() => {
          // The pop-up shows why by itself.
        })
      }
    }
    if (!isEnded) {
      ask()
      return
    }
    const gone = (): void => {
      clearTimeout(late)
      // Not from inside the event.
      setImmediate(ask)
    }
    const late = setTimeout(ask, RENDERER_GONE_LIMIT)
    page.once('render-process-gone', gone)
    page.once('did-navigate', () => {
      page.off('render-process-gone', gone)
    })
  }

  /** Asks again for what the tab of `page` had, unless that is of `origins` and kept from it. */
  #askAgain(page: WebContents, origins: ReadonlySet<string>): void {
    const id = page.id
    const url = this.#asleep.get(id)?.url ?? page.getURL()
    this.#errors.delete(id)
    this.#certErrors.delete(id)
    this.#stagedCerts.delete(id)
    // An agent's tab is not sent to a site that is kept from it. Nor is a `blob:` of the site
    // asked for again: no server has it.
    const isDropped = origins.has(certOriginOf(url)) && (this.#owners.has(id) || !isWebUrl(url))
    const next = isDropped || url === '' ? 'about:blank' : url
    this.#head(id, next)
    // With a `#` the load adds an entry for the same address to the history: the old one goes.
    const { navigationHistory } = page
    const before = navigationHistory.getActiveIndex()
    page.once('did-navigate', () => {
      const added = navigationHistory.getActiveIndex() === before + 1
      if (added && navigationHistory.getAllEntries()[before]?.url === next) {
        navigationHistory.removeEntryAtIndex(before)
      }
    })
    this.#load(page, next)
    this.#refresh()
  }

  /** Leaves a certificate error screen, returning to the previous safe page or a blank tab. */
  leaveInsecure(tabId: number): void {
    if (tabId !== this.#activeId) return
    const page = this.contentsOf(tabId)
    const pending = this.#certErrors.get(tabId)
    if (!page || !pending) return
    const current = page.getURL()
    const hasPreviousPage =
      current !== '' &&
      current !== 'about:blank' &&
      !current.startsWith('chrome-error://') &&
      !sameOrigin(current, pending.url)
    if (hasPreviousPage) {
      this.#bumpNavGen(tabId)
      this.#errors.delete(tabId)
      this.#certErrors.delete(tabId)
      this.#stagedCerts.delete(tabId)
      this.#asleep.delete(tabId)
      this.#refresh()
      return
    }
    if (page.navigationHistory.canGoBack()) {
      const backEntry =
        page.navigationHistory.getAllEntries()[page.navigationHistory.getActiveIndex() - 1]
      if (
        backEntry?.url &&
        !backEntry.url.startsWith('chrome-error://') &&
        !sameOrigin(backEntry.url, pending.url)
      ) {
        if (backEntry.url === 'about:blank') {
          this.#head(tabId, 'about:blank')
          this.#awaited = tabId
        } else {
          this.#bumpNavGen(tabId)
          this.#asleep.delete(tabId)
          this.#errors.delete(tabId)
          this.#certErrors.delete(tabId)
          this.#stagedCerts.delete(tabId)
        }
        page.navigationHistory.goBack()
        this.#refresh()
        return
      }
    }
    this.#bumpNavGen(tabId)
    if (!isBlank(page)) {
      this.#asleep.set(tabId, { url: 'about:blank', title: '', isRestored: false, trail: null })
    } else {
      this.#asleep.delete(tabId)
    }
    this.#errors.delete(tabId)
    this.#certErrors.delete(tabId)
    this.#stagedCerts.delete(tabId)
    if (!isBlank(page)) {
      this.#load(page, 'about:blank')
      this.#awaited = tabId
    }
    this.#refresh()
    this.focusActive()
  }

  /** Where the page is inside the window, while the person has it in front of them. */
  placeOf(id: number): Rectangle | null {
    const popup = this.#popups.get(id)
    if (popup) {
      if (popup.window.isDestroyed() || popup.page.isDestroyed()) return null
      const [width = 0, height = 0] = popup.window.getContentSize()
      return width > 0 && height > 0 ? { x: 0, y: 0, width, height } : null
    }
    return this.isOnScreen(id) ? (this.#front?.getBounds() ?? null) : null
  }

  /** The page the person has in front of them. */
  get onScreen(): WebContents | undefined {
    const page: WebContents | undefined = this.#front?.webContents
    return page && !page.isDestroyed() ? page : undefined
  }

  /** Whether this is the page the person has in front of them. */
  isOnScreen(id: number): boolean {
    return this.#front !== null && this.#front === this.#views.get(id)
  }

  ownerOf(id: number): string | undefined {
    return this.#owners.get(id)
  }

  ownedBy(agentId: string): number[] {
    return [...this.#owners].filter(([, owner]) => owner === agentId).map(([id]) => id)
  }

  /** Opens a tab for an agent, without changing the one the person is looking at. */
  async openFor(agentId: string, account?: TabAccount): Promise<number> {
    if (this.#disposed || this.#window.isDestroyed()) {
      throw new Error('Cannot open tab on a disposed window')
    }
    const view = this.#viewFor(AGENT_PREFERENCES, account)
    const id = this.#add(view, { owner: agentId, account })
    if (!this.#views.has(id)) throw new Error('Window is closed.')
    const page = pageOfView(view)
    if (!page || page.isDestroyed()) throw new Error('Window is closed.')
    const wait = this.beforeFirstLoad(page.session)
    if (wait) await wait
    if (this.#isDisposed() || this.#window.isDestroyed()) {
      throw new Error('Window closed before the tab could load')
    }
    // Until something loads there is no page to drive.
    await this.contentsOf(id)?.loadURL('about:blank')
    return id
  }

  close(id: number): void {
    this.contentsOf(id)?.close()
  }

  /**
   * Closes an empty tab spawned by `target="_blank"` when it immediately starts a download,
   * restoring focus cleanly to the opener tab without losing its state.
   */
  closeBlankDownloadTab(pageId: number): boolean {
    const openerId = this.#spawnedFrom.get(pageId)
    if (openerId === undefined) return false
    const page = this.#canCloseBlankDownloadTab(pageId, openerId)
    if (!page) return false
    this.#spawnedFrom.delete(pageId)
    if (this.#activeId === pageId) {
      if (this.#covered) this.#activeId = openerId
      else this.#select(openerId)
    }
    setImmediate(() => {
      if (!this.#canCloseBlankDownloadTab(pageId, openerId, page)) return
      this.close(pageId)
    })
    return true
  }

  #canCloseBlankDownloadTab(
    pageId: number,
    openerId: number,
    expectedPage?: WebContents,
  ): WebContents | null {
    if (this.#window.isDestroyed()) return null
    if (!this.#views.has(pageId) || !this.#views.has(openerId)) return null
    if (this.#views.size <= 1) return null
    if (this.#errors.has(pageId) || this.#certErrors.has(pageId)) return null
    if (this.#pinned.has(pageId) || this.#owners.has(pageId)) return null
    const account = this.#accounts.get(pageId)
    if (account?.isPrivate) {
      const held = this.#privateHolds.get(pageId)
      if (!held || this.#privateSessionCount(held) <= 1) return null
    }
    const page = this.contentsOf(pageId)
    if (!page || page.isDestroyed()) return null
    if (expectedPage !== undefined && page !== expectedPage) return null
    if (!isBlank(page) || page.navigationHistory.canGoBack()) return null
    return page
  }

  #dismiss(id: number): void {
    this.#dismissed.add(id)
    this.close(id)
  }

  /** Whether this is the last page of its agent that the person had in front of them. */
  isLastSeen(id: number): boolean {
    return this.#lastSeen.get(this.#owners.get(id) ?? '') === id
  }

  /** An agent's tab becomes an ordinary tab of the person. */
  release(id: number): void {
    const view = this.#views.get(id)
    if (!view || !this.#owners.delete(id)) return
    view.setBorderRadius(0)
    const page = this.contentsOf(id)
    if (page) page.setBackgroundThrottling(true)
    this.#normalizeOrder()
    this.#refresh()
  }

  isPinned(id: number): boolean {
    return this.#pinned.has(id)
  }

  /** Pins or unpins a human tab; agent tabs are never pinned. */
  setPinned(id: number, pinned?: boolean): void {
    if (!isOptionalBoolean(pinned)) return
    if (!this.#views.has(id) || this.#owners.has(id)) return
    const next = pinned ?? !this.#pinned.has(id)
    if (next === this.#pinned.has(id)) return
    this.#order = placePinnedTabIds(this.#order, this.#orderMap(), id, next)
    if (next) this.#pinned.add(id)
    else this.#pinned.delete(id)
    this.#refresh()
  }

  /** Mutes or unmutes a tab's audio output. */
  setMuted(id: number, muted?: boolean): void {
    if (!isOptionalBoolean(muted)) return
    const page = this.contentsOf(id)
    if (!page || page.isDestroyed()) return
    const next = muted ?? !page.isAudioMuted()
    page.setAudioMuted(next)
    this.#refresh()
  }

  /** Moves a tab before or after another tab within the same zone. */
  moveTab(id: number, targetId: number, position: DropPosition): void {
    if (!isDropPosition(position)) return
    const next = reorderTabIds(this.#order, this.#orderMap(), id, targetId, position)
    if (
      next.length === this.#order.length &&
      next.every((item, index) => item === this.#order[index])
    ) {
      return
    }
    this.#order = next
    this.#refresh()
  }

  /** Opens a new normal tab at the same address and session next to the source tab. */
  duplicateTab(id: number): boolean {
    const page = this.contentsOf(id)
    if (!page || page.isDestroyed()) return false
    const asleep = this.#asleep.get(id)
    const certError = this.#certErrors.get(id)
    const rawUrl = certError?.url ?? asleep?.url ?? page.getURL()
    const url = isWebUrl(rawUrl) ? rawUrl : 'about:blank'
    const account = this.#accounts.get(id)
    const newId = this.#add(this.#viewFor(PAGE_PREFERENCES, account), { account, afterId: id })
    if (!this.#views.has(newId)) return false
    const newPage = this.contentsOf(newId)
    if (newPage && url === 'about:blank') this.#load(newPage, url)
    else this.#head(newId, url)
    this.#select(newId)
    return true
  }

  /** Other tabs that "Close other tabs" may close: unpinned human tabs, never pinned or agent tabs. */
  closableOtherTabs(id: number): number[] {
    if (!this.#views.has(id)) return []
    return this.#order.filter(
      (other) => other !== id && !this.#pinned.has(other) && !this.#owners.has(other),
    )
  }

  /** Closes all other unpinned human tabs, keeping `id`, pinned tabs and agent-owned tabs open. */
  closeOtherTabs(id: number): void {
    const targets = this.closableOtherTabs(id)
    if (targets.length === 0) return
    if (this.#activeId !== null && targets.includes(this.#activeId)) {
      if (this.#covered) this.#activeId = id
      else this.#select(id)
    }
    for (const other of targets) this.#dismiss(other)
  }

  setPanelWidth(width: number): void {
    this.#panelWidth = width
    this.#layout()
  }

  setTopHeight(height: number): void {
    if (!Number.isFinite(height) || height < 0 || height === this.#topHeight) return
    this.#topHeight = height
    this.#layout()
  }

  isPrivate(id: number): boolean {
    return (this.#accounts.get(id) ?? this.#popups.get(id)?.account)?.isPrivate === true
  }

  isPrivateSession(own: Session): boolean {
    return this.#isPrivateSession(own)
  }

  openerOf(id: number): number | undefined {
    return this.#openers.get(id)
  }

  accountOf(id: number): TabAccount | undefined {
    return this.#accounts.get(id)
  }

  /** The person's tabs, to bring back at the next start. Those of agents end with their work. */
  get session(): SavedSession {
    const kept = this.state.tabs.filter(
      ({ id, url, agentId }) =>
        agentId === null && keptAddress(url) !== null && !this.#accounts.get(id)?.isTemporary,
    )
    return {
      tabs: kept.map(({ id, url, title, pinned }) => ({
        url,
        title,
        icon: this.icons.keptOf(id),
        accountId: this.#accounts.get(id)?.id ?? null,
        ...(pinned ? { pinned: true } : {}),
        ...this.#trailOf(id),
      })),
      active: Math.max(
        0,
        kept.findIndex(({ id }) => id === this.#activeId),
      ),
    }
  }

  /** Brings the tabs back. Each page opens when the person goes to it, so many cost nothing. */
  restore({ tabs, active }: SavedSession): void {
    if (this.#disposed || this.#window.isDestroyed()) return
    const ids = tabs.map(({ url, title, icon, accountId, pinned, back, forward }) => {
      // Names are in the encrypted file, which opens later.
      const account =
        accountId === null ? undefined : { id: accountId, name: texts().common.account }
      const id = this.#add(this.#viewFor(PAGE_PREFERENCES, account), {
        account,
        pinned: pinned === true,
      })
      this.#asleep.set(id, { url, title, isRestored: true, trail: { back, forward } })
      this.#addresses.set(id, url)
      this.icons.restore(id, url, icon)
      return id
    })
    const first = ids[active] ?? ids[0]
    if (first !== undefined) this.#select(first)
  }

  /** Says the names of the accounts of the tabs that were brought back. */
  nameAccounts(accounts: readonly TabAccount[]): void {
    for (const [id, { id: accountId }] of this.#accounts) {
      const account = accounts.find((one) => one.id === accountId)
      if (account) this.#accounts.set(id, { id: accountId, name: account.name })
    }
    this.#onChange()
  }

  /** Closes what is open as that account, which no longer exists. */
  closeAccount(accountId: string): void {
    this.#closedHistory.removeAccount(accountId)
    for (const [id, account] of this.#accounts) if (account.id === accountId) this.close(id)
    for (const { page, account } of this.#popups.values()) {
      if (account?.id === accountId && !page.isDestroyed()) page.close()
    }
  }

  /** Forgets where the tabs have been, or only one page of it. Each stays where it is. */
  forgetPast(url?: string): void {
    const isGone = (page: { url: string }): boolean => url === undefined || page.url === url
    this.#closedHistory.forgetUrl(url)
    for (const { trail } of this.#asleep.values()) {
      if (!trail) continue
      trail.back = trail.back.filter((page) => !isGone(page))
      trail.forward = trail.forward.filter((page) => !isGone(page))
    }
    for (const id of this.#views.keys()) {
      const page = this.contentsOf(id)
      if (!page) continue
      const { navigationHistory } = page
      const entries = navigationHistory.getAllEntries()
      // From the end, so that the places of the others do not change.
      for (let index = entries.length - 1; index >= 0; index--) {
        const entry = entries[index]
        if (entry && isGone(entry) && index !== navigationHistory.getActiveIndex()) {
          navigationHistory.removeEntryAtIndex(index)
        }
      }
    }
    this.#refresh()
  }

  #trailOf(id: number): Trail {
    const trail = this.#asleep.get(id)?.trail
    if (trail) return trail
    const history = this.contentsOf(id)?.navigationHistory
    if (!history) return { back: [], forward: [] }
    // What Chromium also keeps of each page has what was typed in its forms: that stays out.
    const pages = history.getAllEntries().map(({ url, title }) => ({ url, title }))
    const now = history.getActiveIndex()
    return { back: pages.slice(0, Math.max(0, now)), forward: pages.slice(now + 1) }
  }

  #ensureSession(own: Session, partition: string, isPrivate: boolean): void {
    if (isPrivate) this.#markPrivateSession(own)
    if (!this.#sessions.has(own)) {
      this.#sessions.add(own)
      this.onSession(own, partition)
    }
  }

  /** Electron keeps on disk only what starts with `persist:`. */
  #partitionFor(account: TabAccount | undefined): string {
    if (!account) return partitionOfProfile(this.#profileId)
    return account.isTemporary
      ? `apart-${account.id}`
      : partitionOfAccount(this.#profileId, account.id)
  }

  #viewFor(preferences: typeof PAGE_PREFERENCES, account?: TabAccount): WebContentsView {
    const partition = this.#partitionFor(account)
    const own = session.fromPartition(partition)
    this.#ensureSession(own, partition, account?.isPrivate === true)
    return new WebContentsView({ webPreferences: { ...preferences, partition } })
  }

  open(url = 'about:blank', account?: TabAccount, openerId?: number): number {
    if (this.#disposed || this.#window.isDestroyed()) return -1
    const id = this.#add(this.#viewFor(PAGE_PREFERENCES, account), { account })
    if (!this.#views.has(id)) return -1
    if (openerId !== undefined && this.#views.has(openerId)) {
      this.#spawnedFrom.set(id, openerId)
    }
    const page = this.contentsOf(id)
    if (page && url === 'about:blank') this.#load(page, url)
    else {
      this.#head(id, url)
    }
    this.#select(id)
    return id
  }

  /** Opens a tab in the specified profile/account session for an extension API call. */
  openInPartition(url: string, account: TabAccount | undefined, activate: boolean): WebContents {
    if (this.#disposed || this.#window.isDestroyed()) throw new Error('Window is closed.')
    const view = this.#viewFor(PAGE_PREFERENCES, account)
    const id = this.#add(view, { account })
    if (!this.#views.has(id)) throw new Error('Window is closed.')
    const page = pageOfView(view)
    if (!page || page.isDestroyed()) throw new Error('Window is closed.')
    if (url === 'about:blank') this.#load(page, url)
    else {
      this.#head(id, url)
      if (!activate) this.#wake(id)
    }
    if (activate) this.#select(id)
    return page
  }

  #bumpNavGen(id: number): void {
    this.#navGen.set(id, (this.#navGen.get(id) ?? 0) + 1)
  }

  /** From now on the tab says where it is going, not where it was. */
  #head(id: number, url: string): void {
    this.#bumpNavGen(id)
    this.#pendingWake.delete(id)
    if (url === 'about:blank') {
      this.#asleep.set(id, { url: 'about:blank', title: '', isRestored: false, trail: null })
      this.#errors.delete(id)
      this.#certErrors.delete(id)
      this.#stagedCerts.delete(id)
      return
    }
    const title = (URL.canParse(url) && new URL(url).host) || url
    this.#asleep.set(id, { url, title, isRestored: false, trail: null })
  }

  #securityOf(id: number, page: WebContents, url: string): PageSecurity {
    if (this.#certErrors.has(id)) return 'bad-cert'
    if (this.#errors.has(id) || this.#ended.has(id)) return 'neutral'
    if (!page.isDestroyed()) {
      const origin = certOriginOf(url)
      if (origin !== '' && this.certificates.hasOrigin(page.session, origin)) return 'bad-cert'
    }
    return securityOf(url)
  }

  #describe(id: number, page: WebContents): TabState {
    const asleep = this.#asleep.get(id)
    const certError = this.#certErrors.get(id) ?? null
    const fallbackTitle = this.isPrivate(id) ? texts().common.privateTab : texts().common.newTab
    const rawUrl = certError?.url ?? asleep?.url ?? page.getURL()
    const url = rawUrl === 'about:blank' ? '' : rawUrl
    const siteHost = siteHostOf(url)
    const adBlockPaused =
      siteHost !== null &&
      !isLocalHost(siteHost) &&
      (this.isPrivate(id)
        ? !page.isDestroyed() && this.privateAdBlock.has(page.session, siteHost)
        : this.isAdBlockAllowlisted(siteHost))
    return {
      id,
      title:
        certError?.host ??
        (asleep
          ? asleep.title || fallbackTitle
          : page.getTitle().replace(/^about:blank$/, '') || fallbackTitle),
      url,
      loading: page.isLoading(),
      canGoBack: certError !== null || page.navigationHistory.canGoBack(),
      canGoForward: page.navigationHistory.canGoForward(),
      error: this.#errors.get(id) ?? null,
      security: this.#securityOf(id, page, url),
      certificateError:
        certError === null
          ? null
          : {
              host: certError.host,
              url: certError.url,
              error: certError.error,
              issuer: certError.issuer,
            },
      agentId: this.#owners.get(id) ?? null,
      account: this.isPrivate(id) ? null : (this.#accounts.get(id)?.name ?? null),
      isPrivate: this.isPrivate(id),
      icon: this.icons.versionOf(id),
      blocked: this.adBlock.countOf(id),
      adBlockPaused,
      pinned: this.#pinned.has(id),
      audible: this.#audible.has(id),
      muted: !page.isDestroyed() && page.isAudioMuted(),
      zoomPercent: !page.isDestroyed() ? zoomPercentOf(page.getZoomFactor()) : 100,
    }
  }

  #orderMap(): Map<number, TabOrderItem> {
    const map = new Map<number, TabOrderItem>()
    for (const id of this.#views.keys()) {
      map.set(id, {
        id,
        agentId: this.#owners.get(id) ?? null,
        pinned: this.#pinned.has(id),
      })
    }
    return map
  }

  #normalizeOrder(): void {
    const byId = this.#orderMap()
    const ordered: TabOrderItem[] = []
    const seen = new Set<number>()
    for (const id of this.#order) {
      const item = byId.get(id)
      if (item && !seen.has(id)) {
        seen.add(id)
        ordered.push(item)
      }
    }
    for (const [id, item] of byId) {
      if (!seen.has(id)) ordered.push(item)
    }
    this.#order = sortTabsByZone(ordered).map(({ id }) => id)
  }

  #insertInOrder(id: number, afterId?: number): void {
    const byId = this.#orderMap()
    const item = byId.get(id)
    if (!item) return
    if (afterId !== undefined && tabZoneOf(item) === 'normal') {
      const source = byId.get(afterId)
      if (source && tabZoneOf(source) === 'normal') {
        const index = this.#order.indexOf(afterId)
        if (index !== -1) {
          this.#order = [...this.#order.slice(0, index + 1), id, ...this.#order.slice(index + 1)]
          this.#normalizeOrder()
          return
        }
      } else if (source) {
        const firstNormal = this.#order.findIndex((other) => {
          const entry = byId.get(other)
          return entry !== undefined && tabZoneOf(entry) === 'normal'
        })
        if (firstNormal !== -1) {
          this.#order = [
            ...this.#order.slice(0, firstNormal),
            id,
            ...this.#order.slice(firstNormal),
          ]
          this.#normalizeOrder()
          return
        }
      }
    }
    this.#order = [...this.#order, id]
    this.#normalizeOrder()
  }

  #cleanupTab(id: number): void {
    const cleanups = this.#tabCleanups.get(id)
    if (!cleanups) return
    this.#tabCleanups.delete(id)
    for (let index = cleanups.length - 1; index >= 0; index--) {
      cleanups[index]?.()
    }
  }

  #wireTab(id: number, page: WebContents, account: TabAccount | undefined): void {
    this.#cleanupTab(id)
    const cleanups: (() => void)[] = []
    this.#tabCleanups.set(id, cleanups)

    // Every tab: a person's click also says that what follows in a tab is not an agent's doing.
    const touched = (): void => {
      this.onTabInput(id)
    }
    const onMouse = (_event: Electron.Event, { type }: Electron.MouseInputEvent): void => {
      if (type === 'mouseDown') touched()
    }
    page.on('before-mouse-event', onMouse)
    page.on('before-input-event', touched)
    cleanups.push(() => {
      if (page.isDestroyed()) return
      page.off('before-mouse-event', onMouse)
      page.off('before-input-event', touched)
    })

    const changed = (): void => {
      if (page.isDestroyed() || this.contentsOf(id) !== page) return
      this.#refresh()
    }
    const onTitleUpdated = (_event: Electron.Event, title: string): void => {
      if (page.isDestroyed() || this.contentsOf(id) !== page) return
      this.onTitle(id, page.getURL(), title)
      changed()
    }
    const onWillNavigate = (
      event: Electron.Event<Electron.WebContentsWillNavigateEventParams>,
    ): void => {
      if (!this.isAgentCertBlocked(id, event.url)) return
      event.preventDefault()
      if (event.isMainFrame) this.blockAgentCertificate(id, event.url)
    }
    const onWillRedirect = (
      event: Electron.Event<Electron.WebContentsWillRedirectEventParams>,
    ): void => {
      if (!this.isAgentCertBlocked(id, event.url)) return
      event.preventDefault()
      if (event.isMainFrame) this.blockAgentCertificate(id, event.url)
    }
    const onDidStartNavigation = ({
      url,
      isMainFrame,
      isSameDocument,
    }: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>): void => {
      if (page.isDestroyed() || this.contentsOf(id) !== page) return
      if (isMainFrame && !isSameDocument) {
        if (url === 'about:blank') return
        this.#bumpNavGen(id)
        this.#errors.delete(id)
        this.#certErrors.delete(id)
        const staged = this.#stagedCerts.get(id)
        if (staged !== undefined && !sameUrl(staged.url, url)) this.#stagedCerts.delete(id)
      }
    }
    const onDidFailLoad = (
      _event: Electron.Event,
      code: number,
      description: string,
      validatedURL: string,
      isMainFrame: boolean,
    ): void => {
      if (!isMainFrame || page.isDestroyed() || this.contentsOf(id) !== page) return
      const existingCert = this.#certErrors.get(id)
      if (existingCert !== undefined && sameOrigin(existingCert.url, validatedURL)) return
      const staged = this.#stagedCerts.get(id)
      const matchedStaged =
        staged !== undefined &&
        sameOrigin(staged.url, validatedURL) &&
        (isCertificateErrorCode(code) || sameUrl(staged.url, validatedURL))
          ? staged
          : null
      const isCertFailure = matchedStaged !== null || isCertificateErrorCode(code)
      if (code === ERR_ABORTED && !isCertFailure) return
      this.#ended.delete(id)
      this.#stagedCerts.delete(id)
      const reason = matchedStaged?.error || description || texts().page.errorCode(code)
      this.#errors.set(id, reason)
      if (matchedStaged !== null) {
        this.#certErrors.set(id, matchedStaged)
      } else if (isCertificateErrorCode(code)) {
        const parsed = URL.canParse(validatedURL) ? new URL(validatedURL) : null
        this.#certErrors.set(id, {
          host: parsed?.host ?? validatedURL,
          url: validatedURL,
          origin: certOriginOf(validatedURL),
          error: reason,
          issuer: '',
          fingerprint: '',
          certificate: null,
        })
      } else {
        this.#certErrors.delete(id)
      }
      changed()
    }
    const onRenderProcessGone = (
      _event: Electron.Event,
      { reason }: Electron.RenderProcessGoneDetails,
    ): void => {
      if (reason === 'clean-exit' || this.contentsOf(id) !== page) return
      // Ended by the browser itself, which already asked for the page again.
      if (reason === 'killed' && this.#ended.has(id)) return
      this.#ended.delete(id)
      this.#audible.delete(id)
      this.#certErrors.delete(id)
      this.#stagedCerts.delete(id)
      this.#errors.set(id, texts().page.crashed(reason))
      changed()
    }
    const onAudioStateChanged = (): void => {
      if (page.isDestroyed() || this.contentsOf(id) !== page) return
      if (page.isCurrentlyAudible()) this.#audible.add(id)
      else this.#audible.delete(id)
      changed()
    }
    const onDidStopLoading = (): void => {
      if (page.isDestroyed() || this.contentsOf(id) !== page) return
      // Nothing opened and nothing failed: it was a download, or the person stopped it.
      const isOver = !page.isLoading() && !this.#errors.has(id)
      if (isOver && this.#asleep.get(id)?.isRestored === false) this.#asleep.delete(id)
      changed()
    }
    const onDidNavigate = (_event: Electron.Event, url: string, status: number): void => {
      if (page.isDestroyed() || this.contentsOf(id) !== page) return
      this.#ended.delete(id)
      // An empty tab opens a blank page of its own, maybe after the person typed an address.
      if (url !== 'about:blank') {
        this.#spawnedFrom.delete(id)
        const staged = this.#stagedCerts.get(id)
        const pendingOtherCert = staged !== undefined && !sameOrigin(staged.url, url)
        this.#asleep.delete(id)
        this.#errors.delete(id)
        this.#certErrors.delete(id)
        if (!pendingOtherCert) this.#stagedCerts.delete(id)
      } else if (this.#asleep.get(id)?.url === 'about:blank') {
        this.#asleep.delete(id)
      }
      this.#addresses.set(id, url)
      this.adBlock.reset(id)
      // An address that does not exist is not worth suggesting later.
      if (status < 400) this.onVisit(id, url, '')
      changed()
      if (this.#awaited === id && id === this.#activeId) this.focusActive()
    }
    const onDidNavigateInPage = (
      _event: Electron.Event,
      url: string,
      isMainFrame: boolean,
    ): void => {
      if (page.isDestroyed() || this.contentsOf(id) !== page) return
      if (isMainFrame) {
        this.#addresses.set(id, url)
        this.onVisit(id, url, page.getTitle())
      }
      changed()
    }
    const own = page.session
    const onDestroyed = (): void => {
      this.#forget(id, page)
      if (!own.isPersistent()) this.onPassingPageGone(own)
    }
    // A page may ask the person to stay, but not while it is asked again.
    const onWillPreventUnload = (event: Electron.Event): void => {
      if (this.#ended.has(id)) event.preventDefault()
    }

    page.on('page-title-updated', onTitleUpdated)
    page.on('did-start-loading', changed)
    page.on('will-navigate', onWillNavigate)
    page.on('will-redirect', onWillRedirect)
    page.on('did-start-navigation', onDidStartNavigation)
    page.on('did-fail-load', onDidFailLoad)
    page.on('render-process-gone', onRenderProcessGone)
    page.on('audio-state-changed', onAudioStateChanged)
    page.on('zoom-changed', changed)
    page.on('did-stop-loading', onDidStopLoading)
    page.on('did-navigate', onDidNavigate)
    page.on('did-navigate-in-page', onDidNavigateInPage)
    page.on('destroyed', onDestroyed)
    page.on('will-prevent-unload', onWillPreventUnload)
    cleanups.push(() => {
      if (page.isDestroyed()) return
      page.off('page-title-updated', onTitleUpdated)
      page.off('did-start-loading', changed)
      page.off('will-navigate', onWillNavigate)
      page.off('will-redirect', onWillRedirect)
      page.off('did-start-navigation', onDidStartNavigation)
      page.off('did-fail-load', onDidFailLoad)
      page.off('render-process-gone', onRenderProcessGone)
      page.off('audio-state-changed', onAudioStateChanged)
      page.off('zoom-changed', changed)
      page.off('did-stop-loading', onDidStopLoading)
      page.off('did-navigate', onDidNavigate)
      page.off('did-navigate-in-page', onDidNavigateInPage)
      page.off('destroyed', onDestroyed)
      page.off('will-prevent-unload', onWillPreventUnload)
    })

    cleanups.push(this.icons.watch(id, page))
    cleanups.push(
      installContextMenu(page, (link) => {
        this.open(link, account)
      }),
    )
    cleanups.push(this.#guard(page, account, id))
  }

  /**
   * Detaches a live tab from this window without destroying, closing, or reloading its
   * `WebContentsView`, preserving tab-bound prompts (`Permissions`, `LoginDesk`) and keeping
   * any private-session refcount alive until the destination window adopts it.
   */
  detachForTransfer(id: number): TransferredTab | null {
    if (this.#disposed || this.#window.isDestroyed()) return null
    const view = this.#views.get(id)
    if (!view) return null
    const page = pageOfView(view)
    if (!page || page.isDestroyed()) return null

    const sourceIndex = this.#order.indexOf(id)
    const wasActive = this.#activeId === id
    const account = this.#accounts.get(id)
    const owner = this.#owners.get(id)
    const pinned = this.#pinned.has(id)
    const asleepEntry = this.#asleep.get(id)
    const asleep = asleepEntry
      ? {
          ...asleepEntry,
          trail: asleepEntry.trail
            ? { back: [...asleepEntry.trail.back], forward: [...asleepEntry.trail.forward] }
            : null,
        }
      : undefined
    const address = this.#addresses.get(id)
    const error = this.#errors.get(id)
    const stagedCert = this.#stagedCerts.get(id)
    const certError = this.#certErrors.get(id)
    const isEnded = this.#ended.has(id)
    const navGen = this.#navGen.get(id) ?? 0
    const audible = this.#audible.has(id) || page.isCurrentlyAudible()
    const wasLastSeen = owner !== undefined && this.#lastSeen.get(owner) === id
    const isPrivate = account?.isPrivate === true
    const privateSession = this.#privateHolds.get(id) ?? null

    const humanPreferred = this.#order.filter((other) => other === id || !this.#owners.has(other))
    const idx = humanPreferred.indexOf(id)
    const neighbor = idx === -1 ? undefined : (humanPreferred[idx + 1] ?? humanPreferred[idx - 1])

    // Remove from `#views` before running cleanups so no callback can re-enter this tab.
    this.#views.delete(id)
    this.#cleanupTab(id)
    this.#window.contentView.removeChildView(view)

    this.#order = this.#order.filter((other) => other !== id)
    this.#accounts.delete(id)
    this.#owners.delete(id)
    this.#pinned.delete(id)
    this.#audible.delete(id)
    this.#addresses.delete(id)
    this.#asleep.delete(id)
    this.#pendingWake.delete(id)
    this.#dismissed.delete(id)
    this.#errors.delete(id)
    this.#certErrors.delete(id)
    this.#stagedCerts.delete(id)
    this.#ended.delete(id)
    this.#navGen.delete(id)
    this.#privateHolds.delete(id)
    if (privateSession !== null && ![...this.#privateHolds.values()].includes(privateSession)) {
      this.#sessions.delete(privateSession)
    }
    this.#spawnedFrom.delete(id)
    for (const [child, opener] of this.#spawnedFrom) {
      if (opener === id) this.#spawnedFrom.delete(child)
    }
    if (wasLastSeen) this.#lastSeen.delete(owner)
    if (this.#front === view) this.#front = null
    if (this.#awaited === id) this.#awaited = null

    if (wasActive) {
      const fallback = neighbor ?? this.#order.at(-1) ?? null
      this.#activeId = fallback
      if (fallback !== null) {
        const selected = this.contentsOf(fallback)
        if (selected) this.onTabSelected(selected)
        this.#wake(fallback)
      }
    }

    if (!this.isEmpty) this.#refresh()

    let holdReleased = false
    const releasePrivateHold = (): void => {
      if (holdReleased || privateSession === null) return
      holdReleased = true
      this.#releasePrivateSession(privateSession)
    }

    return {
      id,
      profileId: this.#profileId,
      view,
      sourceIndex,
      wasActive,
      account,
      owner,
      pinned,
      asleep,
      address,
      error,
      stagedCert,
      certError,
      isEnded,
      navGen,
      audible,
      wasLastSeen,
      isPrivate,
      privateSession,
      releasePrivateHold,
    }
  }

  /**
   * Adopts a detached live `TransferredTab` into this window without reloading its page.
   * Retains any private session BEFORE releasing the source hold so the profile refcount
   * never dips to `0`, and rolls back cleanly on any adoption error.
   */
  adoptTransferred(tab: TransferredTab, options?: { index?: number; activate?: boolean }): boolean {
    if (this.#disposed || this.#window.isDestroyed()) return false
    if (tab.profileId !== this.#profileId) return false
    const page = pageOfView(tab.view)
    if (!page || page.isDestroyed()) return false
    if (this.#views.has(tab.id)) return false

    const prevOrder = [...this.#order]
    const prevActiveId = this.#activeId
    const prevLastSeen = tab.owner !== undefined ? this.#lastSeen.get(tab.owner) : undefined
    let retained = false
    try {
      const partition = this.#partitionFor(tab.account)
      this.#ensureSession(page.session, partition, tab.isPrivate)
      if (tab.isPrivate && tab.privateSession !== null) {
        this.#retainPrivateSession(tab.privateSession)
        retained = true
        this.#privateHolds.set(tab.id, tab.privateSession)
      }

      this.#views.set(tab.id, tab.view)
      if (tab.account) this.#accounts.set(tab.id, tab.account)
      if (tab.owner !== undefined) this.#owners.set(tab.id, tab.owner)
      else if (tab.pinned) this.#pinned.add(tab.id)
      if (tab.audible || page.isCurrentlyAudible()) this.#audible.add(tab.id)
      if (tab.address !== undefined) this.#addresses.set(tab.id, tab.address)
      if (tab.asleep !== undefined) {
        this.#asleep.set(tab.id, {
          ...tab.asleep,
          trail: tab.asleep.trail
            ? { back: [...tab.asleep.trail.back], forward: [...tab.asleep.trail.forward] }
            : null,
        })
      }
      if (tab.error !== undefined) this.#errors.set(tab.id, tab.error)
      if (tab.stagedCert !== undefined) this.#stagedCerts.set(tab.id, tab.stagedCert)
      if (tab.certError !== undefined) this.#certErrors.set(tab.id, tab.certError)
      if (tab.isEnded) this.#ended.add(tab.id)
      if (tab.navGen > 0) this.#navGen.set(tab.id, tab.navGen)
      if (tab.wasLastSeen && tab.owner !== undefined) this.#lastSeen.set(tab.owner, tab.id)

      this.#order = insertTabIdAt(this.#order, this.#orderMap(), tab.id, options?.index)
      tab.view.setBorderRadius(tab.owner !== undefined ? 8 : 0)
      this.#window.contentView.addChildView(tab.view, 0)
      this.#wireTab(tab.id, page, tab.account)

      const activate = options?.activate !== false || this.#activeId === null
      if (activate) this.#activeId = tab.id
      const addedCleanup = this.onTabAdded(page, this.#window, tab.id === this.#activeId)
      if (addedCleanup) this.#tabCleanups.get(tab.id)?.push(addedCleanup)
      if (activate) {
        this.onTabSelected(page)
        this.#wake(tab.id)
      }

      this.#refresh()
      // Committed in destination: release the source's transfer hold (`refcount: 2 -> 1`).
      tab.releasePrivateHold()
      return true
    } catch (error: unknown) {
      this.#views.delete(tab.id)
      this.#cleanupTab(tab.id)
      if (!this.#window.isDestroyed()) {
        try {
          this.#window.contentView.removeChildView(tab.view)
        } catch {
          // View may not have been inserted yet.
        }
      }
      this.#order = prevOrder
      this.#activeId = prevActiveId
      if (this.#front === tab.view) this.#front = null
      if (this.#awaited === tab.id) this.#awaited = null
      this.#pendingWake.delete(tab.id)
      this.#accounts.delete(tab.id)
      this.#owners.delete(tab.id)
      this.#pinned.delete(tab.id)
      this.#audible.delete(tab.id)
      this.#addresses.delete(tab.id)
      this.#asleep.delete(tab.id)
      this.#errors.delete(tab.id)
      this.#stagedCerts.delete(tab.id)
      this.#certErrors.delete(tab.id)
      this.#ended.delete(tab.id)
      this.#navGen.delete(tab.id)
      this.#privateHolds.delete(tab.id)
      if (tab.owner !== undefined) {
        if (prevLastSeen !== undefined) this.#lastSeen.set(tab.owner, prevLastSeen)
        else this.#lastSeen.delete(tab.owner)
      }
      if (retained && tab.privateSession !== null) {
        if (![...this.#privateHolds.values()].includes(tab.privateSession)) {
          this.#sessions.delete(tab.privateSession)
        }
        this.#releasePrivateSession(tab.privateSession)
      }
      console.error(`Could not adopt transferred tab ${tab.id}:`, error)
      return false
    }
  }

  #add(
    view: WebContentsView,
    {
      owner,
      account,
      pinned = false,
      afterId,
    }: {
      owner?: string
      account?: TabAccount | undefined
      pinned?: boolean
      afterId?: number
    },
  ): number {
    const page = view.webContents
    const id = page.id
    if (this.#disposed || this.#window.isDestroyed()) {
      if (!page.isDestroyed()) page.close()
      return id
    }
    this.#views.set(id, view)
    if (account) this.#accounts.set(id, account)
    if (account?.isPrivate) {
      this.#retainPrivateSession(page.session)
      this.#privateHolds.set(id, page.session)
    }
    if (pinned && owner === undefined) this.#pinned.add(id)
    if (owner !== undefined) this.#owners.set(id, owner)
    this.#insertInOrder(id, afterId)
    if (owner !== undefined) view.setBorderRadius(8)
    this.#window.contentView.addChildView(view, 0)
    this.#wireTab(id, page, account)
    const addedCleanup = this.onTabAdded(page, this.#window, id === this.#activeId)
    if (addedCleanup) this.#tabCleanups.get(id)?.push(addedCleanup)
    this.#refresh()
    return id
  }

  run(command: TabCommand): void {
    const page = this.#activePage()
    switch (command.type) {
      case 'new-tab': {
        // Each has its own session, so several accounts of a site fit side by side.
        const alone = { id: randomUUID(), name: '', isTemporary: true, isPrivate: true }
        const target =
          typeof command.url === 'string' ? (keptAddress(command.url) ?? undefined) : undefined
        this.open(target, command.isPrivate ? alone : undefined)
        return
      }
      case 'reopen-tab': {
        const last = this.#closedHistory.pop()
        if (last) this.open(last.url, last.account)
        return
      }
      case 'select-place':
        this.#selectAt(command.place)
        return
      case 'step-tab':
        this.#selectAt(command.step, this.#activeId)
        return
      case 'close-tab':
        this.#dismiss(command.id)
        return
      case 'close-other-tabs':
        this.closeOtherTabs(command.id)
        return
      case 'duplicate-tab':
        this.duplicateTab(command.id)
        return
      case 'pin-tab':
        this.setPinned(command.id, command.pinned)
        return
      case 'mute-tab':
        this.setMuted(command.id, command.muted)
        return
      case 'move-tab':
        this.moveTab(command.id, command.targetId, command.position)
        return
      case 'select-tab': {
        this.#select(command.id)
        return
      }
      case 'navigate': {
        if (!page) return
        this.#spawnedFrom.delete(page.id)
        const url = this.#resolve(command.input)
        if (this.blockAgentCertificate(page.id, url)) return
        this.#head(page.id, url)
        this.#load(page, url)
        this.#awaited = page.id
        this.#refresh()
        return
      }
      case 'back': {
        if (!page) return
        if (this.#certErrors.has(page.id)) {
          this.leaveInsecure(page.id)
          return
        }
        const entry =
          page.navigationHistory.getAllEntries()[page.navigationHistory.getActiveIndex() - 1]
        if (entry && this.blockAgentCertificate(page.id, entry.url)) return
        if (entry?.url === 'about:blank') {
          this.#head(page.id, 'about:blank')
          this.#refresh()
        }
        page.navigationHistory.goBack()
        return
      }
      case 'forward': {
        if (!page) return
        const entry =
          page.navigationHistory.getAllEntries()[page.navigationHistory.getActiveIndex() + 1]
        if (entry && this.blockAgentCertificate(page.id, entry.url)) return
        if (entry?.url === 'about:blank') {
          this.#head(page.id, 'about:blank')
          this.#refresh()
        }
        page.navigationHistory.goForward()
        return
      }
      case 'reload': {
        if (!page) return
        const retryUrl = this.#certErrors.get(page.id)?.url
        if (retryUrl) {
          if (this.blockAgentCertificate(page.id, retryUrl)) return
          this.#head(page.id, retryUrl)
          this.#load(page, retryUrl)
          return
        }
        if (this.blockAgentCertificate(page.id, page.getURL())) return
        if (command.fresh) page.reloadIgnoringCache()
        else page.reload()
        return
      }
      case 'print':
        return page?.print()
      case 'stop':
        return page?.stop()
      case 'devtools':
        return page?.toggleDevTools()
      case 'zoom': {
        if (!isZoomStep(command.step) || !page || page.isDestroyed()) return
        const current = page.getZoomLevel()
        const next =
          command.step === 0 ? 0 : (Number.isFinite(current) ? current : 0) + command.step * 0.5
        page.setZoomLevel(Math.min(MAX_ZOOM_LEVEL, Math.max(MIN_ZOOM_LEVEL, next)))
        this.#refresh()
        return
      }
      case 'allow-certificate':
        this.allowCertificate(command.tabId)
        return
      case 'leave-insecure':
        this.leaveInsecure(command.tabId)
        return
    }
  }

  /** Hides the page while the browser's own screens, such as settings, are open. */
  setCovered(covered: boolean): void {
    this.#covered = covered
    this.#refresh()
    if (covered) this.focusActive()
  }

  /** Gives the keyboard to the page on screen, or to the address field of an empty tab. */
  focusActive(): void {
    this.#awaited = null
    const page = this.#activePage()
    const isEmpty = !this.#covered && (!page || (isBlank(page) && !this.#asleep.has(page.id)))
    // An empty tab is there to be typed in.
    if (isEmpty) this.#window.webContents.send('focus-address')
    // Focusing a page also brings its window to the front: never over what the person is doing.
    if (!this.#window.isFocused()) return
    const target = !page || this.#covered || isEmpty ? this.#window.webContents : page
    target.focus()
  }

  closeActive(): void {
    if (this.#activeId === null || this.#pinned.has(this.#activeId)) return
    this.#dismiss(this.#activeId)
  }

  /** Reloads only the active tab without cache when it is on `host`, so an ad-block toggle applies at once. */
  reloadActiveSite(host: string): void {
    const id = this.#activeId
    if (id === null || this.#certErrors.has(id) || this.#asleep.get(id)?.isRestored) return
    const target = normalizeAdBlockHost(host)
    if (target === '') return
    const page = this.contentsOf(id)
    if (!page || page.isDestroyed()) return
    const url = this.#asleep.get(id)?.url ?? page.getURL()
    if (siteHostOf(url) !== target) return
    if (sameUrl(page.getURL(), url)) page.reloadIgnoringCache()
    else this.#load(page, url)
  }

  /** Closes all alive human pop-up windows cleanly. */
  closePopups(): void {
    for (const { window } of [...this.#popups.values()]) {
      if (!window.isDestroyed()) window.close()
    }
  }

  /** Idempotently detaches window listeners and cleans up all tabs, popups, and private sessions. */
  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    if (!this.#window.isDestroyed()) {
      this.#window.off('resize', this.#onResize)
      this.#window.off('focus', this.#onFirstFocus)
      const chrome = pageOfView(this.#window)
      if (chrome && !chrome.isDestroyed()) {
        chrome.off('before-input-event', this.#onChromeInput)
      }
    }
    const popups = [...this.#popups.values()]
    const views = [...this.#views.entries()]
    const privateHolds = [...this.#privateHolds.values()]
    const pages = [...views.map(([, view]) => pageOfView(view)), ...popups.map(({ page }) => page)]
    const passing = new Set(
      pages.flatMap((page) =>
        page && !page.isDestroyed() && !page.session.isPersistent() ? [page.session] : [],
      ),
    )
    this.#views.clear()
    for (const id of [...this.#tabCleanups.keys()]) {
      this.#cleanupTab(id)
    }
    this.#popups.clear()
    this.#errors.clear()
    this.#stagedCerts.clear()
    this.#certErrors.clear()
    this.#ended.clear()
    this.#navGen.clear()
    this.#owners.clear()
    this.#accounts.clear()
    this.#order = []
    this.#pinned.clear()
    this.#audible.clear()
    this.#lastSeen.clear()
    this.#addresses.clear()
    this.#asleep.clear()
    this.#dismissed.clear()
    this.#pendingWake.clear()
    this.#spawnedFrom.clear()
    this.#privateHolds.clear()
    this.#activeId = null
    this.#front = null
    this.#awaited = null
    for (const { window: popup } of popups) {
      if (!popup.isDestroyed()) popup.close()
      if (!popup.isDestroyed()) popup.destroy()
    }
    for (const [id, view] of views) {
      this.adBlock.forget(id)
      this.icons.forget(id)
      const page = pageOfView(view)
      this.onTabRemoved(id, page)
      if (!this.#window.isDestroyed()) this.#window.contentView.removeChildView(view)
      if (page && !page.isDestroyed()) page.close()
    }
    for (const held of privateHolds) {
      this.#releasePrivateSession(held)
    }
    for (const own of passing) this.onPassingPageGone(own)
  }

  #isDisposed(): boolean {
    return this.#disposed
  }

  #activePage(): WebContents | undefined {
    return this.#activeId === null ? undefined : this.contentsOf(this.#activeId)
  }

  #load(page: WebContents, url: string): void {
    if (this.blockAgentCertificate(page.id, url)) return
    const wait = url === 'about:blank' ? undefined : this.beforeFirstLoad(page.session)
    if (wait) {
      const gen = this.#navGen.get(page.id) ?? 0
      void wait.finally(() => {
        if (
          page.isDestroyed() ||
          this.contentsOf(page.id) !== page ||
          (this.#navGen.get(page.id) ?? 0) !== gen
        ) {
          return
        }
        if (this.blockAgentCertificate(page.id, url)) return
        page.loadURL(url).catch(() => {
          // did-fail-load already recorded why.
        })
      })
      return
    }
    page.loadURL(url).catch(() => {
      // did-fail-load already recorded why.
    })
  }

  #guard(page: WebContents, account: TabAccount | undefined, tab?: number): () => void {
    const partition = this.#partitionFor(account)
    page.setWindowOpenHandler(({ url, disposition }) => {
      if (!isWebUrl(url)) {
        return { action: 'deny' }
      }
      // Asked every time: an agent can give its tab to the person.
      const owner = tab === undefined ? undefined : this.#owners.get(tab)
      if (owner !== undefined) {
        if (tab !== undefined && this.isAgentCertBlocked(tab, url)) return { action: 'deny' }
        // An agent's popups become its tabs: they keep their opener and never open a window.
        return {
          action: 'allow',
          outlivesOpener: true,
          overrideBrowserWindowOptions: { webPreferences: { ...AGENT_PREFERENCES, partition } },
          createWindow: (options) => {
            // Electron passes the page it already made, though its types leave that out.
            const view = new WebContentsView(options)
            const child = this.#add(view, { owner, account })
            if (tab !== undefined) {
              this.#openers.set(child, tab)
              this.onOpened(child, tab)
            }
            return view.webContents
          },
        }
      }
      // Sign-in popups need their opener, so they stay real windows.
      if (disposition === 'new-window') {
        return {
          action: 'allow',
          outlivesOpener: true,
          overrideBrowserWindowOptions: {
            show: !HIDDEN,
            webPreferences: { ...PAGE_PREFERENCES, partition },
            autoHideMenuBar: true,
            // A page may ask for a window that looks like something else, or that covers the screen.
            frame: true,
            titleBarStyle: 'default',
            transparent: false,
            opacity: 1,
            fullscreen: false,
            simpleFullscreen: false,
            kiosk: false,
            alwaysOnTop: false,
            modal: false,
            skipTaskbar: false,
          },
        }
      }
      const child = this.open(url, account, url === 'about:blank' ? undefined : tab)
      if (tab !== undefined) this.onOpened(child, tab)
      return { action: 'deny' }
    })

    // Before the window asks for anything: what it downloads comes from who drove its opener.
    const onDidCreateWindow = (popup: Electron.BrowserWindow): void => {
      if (this.#disposed || this.#window.isDestroyed()) return
      const popupPage = popup.webContents
      const popupId = popupPage.id
      if (this.#views.has(popupId)) return
      this.#popups.set(popupId, { window: popup, page: popupPage, account })
      if (account?.isPrivate) {
        this.#retainPrivateSession(popupPage.session)
        this.#privateHolds.set(popupId, popupPage.session)
      }
      if (tab !== undefined) this.onOpened(popupId, tab)
      // The person's click or key in it is theirs, as in a tab.
      popupPage.on('before-mouse-event', (_event, { type }) => {
        if (type === 'mouseDown') this.onTabInput(popupId)
      })
      popupPage.on('before-input-event', () => {
        this.onTabInput(popupId)
      })
      popupPage.on('will-prevent-unload', (event) => {
        if (this.#ended.has(popupId)) event.preventDefault()
      })
      const opened = (): void => {
        this.#ended.delete(popupId)
      }
      popupPage.on('did-navigate', opened)
      popupPage.on('did-fail-load', opened)
      const own = popupPage.session
      popupPage.once('destroyed', () => {
        opened()
        this.onPopupClosed(popupId)
        this.#popups.delete(popupId)
        if (!own.isPersistent()) this.onPassingPageGone(own)
        const held = this.#privateHolds.get(popupId)
        if (held !== undefined) {
          this.#privateHolds.delete(popupId)
          this.#releasePrivateSession(held)
        }
      })
      this.#guard(popupPage, account, popupId)
      // A popup has no address bar: its title shows the real site, never the page's own words.
      const showSite = (): void => {
        if (popup.isDestroyed() || popupPage.isDestroyed()) return
        const url = popupPage.getURL()
        popup.setTitle(URL.canParse(url) ? new URL(url).origin : url)
      }
      popup.on('page-title-updated', (event) => {
        event.preventDefault()
      })
      popupPage.on('did-navigate', showSite)
      showSite()
      this.onPopup(popup)
    }
    page.on('did-create-window', onDidCreateWindow)

    return () => {
      if (page.isDestroyed()) return
      page.off('did-create-window', onDidCreateWindow)
      page.setWindowOpenHandler(() => ({ action: 'deny' }))
    }
  }

  /** Counts from the first tab, or from another one and then goes around. */
  #selectAt(place: number, from: number | null = null): void {
    const ids = this.state.tabs.map(({ id }) => id)
    if (ids.length === 0) return
    const start = from === null ? 0 : ids.indexOf(from)
    const id = ids.at(from === null ? place : (start + place) % ids.length)
    if (id !== undefined) this.#select(id)
  }

  #select(id: number): void {
    if (!this.#views.has(id)) return
    if (id !== this.#activeId) {
      this.#activeId = id
      const selected = this.contentsOf(id)
      if (selected) this.onTabSelected(selected)
      this.#refresh()
    }
    this.focusActive()
    this.#wake(id)
  }

  /** The page of a tab, opened first when it did not open yet: until then there is nothing to see. */
  async openedPage(id: number): Promise<WebContents | undefined> {
    const page = this.contentsOf(id)
    if (page && this.#asleep.has(id)) {
      const opened = new Promise<void>((resolve) => {
        const done = (): void => {
          page.off('did-navigate', done)
          page.off('did-stop-loading', done)
          page.off('destroyed', done)
          resolve()
        }
        // It may also not load, or be closed meanwhile.
        page.on('did-navigate', done)
        page.on('did-stop-loading', done)
        page.on('destroyed', done)
      })
      this.#wake(id)
      await opened
    }
    return this.contentsOf(id)
  }

  /** Opens the page of a tab that did not open yet. */
  #wake(id: number): void {
    const page = this.contentsOf(id)
    const asleep = this.#asleep.get(id)
    if (!page || !asleep || page.isLoading() || this.#pendingWake.has(id)) return
    const { url, title, trail } = asleep
    // Only a page that never opened anything can be given a past.
    asleep.trail = null
    if (trail && trail.back.length + trail.forward.length > 0) {
      const entries = [...trail.back, { url, title }, ...trail.forward]
      const wait = this.beforeFirstLoad(page.session)
      if (wait) {
        const gen = this.#navGen.get(id) ?? 0
        this.#pendingWake.add(id)
        void wait.finally(() => {
          if (
            page.isDestroyed() ||
            this.contentsOf(id) !== page ||
            (this.#navGen.get(id) ?? 0) !== gen
          ) {
            return
          }
          this.#pendingWake.delete(id)
          page.navigationHistory.restore({ entries, index: trail.back.length }).catch(() => {
            // did-fail-load already recorded why.
          })
        })
      } else {
        page.navigationHistory.restore({ entries, index: trail.back.length }).catch(() => {
          // did-fail-load already recorded why.
        })
      }
    } else this.#load(page, url)
    this.#awaited = id
  }

  #refresh(): void {
    if (this.#disposed || this.#window.isDestroyed()) return
    this.#layout()
    this.#onChange()
  }

  #forget(id: number, destroyedPage?: WebContents): void {
    const view = this.#views.get(id)
    if (this.#disposed || !view || this.#window.isDestroyed()) return
    const page = destroyedPage ?? pageOfView(view)
    const isOwn = !this.#owners.has(id)
    const isDismissed = this.#dismissed.delete(id)
    // The person goes back to a tab of theirs before one that an agent is using, following visual order.
    const ids = this.#order.filter((other) => other === id || !this.#owners.has(other))
    const index = ids.indexOf(id)
    const next = index === -1 ? undefined : (ids[index + 1] ?? ids[index - 1])
    const url = this.#addresses.get(id)
    const account = this.#accounts.get(id)
    if (
      url !== undefined &&
      isWebUrl(url) &&
      url !== 'about:blank' &&
      isOwn &&
      !account?.isPrivate
    ) {
      this.#closedHistory.push({ url, account })
    }
    this.#cleanupTab(id)
    this.#order = this.#order.filter((other) => other !== id)
    this.#openers.delete(id)
    this.#spawnedFrom.delete(id)
    for (const [child, opener] of this.#spawnedFrom) {
      if (opener === id) this.#spawnedFrom.delete(child)
    }
    this.#pinned.delete(id)
    this.#audible.delete(id)
    this.#addresses.delete(id)
    this.#asleep.delete(id)
    this.#pendingWake.delete(id)
    this.#views.delete(id)
    this.#errors.delete(id)
    this.#certErrors.delete(id)
    this.#stagedCerts.delete(id)
    this.#ended.delete(id)
    this.#navGen.delete(id)
    this.#owners.delete(id)
    this.#accounts.delete(id)
    this.adBlock.forget(id)
    this.icons.forget(id)
    this.onTabRemoved(id, page)
    const heldPrivate = this.#privateHolds.get(id)
    if (heldPrivate !== undefined) {
      this.#privateHolds.delete(id)
      this.#releasePrivateSession(heldPrivate)
    }
    this.#window.contentView.removeChildView(view)
    if (this.#activeId !== id) {
      this.#refresh()
      return
    }
    // A new tab in place of the one just closed would look like it did not close.
    const other = next ?? (isOwn && isDismissed ? this.#order.at(-1) : undefined)
    if (other !== undefined) this.#select(other)
    else if (isOwn && isDismissed) {
      this.#activeId = null
      this.#refresh()
      this.onLastClosed()
    } else this.open()
  }

  #layout(): void {
    if (this.#disposed || this.#window.isDestroyed()) return
    const [width = 0, height = 0] = this.#window.getContentSize()
    let front: WebContentsView | null = null
    for (const [id, view] of this.#views) {
      const page = this.contentsOf(id)
      if (!page) continue
      const blank = isBlank(page) || this.#asleep.get(id)?.url === 'about:blank'
      const shown =
        id === this.#activeId &&
        !this.#covered &&
        !blank &&
        !this.#errors.has(id) &&
        !this.#certErrors.has(id)
      if (shown) {
        front = view
        const owner = this.#owners.get(id)
        if (owner !== undefined) this.#lastSeen.set(owner, id)
      }
      const frame = this.#owners.has(id) ? AGENT_FRAME : 0
      const size = {
        width: Math.max(0, width - this.#panelWidth - 2 * frame),
        height: Math.max(0, height - this.#topHeight - 2 * frame),
      }
      // One pixel inside the window is enough for Chromium to keep an agent's page drawn.
      view.setBounds(
        shown
          ? { x: frame, y: this.#topHeight + frame, ...size }
          : { x: width - 1, y: height - 1, ...size },
      )
      view.setVisible(shown || this.#owners.has(id))
    }
    if (front && front !== this.#front) {
      this.#window.contentView.addChildView(front)
      for (const view of this.overlays) this.#window.contentView.addChildView(view)
    }
    this.#front = front
  }
}
