import { randomUUID } from 'node:crypto'
import { constants, existsSync, mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { copyFile, rm } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { join, parse } from 'node:path'
import {
  isDownloadActive,
  sanitizeDownloadUrl,
  type DownloadItemInfo,
  type DownloadsSummary,
  type DownloadState,
} from '../shared/downloads.ts'
import { isFromTheInternet } from '../shared/address.ts'
import { freePath } from './agents/downloads.ts'
import { isUnmarked, markDownload, markDownloadNow, markWaitingNow } from './agents/quarantine.ts'
import {
  DownloadStarts,
  type Asking,
  type Author,
  type ByAgent,
  type PageAuthors,
  type Start,
} from './download-starts.ts'
import { codeOf } from './error-code.ts'
import { readJson, renameWhenFree, writeJson } from './json-file.ts'
import { texts } from './language.ts'
import type { Asker } from './vault/vault.ts'

const MOST = 200
const SAVE_AFTER = 1000
const PROGRESS_THROTTLE = 200
/** Which of these a session tells of its downloads now: a profile opened again watches it too. */
const WATCHERS = new WeakMap<DownloadSession, Downloads>()
/**
 * Where a download will be, before a file is there. One list for all profiles, which share the
 * downloads folder, and past the closing of each: what it was saving goes on.
 */
const RESERVED = new Set<string>()

interface StoredDownload extends Omit<DownloadItemInfo, 'exists' | 'canRetry' | 'canResume'> {
  partition: string | null
  private?: boolean
}

export interface DownloadPage {
  readonly id: number
  isDestroyed: () => boolean
  getURL: () => string
}

export interface LiveDownload {
  on: (
    event: 'updated',
    listener: (event: unknown, state: 'progressing' | 'interrupted') => void,
  ) => unknown
  once: (
    event: 'done',
    listener: (event: unknown, state: 'completed' | 'cancelled' | 'interrupted') => void,
  ) => unknown
  getFilename: () => string
  getURL: () => string
  getSavePath: () => string
  setSavePath: (path: string) => void
  getReceivedBytes: () => number
  getTotalBytes: () => number
  getMimeType: () => string
  getInitiatorOrigin: () => string
  /** The addresses it went through, the first one first. */
  getURLChain?: () => string[]
  hasUserGesture?: () => boolean
  isPaused: () => boolean
  canResume: () => boolean
  pause: () => void
  resume: () => void
  cancel: () => void
}

export interface DownloadSession {
  on: (
    event: 'will-download',
    listener: (event: unknown, item: LiveDownload, page: DownloadPage | null | undefined) => void,
  ) => unknown
  isPersistent: () => boolean
  downloadURL: (url: string) => void
}

/** Why an agent does not get a file. */
export type NotDownloaded = 'not-allowed' | 'failed' | 'too-many'

/** The answer to come: yes, no, or not even asked, with too many waiting already. */
export type Verdict = Promise<boolean | 'too-many'>

export interface DownloadAgent extends Asker {
  readonly id: string
  readonly title: string
  /** False once it left. */
  readonly connected: boolean
  log: (kind: 'action', text: string) => void
  addDownload: (path: string, isFromTheInternet: boolean) => void
  refuseDownload: (name: string, why: NotDownloaded) => void
}

/** A file an agent is about to get, or one that nothing tells who started. */
export interface AskedDownload {
  agent: DownloadAgent | undefined
  /** The site that started it; empty when nothing tells. */
  origin: string
  name: string
  /** The tab it came from, while that is open. */
  tabId: number | undefined
  /** The person asked for it again. */
  isRetry: boolean
}

export interface DownloadsViewWindow {
  isDestroyed: () => boolean
  isVisible: () => boolean
  isMinimized: () => boolean
  isFocused: () => boolean
}

/** True only when the person is actively looking at the downloads popover or Settings > Downloads. */
export function isViewingDownloads(state: {
  hidden: boolean
  window: DownloadsViewWindow | null | undefined
  downloadsOpen: boolean
  settingsDownloadsActive: boolean
}): boolean {
  const windowAttended =
    state.hidden ||
    (state.window !== null &&
      state.window !== undefined &&
      !state.window.isDestroyed() &&
      state.window.isVisible() &&
      !state.window.isMinimized() &&
      state.window.isFocused())
  return windowAttended && (state.downloadsOpen || state.settingsDownloadsActive)
}

export interface DownloadDeps {
  agentFolder: () => string
  userDownloadsFolder: () => string
  askWhereToSave: () => boolean
  /**
   * True when it may be handed out now; else whether the person allows it, once they answer. `signal`
   * aborts when the download ends: its question goes with it.
   */
  mayDownload: (download: AskedDownload, signal: AbortSignal) => true | Verdict
  /** Where a file stays, out of the agent's way, until the person allows it. */
  heldFolder: string
  isViewingDownloads?: () => boolean
  onHumanDownloadStart?: (pageId: number) => void
  /** Restricts persisted download retry partitions to those owned by the current profile. */
  isAllowedPartition?: (partition: string) => boolean
  openPath: (path: string) => Promise<string>
  showItemInFolder: (path: string) => void
  writeClipboard: (text: string) => Promise<void>
}

const isPersistentPartition = (value: string): boolean => /^persist:[A-Za-z0-9._-]+$/.test(value)

const isDownloadState = (value: unknown): value is DownloadState =>
  value === 'progressing' ||
  value === 'paused' ||
  value === 'completed' ||
  value === 'cancelled' ||
  value === 'interrupted'

const isUnknownArray = (value: unknown): value is readonly unknown[] => Array.isArray(value)

const nonNegativeNumber = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0

const askingOf = (item: LiveDownload): Asking => ({
  initiator: item.getInitiatorOrigin(),
  hasUserGesture: item.hasUserGesture?.() ?? false,
})

const originOf = (raw: string): string => {
  const clean = sanitizeDownloadUrl(raw)
  return clean === '' ? '' : new URL(clean).origin
}

function parseDownloads(
  value: unknown,
  isAllowedPartition: (partition: string) => boolean,
): StoredDownload[] {
  if (!isUnknownArray(value)) return []
  const items: StoredDownload[] = []
  const seen = new Set<number>()
  for (const entry of value) {
    if (items.length >= MOST) break
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
    const raw: {
      id?: unknown
      filename?: unknown
      url?: unknown
      savePath?: unknown
      state?: unknown
      receivedBytes?: unknown
      totalBytes?: unknown
      startedAt?: unknown
      completedAt?: unknown
      mimeType?: unknown
      origin?: unknown
      agent?: unknown
      partition?: unknown
      private?: unknown
      unseen?: unknown
    } = entry
    if (
      typeof raw.id !== 'number' ||
      !Number.isInteger(raw.id) ||
      raw.id <= 0 ||
      seen.has(raw.id)
    ) {
      continue
    }
    if (typeof raw.filename !== 'string' || raw.filename.trim() === '') continue
    if (!isDownloadState(raw.state)) continue
    seen.add(raw.id)
    const state: DownloadState = isDownloadActive(raw.state) ? 'interrupted' : raw.state
    const completedAt =
      typeof raw.completedAt === 'number' &&
      Number.isFinite(raw.completedAt) &&
      raw.completedAt >= 0
        ? raw.completedAt
        : null
    const isPrivate = raw.private === true
    const unseen = (raw.state === 'completed' || raw.state === 'interrupted') && raw.unseen === true
    const partition =
      !isPrivate && typeof raw.partition === 'string' && isAllowedPartition(raw.partition)
        ? raw.partition
        : null
    items.push({
      id: raw.id,
      filename: raw.filename,
      url: typeof raw.url === 'string' ? sanitizeDownloadUrl(raw.url) : '',
      savePath: typeof raw.savePath === 'string' ? raw.savePath : '',
      state,
      receivedBytes: nonNegativeNumber(raw.receivedBytes),
      totalBytes: nonNegativeNumber(raw.totalBytes),
      startedAt: nonNegativeNumber(raw.startedAt),
      completedAt,
      mimeType: typeof raw.mimeType === 'string' ? raw.mimeType : '',
      origin: typeof raw.origin === 'string' ? originOf(raw.origin) : '',
      agent: typeof raw.agent === 'string' && raw.agent !== '' ? raw.agent : null,
      partition,
      ...(isPrivate ? { private: true } : {}),
      ...(unseen ? { unseen: true } : {}),
    })
  }
  return items
}

function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder)
  } catch (error: unknown) {
    if (codeOf(error) !== 'ENOENT') console.error('Held downloads were not read:', codeOf(error))
    return []
  }
}

type Finish = (
  state: 'completed' | 'cancelled' | 'interrupted',
  finalPath: string,
  why?: NotDownloaded,
  /** The file got its mark before it got there. */
  isMarked?: boolean,
) => void

/** Tracks downloads of both the person and agents, newest first. */
export class Downloads {
  readonly #path: string
  readonly #onChange: () => void
  readonly #deps: DownloadDeps
  #items: StoredDownload[]
  #nextId: number
  readonly #live = new Map<number, LiveDownload>()
  readonly #sessions = new Map<number, WeakRef<DownloadSession>>()
  readonly #endedSessions = new WeakSet<DownloadSession>()
  readonly #watched = new WeakSet<DownloadSession>()
  /** What ends each download that waits for the yes of the person, question and file. */
  readonly #held = new Map<number, () => void>()
  /** What ends at once each download that arrived and waits for its mark, should its profile close. */
  readonly #marking = new Map<number, () => void>()
  /** The agent that got each download. */
  readonly #getters = new Map<number, ByAgent>()
  readonly #starts = new DownloadStarts()
  #saveTimer: NodeJS.Timeout | undefined
  #progressTimer: NodeJS.Timeout | undefined
  #dirty = false
  #lastNotify = 0
  #latestCompletedAt: number | null = null
  #disposed = false
  /** Grows with each change, so that a screen knows when to ask again. */
  version = 0

  constructor(path: string, onChange: () => void, deps: DownloadDeps) {
    this.#path = path
    this.#onChange = onChange
    this.#deps = deps
    this.#items = parseDownloads(readJson(path), (partition) => this.#isAllowedPartition(partition))
    this.#nextId = this.#items.reduce((most, item) => Math.max(most, item.id), 0) + 1
    // Nothing of what was waiting when the browser closed, or stopped, is left. One by one: removing
    // may go on while a new one is held.
    for (const name of namesIn(deps.heldFolder)) this.#discard(join(deps.heldFolder, name))
  }

  /** A page sent a request, which may turn into a download: `author` drives its tab then. */
  requested(
    url: string,
    resourceType: string,
    page: DownloadPage,
    author: Author,
    requestId?: number,
    initiator?: string,
  ): void {
    if (this.#disposed) return
    this.#starts.requested(url, resourceType, page, author, requestId, initiator)
  }

  /** A request is over: one that did not become a download by now does not answer for another. */
  requestEnded(requestId: number, pageId: number | undefined): void {
    if (!this.#disposed) this.#starts.ended(requestId, pageId)
  }

  /** Watches a session once; agent downloads and direct user downloads save without asking. */
  watch(session: DownloadSession, authors: PageAuthors, partition?: string): void {
    if (this.#disposed || this.#watched.has(session)) return
    this.#watched.add(session)
    const isPrivate = !session.isPersistent()
    const persistedPartition =
      !isPrivate && partition !== undefined && this.#isAllowedPartition(partition)
        ? partition
        : null
    WATCHERS.set(session, this)
    session.on('will-download', (_event, item, page) => {
      if (this.#disposed) {
        if (WATCHERS.get(session) === this) this.#handleAfterClose(item, page)
        return
      }
      this.#handleDownload(item, page, authors, session, isPrivate, persistedPartition)
    })
  }

  /** Drops references to an ended ephemeral session so its downloads cannot be retried. */
  forgetSession(session: DownloadSession): void {
    if (this.#disposed) return
    this.#endedSessions.add(session)
    let changed = false
    for (const [id, ref] of this.#sessions) {
      const live = ref.deref()
      if (live === undefined || live === session) {
        this.#sessions.delete(id)
        changed = true
      }
    }
    if (changed) this.#notifyImmediate()
  }

  /** Newest first, with live file presence, retry, and resume capability. */
  list(): DownloadItemInfo[] {
    return this.#items.map((item) => {
      const live = this.#live.get(item.id)
      const info: DownloadItemInfo = {
        id: item.id,
        filename: item.filename,
        url: item.url,
        savePath: item.savePath,
        state: item.state,
        receivedBytes: item.receivedBytes,
        totalBytes: item.totalBytes,
        startedAt: item.startedAt,
        completedAt: item.completedAt,
        mimeType: item.mimeType,
        origin: item.origin,
        agent: item.agent,
        canRetry: this.#canRetry(item),
        unseen: item.unseen === true,
      }
      if (item.state === 'completed') {
        info.exists = item.savePath !== '' && existsSync(item.savePath)
      }
      if (item.state === 'paused' || item.state === 'interrupted') {
        info.canResume = live?.canResume() ?? false
      }
      return info
    })
  }

  /** Count, combined progress, unseen count, and latest completion timestamp. */
  summary(): DownloadsSummary {
    let active = 0
    let received = 0
    let total = 0
    let allKnown = true
    let unseen = 0
    for (const item of this.#items) {
      if (!isDownloadActive(item.state)) {
        if (!this.#isInFlight(item) && item.unseen === true) unseen++
        continue
      }
      active++
      if (item.totalBytes > 0) {
        received += Math.min(item.receivedBytes, item.totalBytes)
        total += item.totalBytes
      } else {
        allKnown = false
      }
    }
    const progress =
      active > 0 && allKnown && total > 0 ? Math.min(1, Math.max(0, received / total)) : null
    return {
      active,
      progress,
      count: this.#items.length,
      unseen,
      latestCompletedAt: this.#latestCompletedAt,
    }
  }

  pause(id: number): void {
    if (this.#disposed) return
    const live = this.#live.get(id)
    const entry = this.#items.find((item) => item.id === id)
    if (!live || !entry || entry.state !== 'progressing') return
    if (!live.isPaused()) live.pause()
    entry.state = 'paused'
    this.#scheduleSave()
    this.#notifyImmediate()
  }

  resume(id: number): void {
    if (this.#disposed) return
    const live = this.#live.get(id)
    const entry = this.#items.find((item) => item.id === id)
    if (!live || !entry || !live.canResume()) return
    if (entry.state === 'progressing' && !live.isPaused()) return
    live.resume()
    entry.state = 'progressing'
    this.#scheduleSave()
    this.#notifyImmediate()
  }

  cancel(id: number): void {
    if (this.#disposed) return
    this.#stop(id)
  }

  markAllSeen(): void {
    if (this.#disposed) return
    let changed = false
    for (const item of this.#items) {
      if (this.#clearUnseen(item)) changed = true
    }
    if (!changed) return
    this.#scheduleSave()
    this.#notifyImmediate()
  }

  async open(id: number): Promise<void> {
    if (this.#isDisposed()) return
    const entry = this.#items.find((item) => item.id === id)
    if (!entry || entry.state !== 'completed' || entry.savePath === '') return
    const marked = this.#clearUnseen(entry)
    if (!existsSync(entry.savePath)) {
      if (marked) this.#scheduleSave()
      this.#notifyImmediate()
      return
    }
    if (marked) {
      this.#scheduleSave()
      this.#notifyImmediate()
    }
    const error = await this.#deps.openPath(entry.savePath)
    if (error !== '' && !this.#isDisposed()) this.#notifyImmediate()
  }

  showInFolder(id: number): void {
    if (this.#disposed) return
    const entry = this.#items.find((item) => item.id === id)
    if (!entry || entry.savePath === '') return
    const marked = this.#clearUnseen(entry)
    if (!existsSync(entry.savePath)) {
      if (marked) this.#scheduleSave()
      this.#notifyImmediate()
      return
    }
    if (marked) {
      this.#scheduleSave()
      this.#notifyImmediate()
    }
    this.#deps.showItemInFolder(entry.savePath)
  }

  async copyLink(id: number): Promise<void> {
    if (this.#isDisposed()) return
    const entry = this.#items.find((item) => item.id === id)
    if (!entry || entry.url === '') return
    await this.#deps.writeClipboard(entry.url)
  }

  retry(
    id: number,
    sessionFor: (partition: string | null) => DownloadSession | undefined,
  ): boolean {
    if (this.#disposed) return false
    const entry = this.#items.find((item) => item.id === id)
    if (!entry || this.#isInFlight(entry)) return false
    const url = sanitizeDownloadUrl(entry.url)
    if (url === '') return false
    const original = this.#sessionOf(id)
    const target = entry.private ? original : (original ?? sessionFor(entry.partition))
    if (!target) return false
    this.#starts.retried(url, this.#getters.get(id), entry.origin)
    target.downloadURL(url)
    if (this.#clearUnseen(entry)) {
      this.#scheduleSave()
      this.#notifyImmediate()
    }
    return true
  }

  remove(id: number): void {
    if (this.#disposed) return
    const index = this.#items.findIndex((item) => item.id === id)
    if (index === -1) return
    this.#items.splice(index, 1)
    this.#forget(id)
    this.#scheduleSave()
    this.#notifyImmediate()
  }

  clearFinished(): void {
    if (this.#disposed) return
    const kept = this.#items.filter((item) => this.#isInFlight(item))
    if (kept.length === this.#items.length) return
    const keptIds = new Set(kept.map((item) => item.id))
    for (const item of this.#items) {
      if (!keptIds.has(item.id)) this.#forget(item.id)
    }
    this.#items = kept
    this.#dirty = true
    this.#save()
    this.#notifyImmediate()
  }

  flush(): void {
    if (this.#disposed) return
    if (this.#progressTimer !== undefined) {
      clearTimeout(this.#progressTimer)
      this.#progressTimer = undefined
    }
    this.#save()
  }

  dispose(): void {
    if (this.#disposed) return
    try {
      // What arrived is not lost: marked now, and on the list as completed, as far as the time to
      // close allows.
      markWaitingNow(this)
      for (const end of [...this.#marking.values()]) end()
      for (const item of this.#items) {
        if (!this.#held.has(item.id)) continue
        item.state = 'cancelled'
        this.#dirty = true
      }
      this.flush()
    } finally {
      this.#disposed = true
      if (this.#saveTimer !== undefined) {
        clearTimeout(this.#saveTimer)
        this.#saveTimer = undefined
      }
      if (this.#progressTimer !== undefined) {
        clearTimeout(this.#progressTimer)
        this.#progressTimer = undefined
      }
      // Each removes its own folder: the whole one may hold what a profile opened again is saving.
      for (const end of [...this.#held.values()]) end()
      // Nothing resumes these now, and what is on the disk keeps its name anyway.
      for (const live of this.#live.values()) {
        if (live.isPaused() || live.canResume()) RESERVED.delete(live.getSavePath())
      }
      this.#getters.clear()
      this.#live.clear()
      this.#sessions.clear()
    }
  }

  /** Cancels it, and what waited for it. */
  #stop(id: number): void {
    const end = this.#held.get(id)
    if (end) end()
    else this.#live.get(id)?.cancel()
  }

  /** It left the list: nothing of it stays. */
  #forget(id: number): void {
    this.#stop(id)
    this.#live.delete(id)
    this.#sessions.delete(id)
    this.#getters.delete(id)
  }

  #isDisposed(): boolean {
    return this.#disposed
  }

  #isAllowedPartition(partition: string): boolean {
    return isPersistentPartition(partition) && (this.#deps.isAllowedPartition?.(partition) ?? true)
  }

  #sessionOf(id: number): DownloadSession | undefined {
    const ref = this.#sessions.get(id)
    if (!ref) return undefined
    const own = ref.deref()
    if (!own || this.#endedSessions.has(own)) {
      this.#sessions.delete(id)
      return undefined
    }
    return own
  }

  #clearUnseen(entry: StoredDownload): boolean {
    if (entry.unseen !== true) return false
    delete entry.unseen
    return true
  }

  #isInFlight(item: StoredDownload): boolean {
    return this.#live.has(item.id) || isDownloadActive(item.state)
  }

  #canRetry(item: StoredDownload): boolean {
    if (this.#isInFlight(item)) return false
    if (sanitizeDownloadUrl(item.url) === '') return false
    if (item.private) return this.#sessionOf(item.id) !== undefined
    return true
  }

  /**
   * A download that starts after the profile closed, when nothing can ask: only what is surely the
   * person's goes on, saved and marked as ever.
   */
  #handleAfterClose(item: LiveDownload, page: DownloadPage | null | undefined): void {
    const chain = (item.getURLChain?.() ?? []).map(sanitizeDownloadUrl)
    const start = this.#starts.startOf(
      [...chain, sanitizeDownloadUrl(item.getURL())],
      askingOf(item),
      page !== null && page !== undefined && !page.isDestroyed() ? page : undefined,
      // Who drives a page, and where an agent sent it, went with the profile.
      { ofMove: () => undefined, now: () => ({ by: 'unknown' }), isGiven: () => false },
    )
    if (start.by !== 'person') {
      item.cancel()
      return
    }
    let reservedPath: string | null = null
    if (!this.#deps.askWhereToSave()) {
      try {
        const folder = this.#deps.userDownloadsFolder()
        mkdirSync(folder, { recursive: true })
        reservedPath = freePath(folder, item.getFilename(), RESERVED)
        RESERVED.add(reservedPath)
        item.setSavePath(reservedPath)
      } catch (error: unknown) {
        console.error('Could not prepare download path:', codeOf(error))
      }
    }
    // Nobody is there to resume it.
    item.on('updated', (_event, state) => {
      if (state === 'interrupted' && reservedPath !== null) RESERVED.delete(reservedPath)
    })
    item.once('done', (_event, state) => {
      if (reservedPath !== null) RESERVED.delete(reservedPath)
      // The browser may be quitting: it cannot wait.
      if (state === 'completed') markDownloadNow(item.getSavePath())
    })
  }

  #handleDownload(
    item: LiveDownload,
    page: DownloadPage | null | undefined,
    authors: PageAuthors,
    session: DownloadSession,
    isPrivate: boolean,
    partition: string | null,
  ): void {
    const livePage = page !== null && page !== undefined && !page.isDestroyed() ? page : undefined
    // Read now: later it may be gone.
    const livePageId = livePage?.id
    const url = sanitizeDownloadUrl(item.getURL())
    const addresses = item.getURLChain?.() ?? []
    const chain = addresses.map(sanitizeDownloadUrl)
    const ownAddresses = Object.values(networkInterfaces()).flatMap((list) => list ?? [])
    const isFromWeb = [...addresses, item.getURL()].every((address) =>
      isFromTheInternet(
        address,
        ownAddresses.map((one) => one.address),
      ),
    )
    const initiator = item.getInitiatorOrigin()
    const start = this.#starts.startOf([...chain, url], askingOf(item), livePage, authors)
    const agent = start.by === 'agent' ? start.agent : undefined
    // An opaque origin, as a sandboxed frame has, is no site: no "always" of another covers it.
    const origin =
      start.by === 'agent' && start.origin !== undefined
        ? start.origin
        : initiator === 'null'
          ? ''
          : originOf(initiator) || originOf(url) || (livePage ? originOf(livePage.getURL()) : '')
    const mimeType = item.getMimeType()
    const held = new AbortController()
    const verdict = this.#mayHandOut(start, origin, item.getFilename(), held.signal)
    const heldFolder = verdict === true ? null : join(this.#deps.heldFolder, randomUUID())

    let reservedPath: string | null = null
    let agentSaveFailed = false
    if (heldFolder !== null) {
      try {
        mkdirSync(heldFolder, { recursive: true, mode: 0o700 })
        item.setSavePath(freePath(heldFolder, item.getFilename(), new Set()))
      } catch (error: unknown) {
        agentSaveFailed = true
        console.error('Could not hold a download:', codeOf(error))
      }
    } else if (agent || !this.#deps.askWhereToSave()) {
      let candidate: string | null = null
      try {
        const folder = agent ? this.#deps.agentFolder() : this.#deps.userDownloadsFolder()
        mkdirSync(folder, { recursive: true })
        candidate = freePath(folder, item.getFilename(), RESERVED)
        RESERVED.add(candidate)
        item.setSavePath(candidate)
        reservedPath = candidate
      } catch (error: unknown) {
        if (candidate !== null) RESERVED.delete(candidate)
        reservedPath = null
        if (agent) agentSaveFailed = true
        console.error('Could not prepare download path:', codeOf(error))
      }
    }

    // Where a held file is stays unsaid: nothing opens, shows or hands it out before the yes.
    const initialPath = heldFolder === null ? (reservedPath ?? item.getSavePath()) : ''
    const filename =
      (initialPath !== '' ? parse(initialPath).base : '') || item.getFilename() || 'download'
    const id = this.#nextId++
    const entry: StoredDownload = {
      id,
      filename,
      url,
      savePath: initialPath,
      state: item.isPaused() ? 'paused' : 'progressing',
      receivedBytes: item.getReceivedBytes(),
      totalBytes: item.getTotalBytes(),
      startedAt: Date.now(),
      completedAt: null,
      mimeType,
      origin,
      agent: agent?.title ?? null,
      partition,
      ...(isPrivate ? { private: true } : {}),
    }

    this.#items.unshift(entry)
    this.#live.set(id, item)
    if (!this.#endedSessions.has(session)) {
      this.#sessions.set(id, new WeakRef(session))
    }
    if (start.by === 'agent') this.#getters.set(id, { agent: start.agent, page: start.page })

    let notifiedHumanStart = false
    const notifyHumanStart = (): void => {
      if (notifiedHumanStart || agent || livePageId === undefined) return
      notifiedHumanStart = true
      this.#deps.onHumanDownloadStart?.(livePageId)
    }

    item.on('updated', (_event, state) => {
      if (this.#disposed) {
        if (state === 'interrupted' && reservedPath !== null) RESERVED.delete(reservedPath)
        return
      }
      const nextPath = heldFolder === null ? item.getSavePath() : ''
      if (nextPath !== '') notifyHumanStart()
      if (!this.#items.includes(entry)) return
      const nextReceived = item.getReceivedBytes()
      const nextTotal = item.getTotalBytes()
      const bytesChanged = nextReceived !== entry.receivedBytes || nextTotal !== entry.totalBytes
      entry.receivedBytes = nextReceived
      entry.totalBytes = nextTotal
      let pathChanged = false
      if (nextPath !== '' && nextPath !== entry.savePath) {
        entry.savePath = nextPath
        const base = parse(nextPath).base
        if (base !== '') entry.filename = base
        pathChanged = true
      }
      const nextState: DownloadState =
        state === 'interrupted' ? 'interrupted' : item.isPaused() ? 'paused' : 'progressing'
      const stateChanged = entry.state !== nextState
      entry.state = nextState
      if (bytesChanged || pathChanged || stateChanged) this.#dirty = true
      if (stateChanged || pathChanged) this.#scheduleSave()
      if (stateChanged) this.#notifyImmediate()
      else this.#notifyThrottled()
    })

    const settle = (
      state: 'completed' | 'cancelled' | 'interrupted',
      finalPath: string,
      why: NotDownloaded,
      { received, total }: { received: number; total: number },
    ): void => {
      if (reservedPath !== null) RESERVED.delete(reservedPath)
      if (this.#disposed) return
      this.#live.delete(id)
      if (this.#items.includes(entry)) {
        if (finalPath !== '') {
          entry.savePath = finalPath
          const base = parse(finalPath).base
          if (base !== '') entry.filename = base
        }
        entry.receivedBytes = received
        entry.totalBytes = total
        if (state === 'completed' && entry.totalBytes === 0 && entry.receivedBytes > 0) {
          entry.totalBytes = entry.receivedBytes
        }
        entry.state = state
        const completedAt = Date.now()
        entry.completedAt = completedAt
        if (state === 'completed') {
          this.#latestCompletedAt =
            this.#latestCompletedAt !== null && completedAt <= this.#latestCompletedAt
              ? this.#latestCompletedAt + 1
              : completedAt
        }
        if (
          (state === 'completed' || state === 'interrupted') &&
          this.#deps.isViewingDownloads?.() !== true
        ) {
          entry.unseen = true
        }
        this.#scheduleSave()
        this.#notifyImmediate()
      }
      if (agent) {
        // Read now: the person may have been given the tab while the file arrived.
        const from = start.by === 'agent' ? start.page : undefined
        const isGiven = from !== undefined && authors.isGiven(from.id)
        if (state === 'completed' && finalPath !== '' && existsSync(finalPath)) {
          agent.log('action', texts().log.downloaded(parse(finalPath).base))
          let resolved = finalPath
          try {
            resolved = realpathSync(finalPath)
          } catch {
            // The file may have moved or vanished after existsSync; fall back to finalPath.
          }
          if (!isGiven) agent.addDownload(resolved, isFromWeb)
        } else {
          agent.log('action', texts().log.downloadFailed(item.getFilename()))
          if (!isGiven) agent.refuseDownload(item.getFilename(), why)
        }
      }
      notifyHumanStart()
    }

    let isFinished = false
    const finish: Finish = (state, finalPath, why = 'failed', isMarked = false) => {
      if (isFinished) return
      isFinished = true
      // Read now: later the item may be gone.
      const bytes = { received: item.getReceivedBytes(), total: item.getTotalBytes() }
      const isToMark =
        !isMarked && state === 'completed' && finalPath !== '' && existsSync(finalPath)
      // Nothing comes after a profile that closed, so this one cannot wait.
      if (isToMark && this.#disposed) markDownloadNow(finalPath)
      if (!isToMark || this.#disposed) {
        settle(state, finalPath, why, bytes)
        return
      }
      // Marked before it is completed, and before an agent learns where it is.
      const end = (): void => {
        if (!this.#marking.delete(id)) return
        if (!isUnmarked(finalPath)) {
          settle(state, finalPath, why, bytes)
          return
        }
        // Closing could not wait for its mark: it stays where it is, and nothing here opens it,
        // shows it or tells of it.
        entry.savePath = ''
        settle('interrupted', '', why, bytes)
      }
      this.#marking.set(id, end)
      void markDownload(finalPath, this).then(end)
    }

    if (heldFolder !== null && verdict !== true) {
      this.#hold(id, item, heldFolder, verdict, held, finish)
    } else {
      item.once('done', (_event, state) => {
        // Cancelled, and not by a folder it could not be saved in: the person did it.
        const why = state === 'cancelled' && !agentSaveFailed ? 'not-allowed' : 'failed'
        finish(state, item.getSavePath() || reservedPath || entry.savePath, why)
      })
    }

    this.#trim()
    if (agentSaveFailed) {
      if (this.#live.has(id)) item.cancel()
      if (this.#live.has(id)) {
        this.#scheduleSave()
        this.#notifyImmediate()
      }
      return
    }
    this.#scheduleSave()
    this.#notifyImmediate()

    if (reservedPath !== null) {
      notifyHumanStart()
    }
  }

  /** True, or the answer to come, on whether who started it may have the file. */
  #mayHandOut(start: Start, origin: string, name: string, signal: AbortSignal): true | Verdict {
    if (start.by === 'person') return true
    const byAgent = start.by === 'agent' ? start : undefined
    const page = byAgent?.page
    const tabId = page && !page.isDestroyed() ? page.id : undefined
    const isRetry = byAgent?.isRetry ?? false
    return this.#deps.mayDownload({ agent: byAgent?.agent, origin, name, tabId, isRetry }, signal)
  }

  /**
   * Hands the file over only once it has arrived and the person allowed it. However it ends first, its
   * question and its file end with it.
   */
  #hold(
    id: number,
    item: LiveDownload,
    folder: string,
    verdict: Verdict,
    question: AbortController,
    finish: Finish,
  ): void {
    let isAllowed = false
    let hasArrived = false
    const drop = (state: 'cancelled' | 'interrupted', why: NotDownloaded): void => {
      if (!this.#held.delete(id)) return
      question.abort()
      finish(state, '', why)
      item.cancel()
      this.#discard(folder)
    }
    let isMoving = false
    const handOver = async (): Promise<void> => {
      if (!isAllowed || !hasArrived || isMoving || this.#disposed || !this.#held.has(id)) return
      isMoving = true
      let path = ''
      const held = item.getSavePath()
      const report = (error: unknown): void => {
        console.error('Could not hand a download over:', codeOf(error))
      }
      // The yes was given: a profile closing now does not lose it. Only a copy to another disk is
      // too long to make while it closes.
      this.#marking.set(id, () => {
        if (!this.#marking.delete(id) || !this.#held.has(id)) return
        try {
          // One that closing could not mark is not handed over.
          const moved = isUnmarked(held) ? '' : this.#renameToAgent(held)
          if (moved === null) return
          this.#held.delete(id)
          finish(moved === '' ? 'interrupted' : 'completed', moved, 'failed', true)
          this.#discard(folder)
        } catch (error: unknown) {
          report(error)
        }
      })
      try {
        // Marked while nothing can reach it: a move keeps the mark.
        await markDownload(held, this)
        this.#marking.delete(id)
        if (this.#held.has(id) && !isUnmarked(held)) {
          path = await this.#moveToAgent(held, () => this.#held.has(id))
        }
      } catch (error: unknown) {
        report(error)
      }
      // Cancelled, removed or closed while it was on its way: nothing of it stays.
      if (!this.#held.delete(id)) {
        if (path !== '') this.#discard(path)
        return
      }
      finish(path === '' ? 'interrupted' : 'completed', path, 'failed', true)
      this.#discard(folder)
    }
    this.#held.set(id, () => {
      drop('cancelled', 'not-allowed')
    })
    item.once('done', (_event, state) => {
      if (state !== 'completed') {
        drop(state, 'failed')
        return
      }
      hasArrived = true
      void handOver()
    })
    verdict
      .then((yes) => {
        if (yes !== true) {
          drop('cancelled', yes === 'too-many' ? yes : 'not-allowed')
          return
        }
        isAllowed = true
        return handOver()
      })
      .catch((error: unknown) => {
        console.error('A held download was not settled:', codeOf(error))
      })
  }

  /** Where it went, under a free name; null when that is on another disk, where it must be copied. */
  #renameToAgent(held: string): string | null {
    const folder = this.#deps.agentFolder()
    mkdirSync(folder, { recursive: true })
    const path = freePath(folder, parse(held).base, RESERVED)
    try {
      renameWhenFree(held, path)
      return path
    } catch (error: unknown) {
      if (codeOf(error) !== 'EXDEV') throw error
      return null
    }
  }

  /** Empty when it is no longer wanted by the time it is there. */
  async #moveToAgent(held: string, isWanted: () => boolean): Promise<string> {
    const moved = this.#renameToAgent(held)
    if (moved !== null) return moved
    const folder = this.#deps.agentFolder()
    // Another disk: copied under a hidden name while the browser goes on, and given its own only
    // once it is whole and marked.
    // shortcut: a browser that stops in the middle leaves that hidden part; remove them at the
    // start if that ever matters.
    const part = join(folder, `.${randomUUID()}.part`)
    try {
      await copyFile(held, part, constants.COPYFILE_EXCL)
      await markDownload(part, this)
      if (!isWanted() || isUnmarked(part)) return ''
      const name = freePath(folder, parse(held).base, RESERVED)
      renameWhenFree(part, name)
      return name
    } finally {
      this.#discard(part)
    }
  }

  #discard(path: string): void {
    const options = { recursive: true, force: true }
    const report = (error: unknown): void => {
      console.error('A held download was not removed:', codeOf(error))
    }
    try {
      rmSync(path, options)
    } catch {
      // Windows keeps a file open for a moment after its download is cancelled.
      rm(path, { ...options, maxRetries: 10, retryDelay: 100 }).catch(report)
    }
  }

  #trim(): void {
    while (this.#items.length > MOST) {
      let drop = -1
      for (let index = this.#items.length - 1; index >= 0; index--) {
        const candidate = this.#items[index]
        if (candidate && !this.#isInFlight(candidate)) {
          drop = index
          break
        }
      }
      if (drop === -1) drop = this.#items.length - 1
      const [removed] = this.#items.splice(drop, 1)
      if (removed) this.#forget(removed.id)
    }
  }

  #save(): void {
    if (this.#saveTimer !== undefined) {
      clearTimeout(this.#saveTimer)
      this.#saveTimer = undefined
    }
    if (!this.#dirty) return
    writeJson(this.#path, this.#items)
    this.#dirty = false
  }

  #scheduleSave(): void {
    if (this.#disposed) return
    this.#dirty = true
    this.#saveTimer ??= setTimeout(() => {
      this.#saveTimer = undefined
      if (!this.#disposed) this.#save()
    }, SAVE_AFTER)
  }

  #notifyImmediate(): void {
    if (this.#disposed) return
    if (this.#progressTimer !== undefined) {
      clearTimeout(this.#progressTimer)
      this.#progressTimer = undefined
    }
    this.#lastNotify = Date.now()
    this.version++
    this.#onChange()
  }

  #notifyThrottled(): void {
    if (this.#disposed) return
    const wait = PROGRESS_THROTTLE - (Date.now() - this.#lastNotify)
    if (wait <= 0) {
      this.#notifyImmediate()
      return
    }
    this.#progressTimer ??= setTimeout(() => {
      this.#progressTimer = undefined
      if (!this.#disposed) this.#notifyImmediate()
    }, wait)
  }
}
