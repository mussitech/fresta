import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  session,
  WebContentsView,
  type BrowserWindow,
  type Rectangle,
  type Session,
  type WebContents,
} from 'electron'
import { installContextMenu } from './context-menu.ts'
import { HIDDEN } from './hidden.ts'
import type { SavedSession, Trail } from './saved-tabs.ts'
import { SiteIcons } from './site-icons.ts'
import { keptAddress } from '../shared/bookmarks.ts'
import { groupTabs } from '../shared/tab-order.ts'
import {
  AGENT_FRAME,
  TOOLBAR_HEIGHT,
  type TabCommand,
  type TabsState,
  type TabState,
} from '../shared/types.ts'
import { texts } from './language.ts'

export const PROFILE = 'persist:default'

/** Chromium's code for a load that was replaced by another one, such as a redirect. */
const ERR_ABORTED = -3

/** An account whose pages keep their own sign-in, apart from every other tab. */
export interface TabAccount {
  id: string
  name: string
  /** Not a saved account: a sign-in apart that is gone when the browser closes. */
  isTemporary?: boolean
  /** A private tab of the person, with those opened from it. */
  isPrivate?: boolean
}
/** How many closed tabs can be opened again. */
const KEPT_CLOSED = 25
export const partitionOf = (accountId: string): string => `persist:account-${accountId}`
/** Electron keeps on disk only what starts with `persist:`. */
const partitionFor = (account: TabAccount | undefined): string => {
  if (!account) return PROFILE
  return account.isTemporary ? `apart-${account.id}` : partitionOf(account.id)
}

const PAGE_PREFERENCES = {
  partition: PROFILE,
  preload: join(__dirname, '../preload/page.js'),
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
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

const isBlank = (page: WebContents): boolean => ['', 'about:blank'].includes(page.getURL())
const isWebUrl = (url: string): boolean => /^https?:\/\//i.test(url) || url === 'about:blank'

export class Tabs {
  readonly #window: BrowserWindow
  readonly #onChange: () => void
  readonly #resolve: (input: string) => string
  readonly #views = new Map<number, WebContentsView>()
  readonly #errors = new Map<number, string>()
  readonly #owners = new Map<number, string>()
  readonly #accounts = new Map<number, TabAccount>()
  readonly #sessions = new Set<Session>()
  readonly #lastSeen = new Map<string, number>()
  /** Where each tab is, for when its page is gone. */
  readonly #addresses = new Map<number, string>()
  /** Tabs whose page did not open yet: where they go, and the title to show meanwhile. */
  readonly #asleep = new Map<
    number,
    { url: string; title: string; isRestored: boolean; trail: Trail | null }
  >()
  #closed: { url: string; account: TabAccount | undefined }[] = []
  #activeId: number | null = null
  /** The tabs that the person is closing, unlike those that an agent or a page closes. */
  readonly #dismissed = new Set<number>()
  #covered = false
  #panelWidth = 0
  #front: WebContentsView | null = null
  /** The tab that gets the keyboard once its page is there. */
  #awaited: number | null = null
  readonly icons = new SiteIcons(() => {
    this.#onChange()
  })
  /** Views that stay above every page, the last one on top. */
  overlays: WebContentsView[] = []
  /** Called when input reaches an agent's tab, from the person or from the agent. */
  onAgentTabInput: (id: number) => void = () => undefined
  /** Called when a page opened, and again when it says another title. */
  onVisit: (id: number, url: string, title: string) => void = () => undefined
  onTitle: (id: number, url: string, title: string) => void = () => undefined
  /** Called when the person closes the last tab. */
  onLastClosed: () => void = () => undefined
  /** Called before the first page of each session. */
  onSession: (session: Session) => void = () => undefined

  constructor(window: BrowserWindow, resolve: (input: string) => string, onChange: () => void) {
    this.#resolve = resolve
    this.#window = window
    this.#onChange = onChange
    window.on('resize', () => {
      this.#layout()
    })
    // The first tab opens before the window can have the keyboard.
    window.once('focus', () => {
      this.focusActive()
    })
    // Whoever starts typing in the toolbar meanwhile keeps the keyboard.
    window.webContents.on('before-input-event', (_event, { type }) => {
      if (type === 'keyDown') this.#awaited = null
    })
  }

  get state(): TabsState {
    const tabs = [...this.#views].map(([id, view]) => this.#describe(id, view.webContents))
    return { tabs, activeId: this.#activeId }
  }

  get isEmpty(): boolean {
    return this.#views.size === 0
  }

  get activeId(): number | null {
    return this.#activeId
  }

  stateOf(id: number): TabState | undefined {
    const page = this.contentsOf(id)
    return page && this.#describe(id, page)
  }

  contentsOf(id: number): WebContents | undefined {
    return this.#views.get(id)?.webContents
  }

  /** Where the page is inside the window, while the person has it in front of them. */
  placeOf(id: number): Rectangle | null {
    return this.isOnScreen(id) ? (this.#front?.getBounds() ?? null) : null
  }

  /** The page the person has in front of them. */
  get onScreen(): WebContents | undefined {
    return this.#front?.webContents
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
    const id = this.#add(this.#viewFor(AGENT_PREFERENCES, account), { owner: agentId, account })
    // Until something loads there is no page to drive.
    await this.contentsOf(id)?.loadURL('about:blank')
    return id
  }

  close(id: number): void {
    this.contentsOf(id)?.close()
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
    view.webContents.setBackgroundThrottling(true)
    this.#refresh()
  }

  setPanelWidth(width: number): void {
    this.#panelWidth = width
    this.#layout()
  }

  isPrivate(id: number): boolean {
    return this.#accounts.get(id)?.isPrivate === true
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
      tabs: kept.map(({ id, url, title }) => ({
        url,
        title,
        icon: this.icons.keptOf(id),
        accountId: this.#accounts.get(id)?.id ?? null,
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
    const ids = tabs.map(({ url, title, icon, accountId, back, forward }) => {
      // Names are in the encrypted file, which opens later.
      const account =
        accountId === null ? undefined : { id: accountId, name: texts().common.account }
      const id = this.#add(this.#viewFor(PAGE_PREFERENCES, account), { account })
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
    this.#closed = this.#closed.filter(({ account }) => account?.id !== accountId)
    for (const [id, account] of this.#accounts) if (account.id === accountId) this.close(id)
  }

  /** Forgets where the tabs have been, or only one page of it. Each stays where it is. */
  forgetPast(url?: string): void {
    const isGone = (page: { url: string }): boolean => url === undefined || page.url === url
    this.#closed = this.#closed.filter((tab) => !isGone(tab))
    for (const { trail } of this.#asleep.values()) {
      if (!trail) continue
      trail.back = trail.back.filter((page) => !isGone(page))
      trail.forward = trail.forward.filter((page) => !isGone(page))
    }
    for (const { webContents } of this.#views.values()) {
      const { navigationHistory } = webContents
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

  #viewFor(preferences: typeof PAGE_PREFERENCES, account?: TabAccount): WebContentsView {
    const partition = partitionFor(account)
    const own = session.fromPartition(partition)
    if (!this.#sessions.has(own)) {
      this.#sessions.add(own)
      this.onSession(own)
    }
    return new WebContentsView({ webPreferences: { ...preferences, partition } })
  }

  open(url = 'about:blank', account?: TabAccount): void {
    const id = this.#add(this.#viewFor(PAGE_PREFERENCES, account), { account })
    const page = this.contentsOf(id)
    if (page && url === 'about:blank') this.#load(page, url)
    else {
      this.#head(id, url)
    }
    this.#select(id)
  }

  /** From now on the tab says where it is going, not where it was. */
  #head(id: number, url: string): void {
    const title = (URL.canParse(url) && new URL(url).host) || url
    this.#asleep.set(id, { url, title, isRestored: false, trail: null })
  }

  #describe(id: number, page: WebContents): TabState {
    const asleep = this.#asleep.get(id)
    return {
      id,
      title:
        asleep?.title ??
        (page.getTitle().replace(/^about:blank$/, '') ||
          (this.isPrivate(id) ? texts().common.privateTab : texts().common.newTab)),
      url: asleep?.url ?? (page.getURL() === 'about:blank' ? '' : page.getURL()),
      loading: page.isLoading(),
      canGoBack: page.navigationHistory.canGoBack(),
      canGoForward: page.navigationHistory.canGoForward(),
      error: this.#errors.get(id) ?? null,
      agentId: this.#owners.get(id) ?? null,
      account: this.isPrivate(id) ? null : (this.#accounts.get(id)?.name ?? null),
      isPrivate: this.isPrivate(id),
      icon: this.icons.versionOf(id),
    }
  }

  #add(
    view: WebContentsView,
    { owner, account }: { owner?: string; account?: TabAccount | undefined },
  ): number {
    const page = view.webContents
    const id = page.id
    this.#views.set(id, view)
    if (account) this.#accounts.set(id, account)
    if (owner !== undefined) {
      this.#owners.set(id, owner)
      const touched = (): void => {
        this.onAgentTabInput(id)
      }
      page.on('before-mouse-event', (_event, { type }) => {
        if (type === 'mouseDown') touched()
      })
      page.on('before-input-event', touched)
    }
    if (owner !== undefined) view.setBorderRadius(8)
    this.#window.contentView.addChildView(view, 0)

    const changed = (): void => {
      this.#refresh()
    }
    page.on('page-title-updated', (_event, title) => {
      this.onTitle(id, page.getURL(), title)
      changed()
    })
    page.on('did-start-loading', changed)
    page.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
      if (isMainFrame && !isSameDocument) this.#errors.delete(id)
    })
    page.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      if (!isMainFrame || code === ERR_ABORTED) return
      this.#errors.set(id, description || texts().page.errorCode(code))
      changed()
    })
    page.on('render-process-gone', (_event, { reason }) => {
      if (reason === 'clean-exit') return
      this.#errors.set(id, texts().page.crashed(reason))
      changed()
    })
    this.icons.watch(id, page)
    installContextMenu(page, (link) => {
      this.open(link, account)
    })
    page.on('did-stop-loading', () => {
      // Nothing opened and nothing failed: it was a download, or the person stopped it.
      const isOver = !page.isLoading() && !this.#errors.has(id)
      if (isOver && this.#asleep.get(id)?.isRestored === false) this.#asleep.delete(id)
      changed()
    })
    page.on('did-navigate', (_event, url, status) => {
      // An empty tab opens a blank page of its own, maybe after the person typed an address.
      if (url !== 'about:blank') this.#asleep.delete(id)
      this.#addresses.set(id, url)
      // An address that does not exist is not worth suggesting later.
      if (status < 400) this.onVisit(id, url, '')
      changed()
      if (this.#awaited === id && id === this.#activeId) this.focusActive()
    })
    page.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) {
        this.#addresses.set(id, url)
        this.onVisit(id, url, page.getTitle())
      }
      changed()
    })
    page.on('destroyed', () => {
      this.#forget(id)
    })
    this.#guard(page, account, id)
    this.#refresh()
    return id
  }

  run(command: TabCommand): void {
    const page = this.#activePage()
    switch (command.type) {
      case 'new-tab': {
        // Each has its own session, so several accounts of a site fit side by side.
        const alone = { id: randomUUID(), name: '', isTemporary: true, isPrivate: true }
        this.open(undefined, command.isPrivate ? alone : undefined)
        return
      }
      case 'reopen-tab': {
        const last = this.#closed.pop()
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
      case 'select-tab': {
        this.#select(command.id)
        return
      }
      case 'navigate': {
        if (!page) return
        const url = this.#resolve(command.input)
        this.#head(page.id, url)
        this.#load(page, url)
        this.#awaited = page.id
        this.#refresh()
        return
      }
      case 'back':
        return page?.navigationHistory.goBack()
      case 'forward':
        return page?.navigationHistory.goForward()
      case 'reload':
        return command.fresh ? page?.reloadIgnoringCache() : page?.reload()
      case 'print':
        return page?.print()
      case 'stop':
        return page?.stop()
      case 'devtools':
        return page?.toggleDevTools()
      case 'zoom':
        return page?.setZoomLevel(command.step === 0 ? 0 : page.getZoomLevel() + command.step * 0.5)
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
    if (this.#activeId !== null) this.#dismiss(this.#activeId)
  }

  #activePage(): WebContents | undefined {
    return this.#activeId === null ? undefined : this.#views.get(this.#activeId)?.webContents
  }

  #load(page: WebContents, url: string): void {
    page.loadURL(url).catch(() => {
      // did-fail-load already recorded why.
    })
  }

  #guard(page: WebContents, account: TabAccount | undefined, tab?: number): void {
    const partition = partitionFor(account)
    page.setWindowOpenHandler(({ url, disposition }) => {
      if (!isWebUrl(url)) return { action: 'deny' }
      // Asked every time: an agent can give its tab to the person.
      const owner = tab === undefined ? undefined : this.#owners.get(tab)
      if (owner !== undefined) {
        // An agent's popups become its tabs: they keep their opener and never open a window.
        return {
          action: 'allow',
          overrideBrowserWindowOptions: { webPreferences: { ...AGENT_PREFERENCES, partition } },
          createWindow: (options) => {
            // Electron passes the page it already made, though its types leave that out.
            const view = new WebContentsView(options)
            this.#add(view, { owner, account })
            return view.webContents
          },
        }
      }
      // Sign-in popups need their opener, so they stay real windows.
      if (disposition === 'new-window') {
        return {
          action: 'allow',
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
      this.open(url, account)
      return { action: 'deny' }
    })

    page.on('did-create-window', (popup) => {
      this.#guard(popup.webContents, account)
      // A popup has no address bar: its title shows the real site, never the page's own words.
      const showSite = (): void => {
        const url = popup.webContents.getURL()
        popup.setTitle(URL.canParse(url) ? new URL(url).origin : url)
      }
      popup.on('page-title-updated', (event) => {
        event.preventDefault()
      })
      popup.webContents.on('did-navigate', showSite)
      showSite()
    })
  }

  /** Counts from the first tab, or from another one and then goes around. */
  #selectAt(place: number, from: number | null = null): void {
    const ids = groupTabs(this.state.tabs)
      .flat()
      .map(({ id }) => id)
    const start = from === null ? 0 : ids.indexOf(from)
    const id = ids.at(from === null ? place : (start + place) % ids.length)
    if (id !== undefined) this.#select(id)
  }

  #select(id: number): void {
    if (!this.#views.has(id)) return
    if (id !== this.#activeId) {
      this.#activeId = id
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
    if (!page || !asleep || page.isLoading()) return
    const { url, title, trail } = asleep
    // Only a page that never opened anything can be given a past.
    asleep.trail = null
    if (trail && trail.back.length + trail.forward.length > 0) {
      const entries = [...trail.back, { url, title }, ...trail.forward]
      page.navigationHistory.restore({ entries, index: trail.back.length }).catch(() => {
        // did-fail-load already recorded why.
      })
    } else this.#load(page, url)
    this.#awaited = id
  }

  #refresh(): void {
    if (this.#window.isDestroyed()) return
    this.#layout()
    this.#onChange()
  }

  #forget(id: number): void {
    const view = this.#views.get(id)
    if (!view || this.#window.isDestroyed()) return
    const isOwn = !this.#owners.has(id)
    const isDismissed = this.#dismissed.delete(id)
    // The person goes back to a tab of theirs before one that an agent is using.
    const ids = [...this.#views.keys()].filter((other) => other === id || !this.#owners.has(other))
    const next = ids[ids.indexOf(id) + 1] ?? ids[ids.indexOf(id) - 1]
    const url = this.#addresses.get(id)
    const account = this.#accounts.get(id)
    if (
      url !== undefined &&
      isWebUrl(url) &&
      url !== 'about:blank' &&
      isOwn &&
      !account?.isPrivate
    ) {
      this.#closed = [...this.#closed, { url, account }].slice(-KEPT_CLOSED)
    }
    this.#addresses.delete(id)
    this.#asleep.delete(id)
    this.#views.delete(id)
    this.#errors.delete(id)
    this.#owners.delete(id)
    this.#accounts.delete(id)
    if (account?.isPrivate) this.#erase(account)
    this.#window.contentView.removeChildView(view)
    if (this.#activeId !== id) {
      this.#refresh()
      return
    }
    // A new tab in place of the one just closed would look like it did not close.
    const other = next ?? (isOwn && isDismissed ? [...this.#views.keys()].at(-1) : undefined)
    if (other !== undefined) this.#select(other)
    else if (isOwn && isDismissed) {
      this.#activeId = null
      this.#refresh()
      this.onLastClosed()
    } else this.open()
  }

  /** What a private tab held goes with the last tab that shares it. */
  #erase(account: TabAccount): void {
    if ([...this.#accounts.values()].some(({ id }) => id === account.id)) return
    session
      .fromPartition(partitionFor(account))
      .clearData()
      .catch((error: unknown) => {
        console.error('A private tab was not erased:', error)
      })
  }

  #layout(): void {
    const [width = 0, height = 0] = this.#window.getContentSize()
    let front: WebContentsView | null = null
    for (const [id, view] of this.#views) {
      const blank = isBlank(view.webContents)
      const shown = id === this.#activeId && !this.#covered && !blank && !this.#errors.has(id)
      if (shown) {
        front = view
        const owner = this.#owners.get(id)
        if (owner !== undefined) this.#lastSeen.set(owner, id)
      }
      const frame = this.#owners.has(id) ? AGENT_FRAME : 0
      const size = {
        width: Math.max(0, width - this.#panelWidth - 2 * frame),
        height: Math.max(0, height - TOOLBAR_HEIGHT - 2 * frame),
      }
      // One pixel inside the window is enough for Chromium to keep an agent's page drawn.
      view.setBounds(
        shown
          ? { x: frame, y: TOOLBAR_HEIGHT + frame, ...size }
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
