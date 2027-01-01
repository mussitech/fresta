import {
  webFrameMain,
  type Event as ElectronEvent,
  type Input,
  type Rectangle,
  type WebContents,
  type WebFrameMain,
} from 'electron'
import { isWebOrigin } from '../../shared/address.ts'
import {
  agentMarkIn,
  type AgentMark,
  type FieldKind,
  type Fill,
  type FillOffer,
  type LoginInfo,
} from '../../shared/logins.ts'
import type { ClockWarning } from '../../shared/types.ts'
import { DropList, heightOf } from '../drop-list.ts'
import { HIDDEN } from '../hidden.ts'
import type { CodeGenerator } from './one-time-code.ts'
import { freshCode } from './server-time.ts'
import type { Vault } from './vault.ts'

const MIN_WIDTH = 300
const MAX_WIDTH = 420
const MAX_ROWS = 5
const FOOTER = 41
/** The line that a row with a word about an agent has on top of the others. */
const MARK_LINE = 14
/** Nobody can read the list faster: neither a double click nor keys a page asked for choose. */
const READY_AFTER = 300
const FRAME_BOX_TIMEOUT = 150

const KINDS: readonly unknown[] = ['username', 'password', 'code'] satisfies FieldKind[]
const isKind = (value: unknown): value is FieldKind => KINDS.includes(value)

interface Point {
  x: number
  y: number
}

interface Offered extends Omit<FillOffer, 'marks'> {
  page: WebContents
  frame: WebFrameMain
  origin: string
  list: DropList
  at: number
}

interface PendingFill {
  page: WebContents
  frame: WebFrameMain
  origin: string
}

interface PendingOffer {
  seq: number
  page: WebContents
  frame: WebFrameMain
}

interface PendingBoxRequest {
  page: WebContents
  frame: WebFrameMain
  timer: NodeJS.Timeout
  resolve: (point: Point | null) => void
}

/** Where a page is inside the window, or null when saved accounts have no place in it. */
type PlaceOf = (page: WebContents) => Rectangle | null
/** Which drop-list view belongs to `page`'s host window. */
type ListFor = (page: WebContents) => DropList | null

function isLiveFrame(frame: WebFrameMain | null | undefined): frame is WebFrameMain {
  return frame !== null && frame !== undefined && !frame.isDestroyed() && !frame.detached
}

function ancestorsOf(frame: WebFrameMain): WebFrameMain[] | null {
  const result: WebFrameMain[] = []
  for (let current = frame.parent; current !== null; current = current.parent) {
    if (!isLiveFrame(current)) return null
    result.push(current)
  }
  return result
}

function isAncestorOf(candidate: WebFrameMain, frame: WebFrameMain): boolean {
  if (!isLiveFrame(frame)) return false
  for (let current = frame.parent; current !== null; current = current.parent) {
    if (!isLiveFrame(current)) return false
    if (current === candidate || current.frameTreeNodeId === candidate.frameTreeNodeId) return true
  }
  return false
}

function matchesFrameOrAncestor(
  navigated: WebFrameMain | undefined,
  isMainFrame: boolean,
  target: WebFrameMain,
): boolean {
  if (isMainFrame || !isLiveFrame(target)) return true
  if (!navigated) return false
  for (let current: WebFrameMain | null = target; current !== null; current = current.parent) {
    if (!isLiveFrame(current)) return true
    if (current === navigated || current.frameTreeNodeId === navigated.frameTreeNodeId) return true
  }
  return false
}

function parsePoint(value: unknown): Point | null {
  if (typeof value !== 'object' || value === null || !('x' in value) || !('y' in value)) {
    return null
  }
  const { x, y } = value
  return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)
    ? { x, y }
    : null
}

function parseBox(value: unknown): Rectangle | null {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('x' in value) ||
    !('y' in value) ||
    !('width' in value) ||
    !('height' in value)
  ) {
    return null
  }
  const { x, y, width, height } = value
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    ![x, y, width, height].every(Number.isFinite)
  ) {
    return null
  }
  return { x, y, width, height }
}

function isInsidePlace(rect: Rectangle, place: Rectangle): boolean {
  if (rect.width <= 0 || rect.height <= 0) return false
  return (
    rect.x >= place.x &&
    rect.x < place.x + place.width &&
    rect.y >= place.y &&
    rect.y < place.y + place.height
  )
}

/**
 * The accounts of the site, next to its sign-in field, for the person.
 * The page only says where the field is: choosing happens here, out of its reach.
 */
export class LoginFiller {
  readonly #vault: Vault
  readonly #listFor: ListFor
  readonly #placeOf: PlaceOf
  readonly #onChange: () => void
  readonly #onClockSkew: (warning: ClockWarning | null) => void
  readonly #boxRequests = new Map<number, PendingBoxRequest>()
  #offered: Offered | null = null
  #pendingOffer: PendingOffer | null = null
  #pendingFill: PendingFill | null = null
  #navPage: WebContents | null = null
  #offerSeq = 0
  #fillSeq = 0
  #boxReqSeq = 0
  #disposed = false

  constructor(
    vault: Vault,
    listFor: ListFor,
    placeOf: PlaceOf,
    onChange: () => void,
    onClockSkew: (warning: ClockWarning | null) => void = () => undefined,
  ) {
    this.#vault = vault
    this.#listFor = listFor
    this.#placeOf = placeOf
    this.#onChange = onChange
    this.#onClockSkew = onClockSkew
  }

  handleLoginField(sender: WebContents, senderFrame: WebFrameMain | null, raw: unknown): void {
    if (this.#disposed) return
    const frame = senderFrame
    if (!isLiveFrame(frame)) return
    if (raw !== null && typeof raw === 'object' && 'kind' in raw && 'box' in raw) {
      const box = parseBox(raw.box)
      if (!box) return
      void this.#offer(sender, frame, raw.kind, box)
      return
    }
    if (raw !== null) return
    if (
      this.#pendingOffer &&
      sender === this.#pendingOffer.page &&
      frame === this.#pendingOffer.frame
    ) {
      this.#cancelPendingOffer()
    }
    if (this.#offered && sender === this.#offered.page && frame === this.#offered.frame) {
      this.close()
    }
    if (
      this.#pendingFill &&
      sender === this.#pendingFill.page &&
      frame === this.#pendingFill.frame
    ) {
      this.#cancelPendingFill()
    }
  }

  handleFrameBoxResult(sender: WebContents, senderFrame: WebFrameMain | null, raw: unknown): void {
    if (this.#disposed) return
    if (typeof raw !== 'object' || raw === null || !('reqId' in raw) || !('point' in raw)) return
    if (typeof raw.reqId !== 'number') return
    const pending = this.#boxRequests.get(raw.reqId)
    if (!pending) return
    if (sender !== pending.page || senderFrame !== pending.frame) return
    this.#boxRequests.delete(raw.reqId)
    clearTimeout(pending.timer)
    pending.resolve(parsePoint(raw.point))
  }

  handleAncestorScroll(sender: WebContents, senderFrame: WebFrameMain | null): void {
    if (this.#disposed) return
    const frame = senderFrame
    if (!isLiveFrame(frame)) return
    if (
      this.#pendingOffer &&
      sender === this.#pendingOffer.page &&
      isAncestorOf(frame, this.#pendingOffer.frame)
    ) {
      this.#cancelPendingOffer()
    }
    if (
      this.#offered &&
      sender === this.#offered.page &&
      isAncestorOf(frame, this.#offered.frame)
    ) {
      this.close()
    }
    if (
      this.#pendingFill &&
      sender === this.#pendingFill.page &&
      isAncestorOf(frame, this.#pendingFill.frame)
    ) {
      this.#cancelPendingFill()
    }
  }

  handleFrameDismiss(sender: WebContents, senderFrame: WebFrameMain | null): void {
    if (this.#disposed) return
    const frame = senderFrame
    if (!isLiveFrame(frame)) return
    if (
      this.#pendingOffer &&
      sender === this.#pendingOffer.page &&
      frame !== this.#pendingOffer.frame
    ) {
      this.#cancelPendingOffer()
    }
    if (this.#offered && sender === this.#offered.page && frame !== this.#offered.frame) {
      this.close()
    }
    if (
      this.#pendingFill &&
      sender === this.#pendingFill.page &&
      frame !== this.#pendingFill.frame
    ) {
      this.#cancelPendingFill()
    }
  }

  get offer(): FillOffer | null {
    if (!this.#offered) return null
    const { kind, logins, chosen } = this.#offered
    return { kind, logins, chosen, marks: this.#marks(logins) }
  }

  /** What the list says an agent had to do with each of the offered accounts. */
  #marks(logins: LoginInfo[]): Partial<Record<string, AgentMark>> {
    const markOf = agentMarkIn(this.#vault.list())
    return Object.fromEntries(
      logins.flatMap((login) => {
        const mark = markOf(login)
        return mark ? [[login.id, mark]] : []
      }),
    )
  }

  /** Leaves with the page it belongs to. */
  check(): void {
    if (this.#disposed) return
    if (this.#offered && !this.#isStill(this.#offered)) this.close()
    else if (
      this.#pendingFill &&
      !this.#isTargetStill(
        this.#pendingFill.page,
        this.#pendingFill.frame,
        this.#pendingFill.origin,
      )
    ) {
      this.#cancelPendingFill()
    }
  }

  close(): void {
    this.#cancelPendingOffer()
    this.#fillSeq++
    this.#pendingFill = null
    if (this.#offered) this.#closeOffered()
    else this.#syncNavWatch()
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    this.close()
  }

  #isDisposed(): boolean {
    return this.#disposed
  }

  /** Closes the active offer, pending offer, or pending fill only when `match(page)` holds. */
  closeWhere(match: (page: WebContents) => boolean): void {
    if (this.#pendingOffer && match(this.#pendingOffer.page)) this.#cancelPendingOffer()
    if (this.#pendingFill && match(this.#pendingFill.page)) this.#cancelPendingFill()
    if (this.#offered && match(this.#offered.page)) this.#closeOffered()
  }

  /** Closes the active offer or pending fill only when it belongs to `page`. */
  closeFor(page: WebContents): void {
    this.closeWhere((candidate) => candidate === page)
  }

  fill(id: string): void {
    if (this.#disposed) return
    const offered = this.#offered
    if (!offered || Date.now() - offered.at < READY_AFTER) return
    this.close()
    if (this.#isDisposed()) return
    if (!this.#isStill(offered) || !offered.logins.some((login) => login.id === id)) return
    const { page, frame, origin, kind } = offered
    const { username, password, code } = this.#vault.reveal(id)
    const seq = ++this.#fillSeq
    this.#pendingFill = null
    if (kind === 'code') {
      if (!code) return
      this.#pendingFill = { page, frame, origin }
      this.#syncNavWatch()
      void this.#fillCode(offered, code, seq).catch((error: unknown) => {
        console.error('2FA fill failed:', error)
      })
      return
    }
    const fill: Fill = { origin, username, password, code: '' }
    this.#sendFill(page, frame, fill)
  }

  async #fillCode(offered: Offered, code: CodeGenerator, seq: number): Promise<void> {
    const { page, frame, origin } = offered
    try {
      const skews: (ClockWarning | null)[] = []
      const { code: value } = await freshCode(code, origin, {
        fetchFn: (url, init) =>
          page.isDestroyed()
            ? Promise.reject(new Error('Page closed'))
            : page.session.fetch(url, init),
        onSkew: (warning) => {
          skews.push(warning)
        },
      })
      if (this.#isDisposed() || seq !== this.#fillSeq || !this.#isStill(offered)) return
      for (const warning of skews) {
        this.#onClockSkew(warning)
        if (this.#isDisposed() || seq !== this.#fillSeq || !this.#isStill(offered)) return
      }
      this.#sendFill(page, frame, { origin, username: '', password: '', code: value })
    } finally {
      if (seq === this.#fillSeq) {
        this.#pendingFill = null
        this.#syncNavWatch()
      }
    }
  }

  #closeOffered(): void {
    if (!this.#offered) return
    const { page, list } = this.#offered
    this.#offered = null
    if (!page.isDestroyed()) page.off('before-input-event', this.#onKey)
    list.hide()
    this.#syncNavWatch()
    if (!this.#disposed) this.#onChange()
  }

  #sendFill(page: WebContents, frame: WebFrameMain, fill: Fill): void {
    if (page.isDestroyed() || !isLiveFrame(frame) || frame.origin !== fill.origin) return
    if (!HIDDEN) page.focus()
    if (page.isDestroyed() || !isLiveFrame(frame) || frame.origin !== fill.origin) return
    try {
      frame.send('fill-login', fill)
    } catch {
      // The frame may crash or detach while focusing the page.
    }
  }

  #isTargetStill(page: WebContents, frame: WebFrameMain, origin: string): boolean {
    return (
      !page.isDestroyed() &&
      isLiveFrame(frame) &&
      frame.origin === origin &&
      this.#placeOf(page) !== null
    )
  }

  #isStill({ page, frame, origin }: Offered): boolean {
    return this.#isTargetStill(page, frame, origin)
  }

  #finishPendingOffer(seq: number): void {
    if (this.#pendingOffer?.seq === seq) this.#pendingOffer = null
  }

  #cancelPendingOffer(): void {
    this.#offerSeq++
    this.#pendingOffer = null
    for (const [reqId, pending] of this.#boxRequests) {
      clearTimeout(pending.timer)
      this.#boxRequests.delete(reqId)
      pending.resolve(null)
    }
  }

  #cancelPendingFill(): void {
    this.#fillSeq++
    this.#pendingFill = null
    this.#syncNavWatch()
  }

  #syncNavWatch(): void {
    const wanted = this.#offered?.page ?? this.#pendingFill?.page ?? null
    if (this.#navPage === wanted) return
    if (this.#navPage && !this.#navPage.isDestroyed()) {
      this.#navPage.off('did-frame-navigate', this.#onFrameNavigate)
    }
    this.#navPage = wanted
    if (wanted && !wanted.isDestroyed()) {
      wanted.on('did-frame-navigate', this.#onFrameNavigate)
    }
  }

  #requestFrameBox(page: WebContents, ancestor: WebFrameMain): Promise<Point | null> {
    if (this.#disposed || page.isDestroyed() || !isLiveFrame(ancestor)) return Promise.resolve(null)
    const reqId = ++this.#boxReqSeq
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#boxRequests.delete(reqId)
        resolve(null)
      }, FRAME_BOX_TIMEOUT)
      this.#boxRequests.set(reqId, { page, frame: ancestor, timer, resolve })
      try {
        ancestor.send('page-frame-box', reqId)
      } catch {
        clearTimeout(timer)
        this.#boxRequests.delete(reqId)
        resolve(null)
      }
    })
  }

  async #offer(
    page: WebContents,
    frame: WebFrameMain,
    kind: unknown,
    box: Rectangle,
  ): Promise<void> {
    if (this.#isDisposed() || page.isDestroyed() || !isLiveFrame(frame)) return
    const place = this.#placeOf(page)
    const { origin } = frame
    if (!place || !isKind(kind) || !isWebOrigin(origin)) return
    if (box.width <= 0 || box.height <= 0) return
    const logins = this.#vault
      .list(origin)
      .filter((login) =>
        kind === 'code' ? login.hasCode : kind === 'username' || login.kind === 'password',
      )
    if (logins.length === 0) {
      if (
        this.#pendingOffer &&
        this.#pendingOffer.page === page &&
        this.#pendingOffer.frame === frame
      ) {
        this.#cancelPendingOffer()
      }
      if (this.#offered && this.#offered.page === page && this.#offered.frame === frame) {
        this.close()
      }
      if (
        this.#pendingFill &&
        this.#pendingFill.page === page &&
        this.#pendingFill.frame === frame
      ) {
        this.#cancelPendingFill()
      }
      return
    }

    const ancestors = frame.parent !== null ? ancestorsOf(frame) : []
    if (!ancestors || (frame.parent !== null && ancestors.length === 0)) return

    this.close()
    const seq = ++this.#offerSeq

    let x = box.x
    let y = box.y
    if (ancestors.length > 0) {
      this.#pendingOffer = { seq, page, frame }
      const offsets = await Promise.all(
        ancestors.map((ancestor) => this.#requestFrameBox(page, ancestor)),
      )
      this.#finishPendingOffer(seq)
      if (this.#isDisposed() || seq !== this.#offerSeq) return
      for (const offset of offsets) {
        if (!offset) return
        x += offset.x
        y += offset.y
      }
    }

    if (this.#isDisposed() || seq !== this.#offerSeq) return
    const currentPlace = this.#placeOf(page)
    if (!currentPlace || !this.#isTargetStill(page, frame, origin)) return

    const zoom = page.getZoomFactor()
    const sx = x * zoom
    const sy = y * zoom
    const sw = box.width * zoom
    const sh = box.height * zoom
    if (![sx, sy, sw, sh].every(Number.isFinite)) return

    const rect: Rectangle = {
      x: currentPlace.x + sx,
      y: currentPlace.y + sy,
      width: sw,
      height: sh,
    }
    if (!isInsidePlace(rect, currentPlace)) return

    const list = this.#listFor(page)
    if (!list) return

    const offer: Offered = { page, frame, origin, list, kind, logins, chosen: -1, at: Date.now() }
    this.#offered = offer
    page.on('before-input-event', this.#onKey)
    this.#syncNavWatch()
    this.#onChange()
    if (this.#offered !== offer) return
    const shown = list.show(
      {
        x: rect.x,
        y: rect.y,
        width: Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, rect.width)),
        height: rect.height,
      },
      heightOf(Math.min(MAX_ROWS, logins.length)) +
        Object.keys(this.#marks(logins.slice(0, MAX_ROWS))).length * MARK_LINE +
        FOOTER,
      currentPlace,
    )
    if (!shown && this.#offered === offer) this.close()
  }

  readonly #onFrameNavigate = (
    _event: ElectronEvent,
    _url: string,
    _code: number,
    _status: string,
    isMainFrame: boolean,
    frameProcessId: number,
    frameRoutingId: number,
  ): void => {
    if (this.#disposed) return
    const navigated = webFrameMain.fromId(frameProcessId, frameRoutingId)
    if (this.#offered && matchesFrameOrAncestor(navigated, isMainFrame, this.#offered.frame)) {
      this.close()
      return
    }
    if (
      this.#pendingFill &&
      matchesFrameOrAncestor(navigated, isMainFrame, this.#pendingFill.frame)
    ) {
      this.#cancelPendingFill()
    }
  }

  /** The keyboard stays in the field, so its keys are read before the page gets them. */
  readonly #onKey = (event: { preventDefault: () => void }, { type, key }: Input): void => {
    if (this.#disposed) return
    const offered = this.#offered
    if (!offered || type !== 'keyDown') return
    if (key === 'Tab') {
      this.close()
      return
    }
    const count = offered.logins.length
    if (key === 'ArrowDown') offered.chosen = (offered.chosen + 1) % count
    else if (key === 'ArrowUp') offered.chosen = (Math.max(offered.chosen, 0) + count - 1) % count
    else if (key === 'Escape') this.close()
    else if (key === 'Enter') {
      const login = offered.logins[offered.chosen]
      if (!login) return
      this.fill(login.id)
    } else return
    event.preventDefault()
    this.#onChange()
  }
}
