import { createHash, randomBytes } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { isWebOrigin } from '../../shared/address.ts'
import { findCodes, type Codes } from '../../shared/find-codes.ts'
import { sleep } from '../sleep.ts'
import { AgentError, PersonHasControl } from './agent-error.ts'
import {
  dropPointFor,
  formatActionFeedback,
  pngDimensions,
  type ClickResult,
  type DragResult,
  type DropAxis,
  type DropPosition,
  type Screenshot,
  type TypeResult,
} from './click-screenshot.ts'
import { PageChanged, pictureCovered, type CoverTarget, type Passwords } from './cover.ts'
import type { CursorLook, Point } from './cursor-script.ts'
import { isCaptchaUrl, isInternalNonWebUrl, type FramePolicy } from './frame-policy.ts'
import { InputProofs, type Context, type Proof } from './input-proof.ts'
import { keyStepsForText, parseKey, type KeyPress, type KeyStep } from './keys.ts'
import {
  isBlankOrSrcdocUrl,
  mapPointInBox,
  PageFrames,
  type Effect,
  type Frame,
  type FramePolicyConfig,
  type OwnerInfo,
} from './page-frames.ts'
import { ROW_MARK } from './page-script.ts'
import type {
  ActionContext,
  CodeShape,
  FocusedTarget,
  FrameReadLine,
  FrameReadOptions,
  FrameReadResult,
  InputMode,
  LocateScroll,
  NewPasswordView,
  PageTools,
  ReadOptions,
  Target,
} from './page-script.ts'
import { fillNewPassword, newPasswordForm, type NewPassword } from './new-password.ts'
import { signIn, signInSites, type Credentials, type Hands, type SignIn } from './sign-in.ts'
import { TYPING_PAUSE, typedSteps } from './typing.ts'

const LOAD_TIMEOUT = 20_000
const COMMAND_TIMEOUT = 15_000
const KEPT_PROBLEMS = 50
/** Far more than is shown: passwords are hidden first, and only then is it cut. */
const LONGEST_PROBLEM = 100_000
/** Long enough to see the press before the page reacts to it. */
const TAP = 110
const SCROLL_STEPS = 18
const ANCESTOR_SCROLL_PAUSE = 80
/** A frame that is slow to be set up must not hold the input. */
const SESSION_WAIT = 1000

const MAX_FRAMES = 8
const MAX_FRAME_DEPTH = 3
const MAX_ROOT_NODES = 6000
const MAX_FRAME_NODES = 1500
const FRAME_READ_TIMEOUT = 1500
const MAX_FRAME_CHARS = 8000
const MAX_TOTAL_CHARS = 48_000

/** The frame that must get a press, and how to find its target again once it is drawn. */
export interface Aim {
  wanted?: Frame
  relocate?: () => Promise<Point>
}

interface ClickOptions extends Aim {
  double?: boolean
  acceptDialogs?: boolean
  settleMs?: number
}

/** Where a key must go, what must still hold when it is sent, and what an error says. */
export interface KeyTarget {
  wanted?: Frame
  /** Throws, or answers false to send nothing. */
  stillWanted?: () => Promise<unknown>
  undone?: string
  /** Of the keys sent before in the same step: their document must get this one too. */
  proof?: Proof
}

const TYPED_NOT_SENT = 'The text was typed, Enter was not pressed'

export interface PageDebugger {
  on(event: 'detach', listener: () => void): unknown
  on(
    event: 'message',
    listener: (event: unknown, method: string, params: unknown, sessionId?: string) => void,
  ): unknown
  attach(protocolVersion?: string): void
  isAttached(): boolean
  sendCommand(method: string, params?: object, sessionId?: string): Promise<unknown>
}

export interface AgentWebContents {
  readonly debugger: PageDebugger
  loadURL(url: string): Promise<void>
  isDestroyed(): boolean
  isLoading(): boolean
  isLoadingMainFrame(): boolean
}

export interface AgentReadOptions extends ReadOptions {
  /**
   * See `FrameReadOptions.plain`: then no line of the browser is written, and `missed` is called
   * if a part of the page was not read.
   */
  plain?: { missed: () => void }
  /** Redacts secrets BEFORE whole-line character truncation so partial secrets never leak. */
  hideSecrets?: (text: string) => string
}

interface Driver {
  readonly title: string
  readonly color: string
  readonly doing: string | null
  readonly paused: boolean
}

interface ProtocolEvents {
  'Page.javascriptDialogOpening': { type: string; message: string; defaultPrompt?: string }
  'Page.fileChooserOpened': { backendNodeId?: number; frameId?: string }
  'Page.frameNavigated': {
    frame?: {
      id?: string
      parentId?: string
      url?: string
      securityOrigin?: string
      loaderId?: string
    }
  }
  'Page.frameDetached': { frameId?: string }
  'Runtime.exceptionThrown': {
    exceptionDetails: { text: string; exception?: { description?: string } }
  }
  'Runtime.consoleAPICalled': {
    type: string
    args: { value?: string | number | boolean | null; description?: string }[]
  }
  'Runtime.executionContextCreated': { context?: unknown }
  'Runtime.executionContextDestroyed': {
    executionContextId?: number
    executionContextUniqueId?: unknown
  }
  'Runtime.executionContextsCleared': object
  'Target.attachedToTarget': { sessionId: string }
  'Target.detachedFromTarget': { sessionId: string }
  'Network.responseReceived': { response: { url: string; status: number } }
}

interface FileChooserEvent {
  backendNodeId: number
  sessionId: string | undefined
  frameId: string | undefined
}

interface PendingFileChooser {
  watchedFrameIds: ReadonlySet<string>
  watchedSessions: ReadonlySet<string>
  onEvent: (event: FileChooserEvent) => void
  abort: (reason: string) => void
}

interface FrameChainStep {
  frameId: string
  session: string | undefined
}

interface RefEntry {
  frameId: string
  session: string | undefined
  localRef: number
  origin: string
  loaderId: string | undefined
  frameChain: FrameChainStep[]
}

interface ResolvedRef {
  entry: RefEntry
  frame: Frame
  policy: Extract<FramePolicy, { action: 'allow' }>
}

interface FocusedChainStep {
  frame: Frame
  effectiveOrigin: string
  owner?: { src: string; sandboxed: boolean }
}

interface ResolvedFocusedTarget {
  frame: Frame
  chain: FocusedChainStep[]
  effectiveOrigin: string
  owner?: { src: string; sandboxed: boolean }
  label: string
  inputMode: InputMode
  selectBeforeKeys: boolean
  targetToken: number
  isSpinbutton: boolean
}

function isVisibleFrameOwner(owner: OwnerInfo | null): owner is OwnerInfo {
  return (
    owner !== null &&
    owner.visible &&
    !owner.displayHidden &&
    !owner.opacityHidden &&
    !owner.inertOrHidden &&
    !owner.clippedOut &&
    !owner.isOffscreenTracker &&
    owner.width >= 24 &&
    owner.height >= 24
  )
}

interface LayoutMetrics {
  cssLayoutViewport?: {
    pageX?: number
    pageY?: number
    clientWidth?: number
    clientHeight?: number
  }
  layoutViewport?: { pageX?: number; pageY?: number; clientWidth?: number; clientHeight?: number }
  cssVisualViewport?: { pageX?: number; pageY?: number }
  visualViewport?: { pageX?: number; pageY?: number }
  cssContentSize?: { width?: number; height?: number }
  contentSize?: { width?: number; height?: number }
}

const wholePx = (value: number | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.round(value) || 0 : 0

export interface DragOptions {
  fromRef?: number
  toRef?: number
  position?: DropPosition
  fromX?: number
  fromY?: number
  toX?: number
  toY?: number
  steps?: number
}

/** How many times `part`, which is not empty, is in `text`, also over itself. */
function timesIn(text: string, part: string): number {
  let times = 0
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1)) times += 1
  return times
}

export { pngDimensions, type ClickResult, type DragResult, type Screenshot, type TypeResult }

/** How far a scroll has gone after each step, slow at both ends. */
function easedSteps(distance: number): number[] {
  return Array.from({ length: SCROLL_STEPS }, (_, index) => {
    const time = (index + 1) / SCROLL_STEPS
    return Math.round(distance * time ** 2 * (3 - 2 * time))
  })
}

/** Letting go of a button or a key ends a press, which the page must not be left with. */
const RELEASES: ReadonlySet<unknown> = new Set(['mouseReleased', 'keyUp'])

/** What a command does to the page. The page tools, which are all run one way, say it themselves. */
function effectOfCommand(method: string, params: object): Effect {
  if (method === 'DOM.setFileInputFiles') return 'acts'
  if (!method.startsWith('Input.')) return 'reads'
  return RELEASES.has(Reflect.get(params, 'type')) ? 'ends' : 'acts'
}

/** The last way on when the browser cannot do it. Not for password or card fields. */
export const TYPE_IT =
  'Only if the person asked you for this code, and the message is from the site that asks, you may type it with type_text. Otherwise use ask_human.'

function codeRefusal(ref: number, why: 'forbidden' | 'not-a-code-field'): AgentError {
  if (why === 'forbidden') {
    return new AgentError(
      `[${ref}] is a password or card field: a code from a message never goes there, and nothing was filled. Give \`into\` the code field, or use ask_human.`,
    )
  }
  return new AgentError(
    `[${ref}] is not a code field that the browser knows, and nothing was filled. Give \`into\` the code field, or the first of its boxes. If [${ref}] is the field that asks for the code: ${TYPE_IT}`,
  )
}

function staleRefError(ref: number): AgentError {
  return new AgentError(`[${ref}] is no longer on the page: call read_page again.`)
}

function normalizeSession(sessionId?: string): string | undefined {
  return typeof sessionId === 'string' && sessionId !== '' ? sessionId : undefined
}

function isFrameReadResult(value: unknown): value is FrameReadResult {
  if (typeof value !== 'object' || value === null) return false
  const text: unknown = Reflect.get(value, 'text')
  const lines: unknown = Reflect.get(value, 'lines')
  const refCount: unknown = Reflect.get(value, 'refCount')
  const frames: unknown = Reflect.get(value, 'frames')
  return (
    typeof text === 'string' &&
    Array.isArray(lines) &&
    typeof refCount === 'number' &&
    Array.isArray(frames)
  )
}

function truncateLines(
  lines: readonly FrameReadLine[],
  maxChars: number,
): { lines: FrameReadLine[]; droppedRefs: number[]; truncated: boolean } {
  const kept: FrameReadLine[] = []
  const droppedRefs: number[] = []
  let total = 0
  let truncated = false
  for (const line of lines) {
    const nextLen = total + (kept.length > 0 ? 1 : 0) + line.text.length
    if (!truncated && nextLen <= maxChars) {
      kept.push(line)
      total = nextLen
    } else {
      truncated = true
      for (const ref of line.refs) droppedRefs.push(ref)
    }
  }
  return { lines: kept, droppedRefs, truncated }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined
  const tooLate = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      resolve(null)
    }, ms)
  })
  return Promise.race([promise.catch(() => null), tooLate]).finally(() => {
    clearTimeout(timer)
  })
}

function frameChainOf(frame: Frame): Frame[] {
  const chain: Frame[] = []
  for (let current: Frame | null = frame; current !== null; current = current.parent) {
    chain.push(current)
  }
  chain.reverse()
  return chain
}

/** Drives one tab from inside the browser: no system mouse, no keyboard, no focus. */
export class AgentPage {
  readonly #page: AgentWebContents
  readonly #driver: Driver
  readonly #onAct: () => void
  readonly #isWatched: () => boolean
  readonly #frames: PageFrames
  readonly #proofs: InputProofs
  #refs = new Map<number, RefEntry>()
  #cursor: Point | null = null
  #cursorShown = false
  #ready: Promise<void> | null = null
  #queue: Promise<unknown> = Promise.resolve()
  #notes: string[] = []
  #problems: string[] = []
  #acceptDialogs = true
  #acting = 0
  /** Steps under way: a dialog answered during one is answered by the agent. */
  #stepping = 0
  #resting = false
  #fileChooser: PendingFileChooser | null = null
  readonly #enablingSessions = new Set<Promise<void>>()
  #pendingCursor: Promise<void> | null = null

  /** `isWatched` tells whether the person sees the page: only then is movement worth its time. */
  constructor(
    page: AgentWebContents,
    driver: Driver,
    isWatched: () => boolean,
    policy: FramePolicyConfig = {},
    /**
     * Called by `act`, right before the agent does something to the page that it may answer: input,
     * files, a navigation, a choice. Never for reading it: what follows is then not the agent's doing.
     */
    onAct: () => void = () => undefined,
  ) {
    this.#onAct = onAct
    this.#page = page
    this.#letPersonAnswer()
    this.#driver = driver
    this.#isWatched = isWatched
    this.#frames = new PageFrames(
      (method, params, session, effect) => this.#send(method, params, session, effect),
      policy,
    )
    this.#proofs = new InputProofs(
      (method, params, session) => this.#send(method, params, session),
      async () => {
        await Promise.race([Promise.all(this.#enablingSessions), sleep(SESSION_WAIT)])
        return this.#frames.all()
      },
    )
    page.debugger.on('detach', () => {
      this.#proofs.reset()
      this.#ready = null
      this.#cursorShown = false
      this.#frames.reset()
      this.#refs.clear()
      this.#fileChooser?.abort('Upload cancelled: the tab disconnected before selecting a file.')
    })
    page.debugger.on('message', (_event, method, params: unknown, sessionId?: string) => {
      this.#onEvent(method, params, normalizeSession(sessionId))
    })
  }

  /** Whether input reaching the page now comes from the agent and not from the person. */
  get acting(): boolean {
    return this.#acting > 0
  }

  /** Runs one step at a time, and adds what happened on the page to its answer. */
  do<Result>(step: () => Promise<Result>): Promise<Result> {
    return this.#enqueue(async () => {
      this.#mustDrive()
      await this.#showCursor()
      return step()
    })
  }

  /**
   * The one way to act on the page: refuses when the person has it, and records the agent, with
   * nothing between that and the act. So no act can go on after the person took the page, and none
   * is taken for theirs. `act` must do it before it returns.
   */
  act<Result>(act: () => Result): Result {
    this.#mustDrive()
    this.#onAct()
    return act()
  }

  /**
   * Finishes what an act began, as a button let go or a password taken out of its field: never
   * refused, and the agent's only while it has the page. What the person pressed stays theirs.
   */
  #end<Result>(end: () => Result): Result {
    if (!this.#isWithPerson) this.#onAct()
    return end()
  }

  /** The person may take the page while steps wait for their turn, or in the middle of one. */
  #mustDrive(): void {
    if (this.#isWithPerson) {
      throw new PersonHasControl()
    }
  }

  #enqueue<Result>(step: () => Promise<Result>): Promise<Result> {
    const run = this.#queue.then(async () => {
      await this.#attach()
      this.#stepping++
      const result = await step().finally(() => this.#stepping--)
      // The step may have led to another page, which does not have the cursor yet.
      void this.#showCursor()
      return result
    })
    this.#queue = run.catch(() => undefined)
    return run
  }

  /** Goes back or forward, or reloads. */
  async move(step: () => void): Promise<void> {
    this.act(step)
    this.#refs.clear()
    await this.settle()
  }

  /** `starting` is called only if the agent may go there, right before it does. */
  async navigate(url: string, starting: () => void = () => undefined): Promise<void> {
    const loading = this.act(() => {
      starting()
      return this.#page.loadURL(url)
    })
    this.#refs.clear()
    this.#cursorShown = false
    this.#frames.clearWorlds()
    void loading.catch(() => {
      // The tab records why; `summary` reports it.
    })
    await this.settle()
    this.#frames.clearWorlds()
    await this.#showCursor()
  }

  /** Waits for the page to stop loading, within a limit: some pages never do. */
  async settle(initialMs = 150): Promise<void> {
    await sleep(initialMs)
    const deadline = Date.now() + LOAD_TIMEOUT
    while (!this.#page.isDestroyed() && this.#page.isLoadingMainFrame() && Date.now() < deadline) {
      await sleep(100)
    }
  }

  /** While its agent is away the page is an ordinary one for the person. */
  rest(): Promise<void> {
    this.#resting = true
    this.#ready = null
    const run = this.#queue.then(async () => {
      while (this.#enablingSessions.size > 0) {
        await Promise.all([...this.#enablingSessions])
      }
      if (this.#pendingCursor) {
        await this.#pendingCursor
      }
      if (this.#page.isDestroyed() || !this.#page.debugger.isAttached()) {
        this.#ready = null
        return
      }
      if (this.#cursorShown) {
        await this.#call('showCursor', false).catch(() => undefined)
        this.#cursorShown = false
      }
      const sessions: (string | undefined)[] = [undefined, ...this.#frames.sessions()]
      await Promise.all([
        ...sessions.flatMap((session) => [
          this.#send('Page.setInterceptFileChooserDialog', { enabled: false }, session).catch(
            () => undefined,
          ),
          this.#send('Emulation.setFocusEmulationEnabled', { enabled: false }, session).catch(
            () => undefined,
          ),
          this.#send('DOM.disable', {}, session).catch(() => undefined),
          this.#send('Runtime.disable', {}, session).catch(() => undefined),
        ]),
        this.#send('Network.disable').catch(() => undefined),
      ])
      this.#frames.clearWorlds()
      this.#proofs.reset()
      this.#ready = null
    })
    this.#queue = run.catch(() => undefined)
    return run
  }

  resume(): void {
    this.#resting = false
    // The next step switches on again what `rest` switched off.
    this.#ready = null
  }

  /** Resolves the effective security origin of the frame that owns `ref`. */
  async originOf(ref: number): Promise<string> {
    const { policy } = await this.#resolveRef(ref)
    return policy.effectiveOrigin
  }

  async read(options?: AgentReadOptions): Promise<string> {
    const preserveRefs = options?.preserveRefs === true
    const redact = options?.hideSecrets ?? ((text: string) => text)
    const nonce = randomBytes(8).toString('hex')
    const markerPrefix = `\0FRESTA_FRAME_${nonce}:`

    const allFrames = await this.#frames.all()
    const root = allFrames.find((frame) => frame.parent === null)
    if (!root) {
      if (!preserveRefs) this.#refs.clear()
      return ''
    }

    const rootPolicy = this.#frames.classify(root)
    if (rootPolicy.action !== 'allow') {
      if (!preserveRefs) this.#refs.clear()
      options?.plain?.missed()
      return rootPolicy.action === 'captcha' ? '[captcha frame — call ask_human]' : ''
    }

    const childrenByParent = new Map<string, Frame[]>()
    for (const frame of allFrames) {
      if (!frame.parent) continue
      const list = childrenByParent.get(frame.parent.id)
      if (list) list.push(frame)
      else childrenByParent.set(frame.parent.id, [frame])
    }

    let nextRef = 1
    let visibleFrameCount = 0
    const pendingRefs = preserveRefs ? null : new Map<number, RefEntry>()

    /** A line of the browser, or, in a plain read, only that a part was left out. */
    const note = (output: FrameReadLine[], text: string, { left = false } = {}): void => {
      if (options?.plain === undefined) output.push({ text, refs: [] })
      else if (left) options.plain.missed()
    }

    const readSubtree = async (
      frame: Frame,
      policy: Extract<FramePolicy, { action: 'allow' }>,
      depth: number,
      chain: FrameChainStep[],
    ): Promise<FrameReadLine[] | null> => {
      const indent = '  '.repeat(depth)
      const directChildren = childrenByParent.get(frame.id) ?? []
      const directChildMap = new Map(directChildren.map((child) => [child.id, child]))

      if (directChildren.length > 0) {
        const tagPromise = this.#frames.tagFrameOwners(
          frame,
          directChildren.map((child) => child.id),
        )
        if (depth > 0) {
          await withTimeout(tagPromise, FRAME_READ_TIMEOUT)
        } else {
          await tagPromise.catch(() => undefined)
        }
      }

      const startRef = nextRef
      const readArgs: FrameReadOptions = {
        scope: depth === 0 ? (options?.scope ?? 'auto') : 'page',
        includeUrls: options?.includeUrls ?? false,
        preserveRefs,
        plain: options?.plain !== undefined,
        startRef,
        deferFrames: true,
        frameNonce: nonce,
        maxNodes: depth === 0 ? MAX_ROOT_NODES : MAX_FRAME_NODES,
      }

      const rawResult =
        depth > 0
          ? await withTimeout(this.#frames.call(frame, 'readFrame', readArgs), FRAME_READ_TIMEOUT)
          : await this.#frames.call(frame, 'readFrame', readArgs)
      if (!isFrameReadResult(rawResult)) return null
      if (rawResult.partial === true) options?.plain?.missed()

      nextRef = startRef + rawResult.refCount
      if (pendingRefs !== null) {
        for (let localRef = 1; localRef <= rawResult.refCount; localRef++) {
          pendingRefs.set(startRef + localRef - 1, {
            frameId: frame.id,
            session: frame.session,
            localRef,
            origin: policy.effectiveOrigin,
            loaderId: frame.loaderId,
            frameChain: chain,
          })
        }
      }

      const output: FrameReadLine[] = []
      const seenChildren = new Set<string>()

      for (const line of rawResult.lines) {
        if (line.text.startsWith(markerPrefix) && line.text.endsWith('\0')) {
          const childId = line.text.slice(markerPrefix.length, -1)
          if (seenChildren.has(childId)) continue
          seenChildren.add(childId)
          const child = directChildMap.get(childId)
          if (!child) {
            options?.plain?.missed()
            continue
          }

          const owner =
            depth > 0
              ? await withTimeout(this.#frames.ownerInfoIn(frame, child.id), FRAME_READ_TIMEOUT)
              : await this.#frames.ownerInfoIn(frame, child.id).catch(() => null)
          if (!owner) options?.plain?.missed()
          if (!owner || !owner.visible) continue

          const childPolicy = this.#frames.classify(child, {
            ownerSrc: owner.src,
            ownerSandboxed: owner.sandboxed,
            parentOrigin: policy.effectiveOrigin,
            parentAllowed: true,
          })

          if (childPolicy.action === 'skip') {
            // An advertisement is no part of a message.
            if (childPolicy.reason !== 'ad') options?.plain?.missed()
            continue
          }
          if (childPolicy.action === 'captcha') {
            note(output, `${indent}[captcha frame — call ask_human]`, { left: true })
            continue
          }

          if (depth >= MAX_FRAME_DEPTH || visibleFrameCount >= MAX_FRAMES) {
            const skipped = `${indent}[frame skipped: limit reached — ${childPolicy.display}]`
            note(output, skipped, { left: true })
            continue
          }

          visibleFrameCount++
          const childChain: FrameChainStep[] = [
            ...chain,
            { frameId: child.id, session: child.session },
          ]
          const childLines = await readSubtree(child, childPolicy, depth + 1, childChain)
          if (childLines === null) {
            note(output, `${indent}[frame unavailable: ${childPolicy.display}]`, { left: true })
            continue
          }

          const truncatedChild = truncateLines(childLines, MAX_FRAME_CHARS)
          if (pendingRefs !== null) {
            for (const dropped of truncatedChild.droppedRefs) pendingRefs.delete(dropped)
          }

          note(output, `${indent}[frame: ${childPolicy.display}]`)
          for (const childLine of truncatedChild.lines) output.push(childLine)
          if (truncatedChild.truncated) {
            note(output, `${indent}  [frame truncated]`, { left: true })
          }
          note(output, `${indent}[/frame]`)
          continue
        }

        output.push({
          text: `${indent}${redact(line.text)}`,
          refs: line.refs,
        })
      }

      return output
    }

    const rootLines = await readSubtree(root, rootPolicy, 0, [
      { frameId: root.id, session: root.session },
    ])
    if (rootLines === null) {
      if (!preserveRefs) this.#refs.clear()
      options?.plain?.missed()
      return ''
    }

    const finalResult = truncateLines(rootLines, MAX_TOTAL_CHARS)
    if (finalResult.truncated) note(finalResult.lines, '[page truncated]', { left: true })
    if (!preserveRefs && pendingRefs !== null) {
      for (const dropped of finalResult.droppedRefs) pendingRefs.delete(dropped)
      this.#refs = pendingRefs
    }
    return finalResult.lines.map((line) => line.text).join('\n')
  }

  async click(ref: number, { double = false, acceptDialogs = true } = {}): Promise<ClickResult> {
    const { target, resolved } = await this.#locateTarget(ref)
    if (target.kind === 'select') throw new AgentError('This is a list: use select_option.')
    if (target.kind === 'file') throw new AgentError('This is a file field: use upload_files.')
    const before = await this.#actionContext(resolved)
    await this.clickAt(target.x, target.y, {
      double,
      acceptDialogs,
      wanted: resolved.frame,
      relocate: () => this.#relocate(ref),
    })
    const after = await this.#actionContext(resolved)
    const feedback = formatActionFeedback(before, after, 'click')
    if (!double && target.toggle !== null) {
      const toggled = this.#page.isDestroyed()
        ? null
        : await this.#frames
            .call(resolved.frame, 'toggleState', resolved.entry.localRef)
            .catch(() => null)
      return {
        label: target.label,
        toggle: { before: target.toggle, after: toggled },
        ...(feedback.length > 0 ? { feedback } : {}),
      }
    }
    return { label: target.label, ...(feedback.length > 0 ? { feedback } : {}) }
  }

  async clickAt(
    x: number,
    y: number,
    { double = false, acceptDialogs = true, settleMs = 150, ...aim }: ClickOptions = {},
  ): Promise<void> {
    this.#acceptDialogs = acceptDialogs
    // Moving the pointer may wait for the page to be drawn, and another page come meanwhile.
    const since = this.#proofs.documents()
    await this.#point(x, y)
    if (this.#isWatched()) {
      await this.#call('tapCursor').catch(() => undefined)
      await sleep(TAP)
    }
    this.#mustDrive()
    const { at, proof } = await this.#aim({ x, y }, { ...aim, since })
    for (let clickCount = 1; clickCount <= (double ? 2 : 1); clickCount++) {
      const button = { ...at, button: 'left', clickCount }
      await this.#once(
        'click',
        proof,
        clickCount === 1 ? 'Nothing was pressed' : 'The first click was made, the second was not',
        () => this.#send('Input.dispatchMouseEvent', { type: 'mousePressed', ...button }),
      )
      await this.#release(proof, button)
    }
    if (settleMs < 150) {
      await sleep(settleMs)
      if (!this.#page.isDestroyed() && this.#page.isLoadingMainFrame()) {
        await this.settle()
      }
    } else {
      await this.settle(settleMs)
    }
  }

  async drag({
    fromRef,
    toRef,
    position = 'center',
    fromX,
    fromY,
    toX,
    toY,
    steps = 16,
  }: DragOptions): Promise<DragResult> {
    this.#acceptDialogs = true

    if (fromRef !== undefined && (fromX !== undefined || fromY !== undefined)) {
      throw new AgentError('Provide either from_ref or from_x/from_y, not both.')
    }
    if (toRef !== undefined && (toX !== undefined || toY !== undefined)) {
      throw new AgentError('Provide either to_ref or to_x/to_y, not both.')
    }

    const parseCoord = (
      x: number | undefined,
      y: number | undefined,
      names: readonly [string, string],
      refName: string,
    ): Point => {
      if (x === undefined || y === undefined) {
        throw new AgentError(`Provide either ${refName} or both ${names[0]} and ${names[1]}.`)
      }
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new AgentError(`${names[0]} and ${names[1]} must be finite CSS viewport coordinates.`)
      }
      return { x, y }
    }

    const fromSpec: { kind: 'ref'; ref: number } | { kind: 'point'; point: Point } =
      fromRef !== undefined
        ? { kind: 'ref', ref: fromRef }
        : { kind: 'point', point: parseCoord(fromX, fromY, ['from_x', 'from_y'], 'from_ref') }
    const toSpec: { kind: 'ref'; ref: number } | { kind: 'point'; point: Point } =
      toRef !== undefined
        ? { kind: 'ref', ref: toRef }
        : { kind: 'point', point: parseCoord(toX, toY, ['to_x', 'to_y'], 'to_ref') }

    const viewport = await this.#viewport()
    const checkViewportPoint = (point: Point, label: string): void => {
      if (viewport !== null) {
        if (point.x < 0 || point.x > viewport.width || point.y < 0 || point.y > viewport.height) {
          throw new AgentError(
            `${label} (${point.x}, ${point.y}) is outside the viewport (0..${viewport.width}, 0..${viewport.height}).`,
          )
        }
      } else if (point.x < 0 || point.y < 0) {
        throw new AgentError(`${label} (${point.x}, ${point.y}) cannot be negative.`)
      }
    }
    if (fromSpec.kind === 'point') checkViewportPoint(fromSpec.point, 'from_x/from_y')
    if (toSpec.kind === 'point') checkViewportPoint(toSpec.point, 'to_x/to_y')

    const clampDropPoint = (point: Point): Point => {
      if (viewport === null || viewport.width < 2 || viewport.height < 2) return point
      return {
        x: Math.min(viewport.width - 1, Math.max(1, point.x)),
        y: Math.min(viewport.height - 1, Math.max(1, point.y)),
      }
    }

    let start: Point
    let fromLabel: string
    let fromResolved: ResolvedRef | undefined
    if (fromSpec.kind === 'ref') {
      const located = await this.#locateTarget(fromSpec.ref)
      fromResolved = located.resolved
      start = { x: located.target.x, y: located.target.y }
      fromLabel = located.target.label
    } else {
      start = fromSpec.point
      fromLabel = `${Math.round(fromSpec.point.x)}, ${Math.round(fromSpec.point.y)}`
    }
    const before = await this.#actionContext(fromResolved)

    let toLabel: string
    let previewEnd: Point
    let dragAxis: DropAxis | undefined
    if (toSpec.kind === 'ref') {
      const { target: dest } = await this.#locateTarget(toSpec.ref, {
        scroll: false,
        allowLocalCovered: true,
        allowAncestorCovered: true,
      })
      toLabel = dest.label
      const previewCenterX = dest.rect.left + dest.rect.width / 2
      const previewCenterY = dest.rect.top + dest.rect.height / 2
      dragAxis =
        Math.abs(previewCenterY - start.y) >= Math.abs(previewCenterX - start.x)
          ? 'vertical'
          : 'horizontal'
      previewEnd = dropPointFor(start, dest.rect, position, dragAxis)
    } else {
      toLabel = `${Math.round(toSpec.point.x)}, ${Math.round(toSpec.point.y)}`
      previewEnd = toSpec.point
    }

    const since = this.#proofs.documents()
    await this.#glide(start)
    this.#mustDrive()
    const hover = (point: Point): Promise<unknown> =>
      this.#send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point, buttons: 0 })
    await hover(start)
    const aim = await this.#aim(
      start,
      fromSpec.kind === 'ref' && fromResolved
        ? { since, wanted: fromResolved.frame, relocate: () => this.#relocate(fromSpec.ref) }
        : { since },
    )
    if (aim.at !== start) {
      start = aim.at
      await hover(start)
    }
    await this.#once('press', aim.proof, 'Nothing was pressed', () =>
      this.#send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: start.x,
        y: start.y,
        button: 'left',
        buttons: 1,
        clickCount: 1,
      }),
    )

    let pressed = true
    let last = start
    try {
      const dx = previewEnd.x - start.x
      const dy = previewEnd.y - start.y
      const distance = Math.hypot(dx, dy)
      const nudge: Point =
        distance > 0
          ? {
              x: start.x + (dx / distance) * Math.min(8, distance),
              y: start.y + (dy / distance) * Math.min(8, distance),
            }
          : { x: start.x + 8, y: start.y }

      await this.#send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: nudge.x,
        y: nudge.y,
        button: 'left',
        buttons: 1,
      })
      last = nudge
      this.#cursor = nudge
      await sleep(40)

      let end = previewEnd
      if (toSpec.kind === 'ref') {
        const { target: dest } = await this.#locateTarget(toSpec.ref, {
          scroll: 'offscreen',
          allowLocalCovered: true,
          allowAncestorCovered: true,
        })
        toLabel = dest.label
        end = clampDropPoint(dropPointFor(start, dest.rect, position, dragAxis))
      }

      const totalSteps = Number.isFinite(steps) ? Math.min(40, Math.max(4, Math.round(steps))) : 16
      for (let index = 1; index <= totalSteps; index++) {
        this.#mustDrive()
        const t = index / totalSteps
        const point: Point = {
          x: nudge.x + (end.x - nudge.x) * t,
          y: nudge.y + (end.y - nudge.y) * t,
        }
        await this.#send('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: point.x,
          y: point.y,
          button: 'left',
          buttons: 1,
        })
        last = point
        this.#cursor = point
        if (this.#isWatched() && (index === 1 || index === totalSteps || index % 2 === 0)) {
          this.#cursorShown = true
          const promote = index === 1 || index === totalSteps || index % 4 === 0
          await this.#call('placeCursor', point, this.#look, promote).catch(() => undefined)
        }
        await sleep(16)
      }

      await sleep(80)
      await this.#release(aim.proof, { ...end, button: 'left', buttons: 0, clickCount: 1 })
      pressed = false
    } finally {
      if (pressed && !this.#page.isDestroyed()) {
        await this.#send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: last.x,
          y: last.y,
          button: 'left',
          buttons: 0,
          clickCount: 1,
        }).catch(() => undefined)
      }
    }

    await this.settle()
    const after = await this.#actionContext(fromResolved)
    const feedback = formatActionFeedback(before, after, 'drag')
    return {
      fromLabel,
      toLabel,
      position,
      ...(feedback.length > 0 ? { feedback } : {}),
    }
  }

  async type(ref: number | undefined, text: string, { submit = false } = {}): Promise<TypeResult> {
    if (ref === undefined) {
      return this.#typeFocused(text, { submit })
    }
    const { target, resolved } = await this.#locateTarget(ref)
    if (target.kind === 'select') throw new AgentError('This is a list: use select_option.')
    if (target.kind === 'file') throw new AgentError('This is a file field: use upload_files.')
    const inputMode: InputMode = target.inputMode ?? 'insert'
    const selectBeforeKeys = target.selectBeforeKeys === true
    const shouldSelect = inputMode === 'insert' || selectBeforeKeys
    const keySteps = inputMode === 'keys' && text !== '' ? keyStepsForText(text) : null
    const before = await this.#actionContext(resolved)
    const inField = {
      settleMs: 30,
      wanted: resolved.frame,
      relocate: () => this.#relocate(ref),
    }
    await this.clickAt(target.x, target.y, inField)
    if (resolved.frame.parent !== null) {
      let selected = false
      if (shouldSelect) {
        selected = await this.#frames
          .call(resolved.frame, 'selectText', resolved.entry.localRef)
          .catch(() => false)
      }
      let focused = await this.#frames
        .call(resolved.frame, 'hasFocusOn', resolved.entry.localRef)
        .catch(() => false)
      if (!focused) {
        await this.clickAt(target.x, target.y, inField)
        if (shouldSelect) {
          selected = await this.#frames
            .call(resolved.frame, 'selectText', resolved.entry.localRef)
            .catch(() => false)
        } else {
          await this.#frames
            .call(resolved.frame, 'focusElement', resolved.entry.localRef)
            .catch(() => false)
        }
        focused = await this.#frames
          .call(resolved.frame, 'hasFocusOn', resolved.entry.localRef)
          .catch(() => false)
      }
      if (!focused || (shouldSelect && !selected)) {
        this.#mustDrive()
        throw new AgentError(
          `Could not focus "${target.label}" inside its frame: call read_page again.`,
        )
      }
    } else if (shouldSelect) {
      const selected = await this.#frames
        .call(resolved.frame, 'selectText', resolved.entry.localRef)
        .catch(() => false)
      if (!selected) {
        this.#mustDrive()
        throw new AgentError(`Could not focus "${target.label}": call read_page again.`)
      }
    } else {
      let focused = await this.#frames
        .call(resolved.frame, 'hasFocusOn', resolved.entry.localRef)
        .catch(() => false)
      if (!focused) {
        focused = await this.#frames
          .call(resolved.frame, 'focusElement', resolved.entry.localRef)
          .catch(() => false)
      }
      if (!focused) {
        this.#mustDrive()
        throw new AgentError(`Could not focus "${target.label}": call read_page again.`)
      }
    }
    this.#mustDrive()
    const wanted = resolved.frame
    const proof = await this.#prove('key', { x: 0, y: 0 }, { wanted, undone: 'Nothing was typed' })
    // Keys may move on by themselves, as from one box of a date to the next.
    const mustHoldFocus = async (undone: string): Promise<void> => {
      let held = await this.#frames
        .call(wanted, 'hasFocusOn', resolved.entry.localRef)
        .catch(() => false)
      if (!held && inputMode === 'keys') {
        held = (await this.#callFocusedFrame(wanted, 'spinbuttonHasFocus')) === true
      }
      if (held) return
      this.#mustDrive()
      const otherWay =
        inputMode === 'keys' ? ' Where a key moves the focus, as in a list, use press_key.' : ''
      throw new AgentError(
        `The focus left "${target.label}". ${undone}. Read the page before you try again.${otherWay}`,
      )
    }
    if (text === '') await this.press('Backspace', { proof })
    else if (keySteps !== null) {
      const onStep = (): Promise<void> => mustHoldFocus('Only part of the text was typed')
      await this.#dispatchKeySequence(keySteps, { proof, onStep })
    } else await this.#insertText(text)
    let valueMismatch: { actualLength: number; expectedLength: number } | undefined
    if (submit) {
      this.#mustDrive()
      await this.press('Enter', {
        proof,
        undone: TYPED_NOT_SENT,
        stillWanted: () => mustHoldFocus(TYPED_NOT_SENT),
      })
    } else if (inputMode === 'insert') {
      if (text !== '') await this.settle(50)
      const normalize = (value: string): string => value.replace(/\r\n?/g, '\n')
      const readFieldValue = async (): Promise<string | null> => {
        if (this.#page.isDestroyed()) return null
        const raw = await this.#frames
          .call(resolved.frame, 'fieldValue', resolved.entry.localRef)
          .catch(() => null)
        return typeof raw === 'string' ? raw : null
      }
      const expected = normalize(text)
      let actual = await readFieldValue()
      if (actual !== null && normalize(actual) !== expected) {
        this.#mustDrive()
        const selected = await this.#frames
          .call(resolved.frame, 'selectText', resolved.entry.localRef)
          .catch(() => false)
        const stillFocused =
          selected &&
          (resolved.frame.parent === null ||
            (await this.#frames
              .call(resolved.frame, 'hasFocusOn', resolved.entry.localRef)
              .catch(() => false)))
        if (stillFocused) {
          if (text === '') {
            await this.press('Backspace', { proof })
          } else {
            this.#mustDrive()
            await this.#send('Input.insertText', { text })
            await this.settle(50)
          }
          actual = await readFieldValue()
        }
      }
      if (actual !== null) {
        const normalizedActual = normalize(actual)
        if (normalizedActual !== expected) {
          valueMismatch = {
            actualLength: normalizedActual.length,
            expectedLength: expected.length,
          }
        }
      }
    } else if (text !== '') {
      await this.settle(50)
    }
    const after = await this.#actionContext(resolved)
    const feedback = formatActionFeedback(before, after, submit ? 'type-submit' : 'type')
    return {
      label: target.label,
      ...(feedback.length > 0 ? { feedback } : {}),
      ...(valueMismatch !== undefined ? { valueMismatch } : {}),
    }
  }

  /**
   * The codes that fit the field, in what the page shows outside its lists of messages: an old code
   * of a list must not go in place of the one of the open message. `stamp` changes with the text of
   * the message. The [ref] numbers of the last read stay as they were.
   */
  async codes(
    shape: CodeShape,
    hideSecrets: (text: string) => string,
  ): Promise<Codes & { stamp: string; onlyInList: boolean; partial: boolean }> {
    const seen = { partial: false }
    const missed = (): void => {
      seen.partial = true
    }
    const read = await this.read({
      preserveRefs: true,
      plain: { missed },
      scope: 'page',
      hideSecrets,
    })
    const lines = read.split('\n')
    const message = lines.filter((line) => !line.includes(ROW_MARK)).join('\n')
    const list = lines
      .filter((line) => line.includes(ROW_MARK))
      .join('\n')
      .replaceAll(ROW_MARK, '')
    const fits = (code: string): boolean =>
      (shape.boxes > 1 ? code.length === shape.boxes : true) &&
      (shape.longest < 0 || code.length <= shape.longest) &&
      (!shape.digits || /^\d+$/.test(code))
    const found = findCodes(message, fits, !shape.digits)
    return {
      ...found,
      partial: seen.partial || found.cut,
      stamp: createHash('sha256').update(message).digest('hex'),
      onlyInList: found.count === 0 && findCodes(list, fits, !shape.digits).count > 0,
    }
  }

  /** What the field `ref` takes and where it is, or why no code from a message goes there. */
  async codeField(ref: number): Promise<CodeShape & { page: string }> {
    const { resolved } = await this.#locateTarget(ref)
    const origin = resolved.policy.effectiveOrigin
    if (!isWebOrigin(origin)) {
      throw new AgentError(
        'That field is in a frame that does not say which site it is, so no code goes there.',
      )
    }
    const field = await this.#frames.call(resolved.frame, 'codeField', resolved.entry.localRef)
    if (typeof field === 'string') throw codeRefusal(ref, field)
    return { ...field, page: `${origin} ${resolved.entry.loaderId}` }
  }

  /**
   * Fills a code in without saying it: no error of this quotes what was sent to the page. `page` is
   * what `codeField` answered: nothing is filled if the field is of another page since. Answers with
   * the site that got it, and whether Enter was pressed.
   */
  async fillCode(
    ref: number,
    code: string,
    page: string,
    { submit = false } = {},
  ): Promise<{ site: string; submitted: boolean }> {
    const { target, resolved } = await this.#locateTarget(ref)
    const origin = resolved.policy.effectiveOrigin
    if (`${origin} ${resolved.entry.loaderId}` !== page) {
      throw new AgentError(
        'The page of the code field changed, so nothing was filled: call read_page again.',
      )
    }
    await this.#glide(target)
    const end = await this.act(() =>
      this.#frames.call(resolved.frame, 'fillCode', resolved.entry.localRef, code),
    ).catch(() => {
      this.#mustDrive()
      throw new AgentError(`The page did not take the code: call read_page again. ${TYPE_IT}`)
    })
    if (end === 'wrong-length') {
      throw new AgentError(`The code does not fit that field. Nothing was filled. ${TYPE_IT}`)
    }
    if (end === 'not-taken') {
      throw new AgentError(`The field did not take the whole code: read the page. ${TYPE_IT}`)
    }
    if (end !== 'filled') throw codeRefusal(ref, end)
    const site = new URL(origin).host
    if (!submit) return { site, submitted: false }
    // A page may send the code by itself, and what has the focus then must not get Enter.
    const hasFocus = await this.#frames.call(resolved.frame, 'codeHasFocus').catch(() => false)
    if (!hasFocus) return { site, submitted: false }
    // The keys go to the frame that was last clicked.
    const wanted = resolved.frame
    if (wanted.parent) {
      await this.clickAt(target.x, target.y, {
        settleMs: 30,
        wanted,
        relocate: () => this.#relocate(ref),
      })
    }
    let submitted = true
    await this.press('Enter', {
      wanted,
      undone: 'The code was filled in, Enter was not pressed',
      stillWanted: async () => {
        submitted = await this.#frames.call(wanted, 'codeHasFocus').catch(() => false)
        return submitted
      },
    })
    await this.settle()
    return { site, submitted }
  }

  async #insertText(text: string, onStep?: () => Promise<void>): Promise<void> {
    const useSteps =
      this.#isWatched() && text.length <= 120 && !text.includes('\n') && !text.includes('\r')
    let typed = ''
    for (const now of useSteps ? typedSteps(text) : [text]) {
      if (typed !== '') {
        await sleep(TYPING_PAUSE)
        if (onStep) await onStep()
      }
      this.#mustDrive()
      await this.#send('Input.insertText', { text: now.slice(typed.length) })
      typed = now
    }
  }

  /** Asks the document that will get a press or a key whether it takes input. */
  #prove(
    probe: 'mouse' | 'key',
    at: Point,
    { wanted, since, undone }: { wanted?: Frame; since?: ReadonlySet<Context>; undone: string },
  ): Promise<Proof> {
    // Neither does anything to the page, nor counts as a gesture of a person.
    const release = (): Promise<unknown> =>
      this.#send(
        'Input.dispatchMouseEvent',
        { type: 'mouseReleased', ...at, button: 'left', clickCount: 1 },
        undefined,
        'reads',
      )
    const keyUp = (): Promise<unknown> =>
      this.#send(
        'Input.dispatchKeyEvent',
        { type: 'keyUp', key: 'Unidentified' },
        undefined,
        'reads',
      )
    return this.#proofs.prove({
      ...(probe === 'mouse' ? { probe: release, otherProbe: keyUp } : { probe: keyUp }),
      ...(wanted ? { wanted } : {}),
      ...(since ? { since } : {}),
      check: () => {
        this.#mustDrive()
      },
      isClosed: () => this.#page.isDestroyed(),
      undone,
    })
  }

  /** Proves the document under a point, and finds the target again if it was drawn only now. */
  async #aim(
    point: Point,
    { wanted, since, relocate }: Aim & { since?: ReadonlySet<Context> },
  ): Promise<{ at: Point; proof: Proof }> {
    const options = {
      ...(wanted ? { wanted } : {}),
      ...(since ? { since } : {}),
      undone: 'Nothing was pressed',
    }
    const proof = await this.#prove('mouse', point, options)
    if (!proof.wasAsked || !relocate) return { at: point, proof }
    // A late stylesheet moves what was found before the page was drawn.
    const now = await relocate()
    if (now.x === point.x && now.y === point.y) return { at: point, proof }
    await this.#point(now.x, now.y)
    return { at: now, proof: await this.#prove('mouse', now, options) }
  }

  async #relocate(ref: number, { allowLocalCovered = false } = {}): Promise<Point> {
    const { target } = await this.#locateTarget(ref, { allowLocalCovered })
    return { x: target.x, y: target.y }
  }

  /** Sends a press or a key, once, to the document that was proven and no other. */
  async #once(
    what: 'click' | 'press' | 'key',
    proof: Proof,
    undone: string,
    send: () => Promise<unknown>,
  ): Promise<void> {
    this.#mustDrive()
    if (!this.#proofs.isSame(proof)) {
      throw new AgentError(`The page changed. ${undone}. Read the page before you try again.`)
    }
    await send()
    if (proof.isUnconfirmed) this.#unconfirmed(what)
  }

  /** Lets the button go, and again if the page got the press and not this. */
  async #release(proof: Proof, button: object): Promise<void> {
    const release = (): Promise<unknown> =>
      this.#send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...button })
    await release()
    if (this.#page.isDestroyed() || !(await this.#proofs.isHeld(proof))) return
    await release()
    this.#unconfirmed('release of the button')
  }

  #unconfirmed(what: string): void {
    const note = `Could not confirm that the page got the ${what}. It was sent once: read the page before you do it again.`
    if (!this.#notes.includes(note)) this.#notes.push(note)
  }

  async #dispatchKeyPress(
    press: KeyPress,
    { wanted, stillWanted, undone = 'Nothing was pressed', proof: proven }: KeyTarget = {},
  ): Promise<void> {
    const proof =
      proven ??
      (await this.#prove('key', { x: 0, y: 0 }, { ...(wanted ? { wanted } : {}), undone }).catch(
        async (error: unknown) => {
          // A page that went on by itself wants no key: that is no failure.
          if ((await stillWanted?.()) === false) return null
          throw error
        },
      ))
    // After the wait: the focus may have gone elsewhere during it.
    if (!proof || (await stillWanted?.()) === false) return
    await this.#once('key', proof, undone, () =>
      this.#send('Input.dispatchKeyEvent', {
        type: press.text ? 'keyDown' : 'rawKeyDown',
        ...press,
      }),
    )
    await this.#send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: press.key,
      code: press.code,
      modifiers: press.modifiers,
      windowsVirtualKeyCode: press.windowsVirtualKeyCode,
    })
  }

  async #dispatchKeySequence(
    steps: readonly KeyStep[],
    { proof, onStep }: { proof: Proof; onStep: () => Promise<void> },
  ): Promise<void> {
    let isPartly = false
    for (let index = 0; index < steps.length; index++) {
      const step = steps[index]
      if (!step) continue
      if (index > 0) await onStep()
      const undone = isPartly ? 'Only part of the text was typed' : 'Nothing was typed'
      this.#mustDrive()
      if (step.kind === 'key') await this.#dispatchKeyPress(step.press, { proof, undone })
      else {
        await this.#once('key', proof, undone, () =>
          this.#send('Input.insertText', { text: step.text }),
        )
      }
      isPartly = true
    }
  }

  async #callFocusedFrame<Name extends keyof PageTools>(
    frame: Frame,
    name: Name,
    ...args: Parameters<PageTools[Name]>
  ): Promise<ReturnType<PageTools[Name]> | null> {
    const pending = this.#frames.call(frame, name, ...args)
    if (frame.parent !== null) {
      return withTimeout(pending, FRAME_READ_TIMEOUT)
    }
    return pending.catch(() => null)
  }

  #throwBlockedFocused(focused: Extract<FocusedTarget, { status: 'blocked' }>): never {
    switch (focused.reason) {
      case 'sensitive':
        throw new AgentError(
          'Refused to type into a sensitive field without ref (password, code or payment field). Use login, set_password or ask_human.',
        )
      case 'select':
        throw new AgentError('This is a list: use select_option.')
      case 'file':
        throw new AgentError('This is a file field: use upload_files.')
      case 'covered':
        throw new AgentError(
          `"${focused.label ?? 'control'}" cannot be typed into: covered by ${focused.coveredBy ?? 'overlay'}.`,
        )
      case 'offscreen':
        throw new AgentError(
          `"${focused.label ?? 'control'}" is outside the viewport: scroll to it or pass ref from read_page.`,
        )
      case 'disabled':
        throw new AgentError(`"${focused.label ?? 'control'}" is disabled.`)
      case 'hidden':
        throw new AgentError('The focused control is not visible: pass ref from read_page.')
      case 'frame':
        throw new AgentError('Cannot type into a blocked or unrecognized frame.')
    }
  }

  async #assertNotClosedShadow(frame: Frame): Promise<void> {
    let closedShadow: boolean | null
    try {
      closedShadow =
        frame.parent !== null
          ? await withTimeout(this.#frames.hasClosedShadowFocus(frame), FRAME_READ_TIMEOUT)
          : await this.#frames.hasClosedShadowFocus(frame)
    } catch {
      throw new AgentError('Could not inspect the focused control: pass ref from read_page.')
    }
    if (closedShadow === null) {
      throw new AgentError('Could not inspect the focused control: pass ref from read_page.')
    }
    if (closedShadow) {
      throw new AgentError(
        'Refused to type into a closed shadow root without ref: pass ref from read_page or use ask_human.',
      )
    }
  }

  async #verifyFocusedFrameChain(frame: Frame, point: Point, label: string): Promise<void> {
    if (frame.parent === null) return
    let ptForHit = point
    for (let inner = frame; inner.parent !== null; inner = inner.parent) {
      const isSessionRoot =
        inner.parent.parent === null || inner.parent.parent.session !== inner.parent.session
      const isChildParent = inner.parent.parent !== null
      const box = isChildParent
        ? await withTimeout(
            this.#frames.frameBoxIn(inner.parent, inner.id, isSessionRoot),
            FRAME_READ_TIMEOUT,
          )
        : await this.#frames.frameBoxIn(inner.parent, inner.id, isSessionRoot).catch(() => null)
      if (!box) {
        throw new AgentError('The focused frame is not visible: pass ref from read_page.')
      }
      const ptInParent = mapPointInBox(box, ptForHit)
      const hit = isChildParent
        ? await withTimeout(
            this.#frames.hitCheckOwner(inner.parent, inner.id, ptInParent),
            FRAME_READ_TIMEOUT,
          )
        : await this.#frames.hitCheckOwner(inner.parent, inner.id, ptInParent).catch(() => null)
      if (!hit || hit.hidden) {
        throw new AgentError('The focused frame is not visible: pass ref from read_page.')
      }
      if (!hit.ok) {
        throw new AgentError(
          `"${label}" cannot be typed into: covered by ${hit.coveredBy ?? 'overlay'}.`,
        )
      }
      ptForHit = ptInParent
    }
  }

  async #resolveFocusedTarget(): Promise<ResolvedFocusedTarget> {
    const allFrames = await this.#frames.all()
    const root = allFrames.find((frame) => frame.parent === null)
    if (!root) {
      throw new AgentError(
        'No editable or focusable control is focused: pass ref from read_page, or click the control first.',
      )
    }
    const rootPolicy = this.#frames.classify(root)
    if (rootPolicy.action === 'captcha') {
      throw new AgentError('Cannot type into a captcha frame: call ask_human.')
    }
    if (rootPolicy.action !== 'allow') {
      throw new AgentError('Cannot type into this page.')
    }

    const childrenByParent = new Map<string, Frame[]>()
    for (const frame of allFrames) {
      if (!frame.parent) continue
      const list = childrenByParent.get(frame.parent.id)
      if (list) list.push(frame)
      else childrenByParent.set(frame.parent.id, [frame])
    }

    let current = root
    let parentOrigin = rootPolicy.effectiveOrigin
    let currentOwner: { src: string; sandboxed: boolean } | undefined
    const chain: FocusedChainStep[] = [{ frame: root, effectiveOrigin: rootPolicy.effectiveOrigin }]
    const visited = new Set<string>([root.id])

    for (let depth = 0; depth <= MAX_FRAME_DEPTH; depth++) {
      const directChildren = childrenByParent.get(current.id) ?? []
      if (directChildren.length > 0) {
        const tagPromise = this.#frames.tagFrameOwners(
          current,
          directChildren.map((child) => child.id),
        )
        if (depth > 0) {
          await withTimeout(tagPromise, FRAME_READ_TIMEOUT)
        } else {
          await tagPromise.catch(() => undefined)
        }
      }

      const focused = await this.#callFocusedFrame(current, 'focusedTarget', depth > 0)
      if (!focused) {
        throw new AgentError('Could not inspect the focused frame: pass ref from read_page.')
      }

      if (focused.status === 'none') {
        throw new AgentError(
          'No editable or focusable control is focused: pass ref from read_page, or click the control first.',
        )
      }
      if (focused.status === 'blocked') {
        this.#throwBlockedFocused(focused)
      }
      if (focused.status === 'frame') {
        if (depth >= MAX_FRAME_DEPTH || visited.has(focused.frameId)) {
          throw new AgentError('Cannot type into a blocked or unrecognized frame.')
        }
        const child = directChildren.find((candidate) => candidate.id === focused.frameId)
        if (!child) {
          throw new AgentError('Cannot type into a blocked or unrecognized frame.')
        }
        const owner =
          depth > 0
            ? await withTimeout(this.#frames.ownerInfoIn(current, child.id), FRAME_READ_TIMEOUT)
            : await this.#frames.ownerInfoIn(current, child.id).catch(() => null)
        if (!isVisibleFrameOwner(owner)) {
          throw new AgentError('The focused frame is not visible: pass ref from read_page.')
        }
        const childPolicy = this.#frames.classify(child, {
          ownerSrc: owner.src,
          ownerSandboxed: owner.sandboxed,
          parentOrigin,
          parentAllowed: true,
        })
        if (childPolicy.action === 'captcha') {
          throw new AgentError('Cannot type into a captcha frame: call ask_human.')
        }
        if (childPolicy.action !== 'allow') {
          throw new AgentError('Cannot type into a blocked frame.')
        }
        visited.add(child.id)
        current = child
        parentOrigin = childPolicy.effectiveOrigin
        currentOwner = { src: owner.src, sandboxed: owner.sandboxed }
        chain.push({
          frame: child,
          effectiveOrigin: childPolicy.effectiveOrigin,
          owner: currentOwner,
        })
        continue
      }

      await this.#assertNotClosedShadow(current)
      await this.#verifyFocusedFrameChain(current, { x: focused.x, y: focused.y }, focused.label)

      return {
        frame: current,
        chain,
        effectiveOrigin: parentOrigin,
        ...(currentOwner !== undefined ? { owner: currentOwner } : {}),
        label: focused.label,
        inputMode: focused.inputMode,
        selectBeforeKeys: focused.selectBeforeKeys,
        targetToken: focused.targetToken,
        isSpinbutton: focused.isSpinbutton === true,
      }
    }

    throw new AgentError('Cannot type into a blocked or unrecognized frame.')
  }

  #focusedFrameMatches(expected: ResolvedFocusedTarget): boolean {
    for (const step of expected.chain) {
      if (
        !this.#frames.matchesFrame(
          step.frame.id,
          step.frame.session,
          step.effectiveOrigin,
          step.frame.loaderId,
          step.owner,
          step.frame.url,
        )
      ) {
        return false
      }
    }
    return true
  }

  async #reverifyFocusedOwners(expected: ResolvedFocusedTarget): Promise<void> {
    if (expected.chain.length <= 1) return
    const rootStep = expected.chain[0]
    if (!rootStep) return
    const liveRoot = this.#frames.knownFrame(rootStep.frame.id)
    if (!liveRoot) {
      throw new AgentError(
        'The focused frame navigated or is no longer allowed: call read_page again.',
      )
    }
    const rootPolicy = this.#frames.classify(liveRoot)
    if (rootPolicy.action === 'captcha') {
      throw new AgentError('Cannot type into a captcha frame: call ask_human.')
    }
    if (rootPolicy.action !== 'allow' || rootPolicy.effectiveOrigin !== rootStep.effectiveOrigin) {
      throw new AgentError(
        'The focused frame navigated or is no longer allowed: call read_page again.',
      )
    }
    let parentOrigin = rootPolicy.effectiveOrigin
    for (let index = 1; index < expected.chain.length; index++) {
      const parentStep = expected.chain[index - 1]
      const childStep = expected.chain[index]
      if (!parentStep || !childStep) continue
      const liveChild = this.#frames.knownFrame(childStep.frame.id)
      if (!liveChild) {
        throw new AgentError(
          'The focused frame navigated or is no longer allowed: call read_page again.',
        )
      }
      const owner =
        index > 1
          ? await withTimeout(
              this.#frames.ownerInfoIn(parentStep.frame, childStep.frame.id),
              FRAME_READ_TIMEOUT,
            )
          : await this.#frames.ownerInfoIn(parentStep.frame, childStep.frame.id).catch(() => null)
      if (!isVisibleFrameOwner(owner)) {
        throw new AgentError('The focused frame is not visible: pass ref from read_page.')
      }
      const childPolicy = this.#frames.classify(liveChild, {
        ownerSrc: owner.src,
        ownerSandboxed: owner.sandboxed,
        parentOrigin,
        parentAllowed: true,
      })
      if (childPolicy.action === 'captcha') {
        throw new AgentError('Cannot type into a captcha frame: call ask_human.')
      }
      if (childPolicy.action !== 'allow') {
        throw new AgentError('Cannot type into a blocked frame.')
      }
      if (childPolicy.effectiveOrigin !== childStep.effectiveOrigin) {
        throw new AgentError(
          'The focused frame navigated or is no longer allowed: call read_page again.',
        )
      }
      parentOrigin = childPolicy.effectiveOrigin
    }
  }

  async #reverifyFocusedTarget(
    expected: ResolvedFocusedTarget,
    { requireSameInputMode = true, allowSpinbuttonAdvance = false } = {},
  ): Promise<void> {
    if (!this.#focusedFrameMatches(expected)) {
      throw new AgentError(
        'The focused frame navigated or is no longer allowed: call read_page again.',
      )
    }
    await this.#reverifyFocusedOwners(expected)
    const isChild = expected.frame.parent !== null
    const focused = await this.#callFocusedFrame(expected.frame, 'focusedTarget', isChild)
    if (!focused) {
      throw new AgentError('Could not inspect the focused frame: pass ref from read_page.')
    }
    if (focused.status === 'none') {
      throw new AgentError(
        'Focus left the target control before typing: pass ref from read_page, or click the control first.',
      )
    }
    if (focused.status === 'blocked') {
      this.#throwBlockedFocused(focused)
    }
    if (focused.status === 'frame') {
      throw new AgentError(
        'Focus shifted into another frame before typing: pass ref from read_page.',
      )
    }
    const tokenMatches =
      focused.targetToken === expected.targetToken ||
      (allowSpinbuttonAdvance && focused.isSpinbutton === true)
    if (
      !tokenMatches ||
      focused.selectBeforeKeys !== expected.selectBeforeKeys ||
      (requireSameInputMode && focused.inputMode !== expected.inputMode)
    ) {
      throw new AgentError('Focus changed before typing: call read_page again.')
    }
    await this.#assertNotClosedShadow(expected.frame)
    await this.#verifyFocusedFrameChain(
      expected.frame,
      { x: focused.x, y: focused.y },
      focused.label,
    )
    if (!this.#focusedFrameMatches(expected)) {
      throw new AgentError(
        'The focused frame navigated or is no longer allowed: call read_page again.',
      )
    }
  }

  async #typeFocused(text: string, { submit = false } = {}): Promise<TypeResult> {
    const focused = await this.#resolveFocusedTarget()
    const keySteps = focused.inputMode === 'keys' && text !== '' ? keyStepsForText(text) : null
    const before = await this.#callFocusedFrame(focused.frame, 'actionContext')
    // Without a ref the text goes at the cursor, or over what is selected: the rest of a message, its
    // signature too, stays. All is selected only to clear, or where keys type a value over another.
    const shouldSelect = focused.selectBeforeKeys || (text === '' && focused.inputMode === 'insert')
    if (shouldSelect) {
      await this.#reverifyFocusedTarget(focused, { requireSameInputMode: true })
      const selected = (await this.#callFocusedFrame(focused.frame, 'selectText')) === true
      if (!selected) {
        this.#mustDrive()
        throw new AgentError(
          `Could not select "${focused.label}": focus changed or the control is no longer editable.`,
        )
      }
    }
    // A page that has not drawn drops typed text too.
    const proof = await this.#prove(
      'key',
      { x: 0, y: 0 },
      { wanted: focused.frame, undone: 'Nothing was typed' },
    )
    await this.#reverifyFocusedTarget(focused, { requireSameInputMode: true })
    // What the field held: text that was there already is no proof that it was typed.
    const held =
      focused.inputMode === 'insert' && !submit && text !== ''
        ? await this.#callFocusedFrame(focused.frame, 'fieldValue')
        : null
    const allowSpinbuttonAdvance = focused.inputMode === 'keys' && focused.isSpinbutton
    const verifyFocusedStep = async (): Promise<void> => {
      this.#mustDrive()
      if (!this.#focusedFrameMatches(focused)) {
        throw new AgentError(
          'The focused frame navigated or is no longer allowed: call read_page again.',
        )
      }
      const nextToken = await this.#callFocusedFrame(
        focused.frame,
        'checkFocusedToken',
        focused.targetToken,
        allowSpinbuttonAdvance,
      )
      if (nextToken === null) {
        throw new AgentError('Focus changed while typing: call read_page again.')
      }
      await this.#assertNotClosedShadow(focused.frame)
      if (!this.#focusedFrameMatches(focused)) {
        throw new AgentError(
          'The focused frame navigated or is no longer allowed: call read_page again.',
        )
      }
      focused.targetToken = nextToken
    }
    this.#mustDrive()
    if (text === '') await this.press('Backspace', { proof })
    else if (keySteps !== null) {
      await this.#dispatchKeySequence(keySteps, { proof, onStep: verifyFocusedStep })
    } else await this.#insertText(text, verifyFocusedStep)
    let valueMismatch: TypeResult['valueMismatch']
    if (submit) {
      this.#mustDrive()
      await this.press('Enter', {
        proof,
        undone: TYPED_NOT_SENT,
        stillWanted: () =>
          this.#reverifyFocusedTarget(focused, {
            requireSameInputMode: true,
            allowSpinbuttonAdvance,
          }).catch((error: unknown) => {
            if (!(error instanceof AgentError) || error instanceof PersonHasControl) throw error
            throw new AgentError(`${error.message} ${TYPED_NOT_SENT}.`)
          }),
      })
    } else if (focused.inputMode === 'insert') {
      if (text !== '') await this.settle(50)
      if (!this.#page.isDestroyed() && this.#focusedFrameMatches(focused)) {
        const raw = await this.#callFocusedFrame(focused.frame, 'fieldValue')
        if (typeof raw === 'string') {
          const normalize = (value: string): string => value.replace(/\r\n?/g, '\n')
          const expected = normalize(text)
          const normalizedActual = normalize(raw)
          // An editor may add a line of its own between two typed ones.
          const lines = (value: string): string => value.replace(/\n+/g, '\n')
          if (text === '') {
            if (normalizedActual !== '') {
              valueMismatch = { actualLength: normalizedActual.length, expectedLength: 0 }
            }
          } else if (
            // Typed only if the text is there more times than before.
            typeof held !== 'string' ||
            (timesIn(normalizedActual, expected) <= timesIn(normalize(held), expected) &&
              timesIn(lines(normalizedActual), lines(expected)) <=
                timesIn(lines(normalize(held)), lines(expected)))
          ) {
            // The field holds other text too, so its length says nothing of what went wrong.
            valueMismatch = 'missing'
          }
        }
      }
    } else if (text !== '') {
      await this.settle(50)
    }
    const after = this.#focusedFrameMatches(focused)
      ? await this.#callFocusedFrame(focused.frame, 'actionContext')
      : null
    const feedback = formatActionFeedback(before, after, submit ? 'type-submit' : 'type')
    return {
      label: focused.label,
      ...(feedback.length > 0 ? { feedback } : {}),
      ...(valueMismatch !== undefined ? { valueMismatch } : {}),
    }
  }

  async press(key: string, target: KeyTarget = {}): Promise<void> {
    const press = parseKey(key)
    if (!press) throw new AgentError(`Unknown key "${key}". Examples: Enter, Escape, Control+A.`)
    this.#mustDrive()
    await this.#dispatchKeyPress(press, target)
    await this.settle()
  }

  async selectOption(ref: number, option: string): Promise<string> {
    const resolved = await this.#resolveRef(ref)
    if (this.#isWatched()) {
      const { target: list } = await this.#locateTarget(ref, {
        allowLocalCovered: true,
        allowAncestorCovered: true,
      })
      await this.#glide(list)
    }
    const label = await this.#frames.call(resolved.frame, 'choose', resolved.entry.localRef, option)
    if (label === null) throw new AgentError(`No list [${ref}] with the option "${option}".`)
    await this.settle()
    return label
  }

  async scroll(deltaY: number, ref?: number): Promise<void> {
    const target =
      ref === undefined
        ? undefined
        : (
            await this.#locateTarget(ref, {
              allowLocalCovered: true,
              allowAncestorCovered: true,
            })
          ).target
    const viewport = target ? null : await this.#viewport()
    const x = target?.x ?? (viewport ? viewport.width / 2 : 0)
    const y = target?.y ?? (viewport ? viewport.height / 2 : 0)
    const watched = this.#isWatched()
    if (watched && target) await this.#glide(target)
    let scrolled = 0
    for (const part of watched ? easedSteps(deltaY) : [deltaY]) {
      this.#mustDrive()
      await this.#send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x,
        y,
        deltaX: 0,
        deltaY: part - scrolled,
      })
      scrolled = part
    }
    await sleep(watched ? 250 : 100)
  }

  async upload(ref: number, files: string[], expectedOrigin: string): Promise<string> {
    if (!isWebOrigin(expectedOrigin)) {
      throw new AgentError(
        'That field is in a frame that does not say which site it is, so no files go there.',
      )
    }
    const { target, resolved } = await this.#locateTarget(ref, {
      allowLocalCovered: true,
      allowAncestorCovered: false,
    })
    if (!isWebOrigin(resolved.policy.effectiveOrigin)) {
      throw new AgentError(
        'That field is in a frame that does not say which site it is, so no files go there.',
      )
    }
    if (
      resolved.entry.origin !== expectedOrigin ||
      resolved.policy.effectiveOrigin !== expectedOrigin
    ) {
      throw new AgentError(
        `Upload target origin changed from ${expectedOrigin}: call read_page again.`,
      )
    }
    const expectedSession = resolved.frame.session
    const expectedFrameId = resolved.frame.id
    const expectedLoaderId = resolved.frame.loaderId ?? resolved.entry.loaderId
    const watchedFrameIds = new Set([
      expectedFrameId,
      ...resolved.entry.frameChain.map((step) => step.frameId),
    ])
    const watchedSessions = new Set(
      [expectedSession, ...resolved.entry.frameChain.map((step) => step.session)].filter(
        (session): session is string => session !== undefined,
      ),
    )
    const isSessionRoot =
      resolved.frame.parent === null || resolved.frame.parent.session !== expectedSession
    const verifyLiveFrame = (): boolean =>
      this.#frames.matchesFrame(expectedFrameId, expectedSession, expectedOrigin, expectedLoaderId)
    // Before the wait for the file dialog starts, which is shorter than the wait for a page.
    const { at } = await this.#aim(target, {
      wanted: resolved.frame,
      relocate: () => this.#relocate(ref, { allowLocalCovered: true }),
    })
    let timer: NodeJS.Timeout | undefined
    const chosen = new Promise<{ backendNodeId: number; sessionId: string | undefined }>(
      (resolve, reject) => {
        timer = setTimeout(() => {
          reject(new AgentError('The page did not ask for a file after the click.'))
        }, 5000)
        this.#fileChooser = {
          watchedFrameIds,
          watchedSessions,
          abort: (reason) => {
            clearTimeout(timer)
            reject(new AgentError(reason))
          },
          onEvent: (event) => {
            if (event.sessionId !== expectedSession) return
            if (event.frameId !== undefined) {
              if (event.frameId !== expectedFrameId) return
            } else if (!isSessionRoot) {
              return
            }
            if (!verifyLiveFrame()) {
              clearTimeout(timer)
              reject(
                new AgentError(
                  `Upload target navigated away from ${expectedOrigin}: call read_page again.`,
                ),
              )
              return
            }
            clearTimeout(timer)
            resolve({ backendNodeId: event.backendNodeId, sessionId: event.sessionId })
          },
        }
      },
    )
    const [chooser] = await Promise.all([chosen, this.clickAt(at.x, at.y)]).finally(() => {
      clearTimeout(timer)
      this.#fileChooser = null
    })
    for (const file of files) {
      const info = await lstat(file).catch(() => null)
      if (!info?.isFile()) {
        throw new AgentError(`"${file}" is no longer a regular file.`)
      }
    }
    if (!verifyLiveFrame()) {
      throw new AgentError(
        `Upload target navigated away from ${expectedOrigin}: call read_page again.`,
      )
    }
    await this.#send(
      'DOM.setFileInputFiles',
      { files, backendNodeId: chooser.backendNodeId },
      chooser.sessionId,
    )
    await this.settle()
    return target.label
  }

  /**
   * What the browser typed comes out as dots, and so do the passwords, as `cover.ts` says. It takes
   * its own turn, and the picture is judged after it: what is done to the page must not tell it what
   * was found. A page that changed meanwhile is pictured again, at most twice.
   */
  async screenshot(fullPage: boolean, passwords: () => Passwords | null): Promise<Screenshot> {
    for (let again = 2; ; again--) {
      const { shot, judge } = await this.do(() => this.#shoot(fullPage, passwords()))
      await this.#pendingCursor
      try {
        await judge()
        return shot
      } catch (error: unknown) {
        if (again === 0 || !(error instanceof PageChanged)) throw error
      }
    }
  }

  async #shoot(
    fullPage: boolean,
    passwords: Passwords | null,
  ): Promise<{ shot: Screenshot; judge: () => Promise<void> }> {
    const hideCursor = this.#cursorShown
    if (hideCursor) await this.#call('showCursor', false).catch(() => undefined)
    try {
      const targets: CoverTarget[] = []
      const allFrames = await this.#frames.all()
      const depthOf = (frame: Frame): number => {
        let depth = 0
        for (let cur = frame.parent; cur !== null; cur = cur.parent) depth++
        return depth
      }
      const orderedFrames = [...allFrames].sort((a, b) => depthOf(a) - depthOf(b))
      const blockedIds = new Set<string>()
      for (const frame of orderedFrames) {
        if (frame.parent !== null && blockedIds.has(frame.parent.id)) {
          blockedIds.add(frame.id)
          continue
        }
        let blockedAncestor = false
        for (let current: Frame | null = frame; current !== null; current = current.parent) {
          if (isInternalNonWebUrl(current.url) || isCaptchaUrl(current.url)) {
            blockedAncestor = true
            break
          }
        }
        if (blockedAncestor) {
          blockedIds.add(frame.id)
          continue
        }

        let policy = this.#frames.classifyChain(frame)
        if (policy.action === 'captcha' || (policy.action === 'skip' && policy.reason !== 'ad')) {
          blockedIds.add(frame.id)
          continue
        }
        if (frame.parent !== null && isBlankOrSrcdocUrl(frame.url) && policy.action === 'allow') {
          const owner = await withTimeout(
            this.#frames.ownerInfoIn(frame.parent, frame.id),
            FRAME_READ_TIMEOUT,
          )
          if (!owner) {
            blockedIds.add(frame.id)
            continue
          }
          policy = this.#frames.classifyChain(frame, {
            src: owner.src,
            sandboxed: owner.sandboxed,
          })
          if (policy.action === 'captcha' || (policy.action === 'skip' && policy.reason !== 'ad')) {
            blockedIds.add(frame.id)
            continue
          }
        }

        // An advertisement is not covered: whatever hides other frames hides it too.
        if (policy.action === 'allow') {
          targets.push({ frame, expectedOrigin: policy.effectiveOrigin })
        }
      }
      const { taken, isPartlyBlank, judge } = await pictureCovered(
        this.#frames,
        allFrames,
        targets,
        passwords,
        async () => {
          const metrics = await this.#send<LayoutMetrics>('Page.getLayoutMetrics')
          const clip = fullPage ? this.#wholePageClip(metrics) : undefined
          const { data } = await this.#send<{ data: string }>('Page.captureScreenshot', {
            format: 'png',
            captureBeyondViewport: fullPage,
            ...(clip && { clip }),
          })
          return { metrics, data }
        },
      )
      const { metrics, data } = taken
      const png = Buffer.from(data, 'base64')
      const viewport = {
        width: wholePx(
          metrics.cssLayoutViewport?.clientWidth ?? metrics.layoutViewport?.clientWidth,
        ),
        height: wholePx(
          metrics.cssLayoutViewport?.clientHeight ?? metrics.layoutViewport?.clientHeight,
        ),
      }
      const scroll = {
        x: wholePx(
          metrics.cssVisualViewport?.pageX ??
            metrics.visualViewport?.pageX ??
            metrics.cssLayoutViewport?.pageX ??
            metrics.layoutViewport?.pageX,
        ),
        y: wholePx(
          metrics.cssVisualViewport?.pageY ??
            metrics.visualViewport?.pageY ??
            metrics.cssLayoutViewport?.pageY ??
            metrics.layoutViewport?.pageY,
        ),
      }
      const shot: Screenshot = {
        png,
        mime: 'image/png',
        viewport,
        image: pngDimensions(png),
        scroll,
        fullPage,
        isPartlyBlank,
      }
      return { shot, judge }
    } finally {
      if (hideCursor) {
        if (!this.#resting && this.#isWatched()) {
          await this.#call('showCursor', true).catch(() => undefined)
        } else {
          this.#cursorShown = false
        }
      }
    }
  }

  /** `asShown` is what the agent may see of the page: it must not learn more by guessing. */
  async waitFor(
    text: string,
    {
      gone,
      timeoutMs,
      asShown,
    }: { gone: boolean; timeoutMs: number; asShown: (page: string) => string },
  ): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      this.#mustDrive()
      if (
        asShown(await this.read({ scope: 'page', preserveRefs: true, hideSecrets: asShown }))
          .toLowerCase()
          .includes(text.toLowerCase()) !== gone
      )
        return true
      if (Date.now() >= deadline) return false
      await sleep(250)
    }
  }

  /** The sites of the sign-in forms here, also of those inside a frame. */
  signInSites(): Promise<{ secret: string[]; other: string[] }> {
    return signInSites(this.#frames)
  }

  /** One step for the agent, which sees nothing until it ends. */
  signIn(credentials: Credentials): Promise<SignIn> {
    return signIn(this.#hands(), credentials)
  }

  /** What the form for a new password here is like; null without one. */
  async viewNewPassword(isChange: boolean): Promise<NewPasswordView | null> {
    return (await newPasswordForm(this.#frames, isChange))?.view ?? null
  }

  fillNewPassword(password: NewPassword): Promise<boolean | null> {
    return fillNewPassword(this.#hands(), password)
  }

  #hands(): Hands {
    const page = this.#page
    return {
      frames: this.#frames,
      isWatched: this.#isWatched,
      isPaused: () => this.#driver.paused,
      isClosed: () => page.isDestroyed(),
      isLoading: (withFrames) => (withFrames ? page.isLoading() : page.isLoadingMainFrame()),
      pointAt: async (place) => {
        await this.#glide(place)
        if (this.#isWatched()) {
          await this.#call('tapCursor').catch(() => undefined)
          await sleep(TAP)
        }
      },
      clickAt: (x, y, aim) => this.clickAt(x, y, aim),
      press: (key, target) => this.press(key, target),
    }
  }

  /** Page errors and failed requests since the last call. */
  takeProblems(): string[] {
    const problems = this.#problems
    this.#problems = []
    return problems
  }

  /** Dialogs answered since the last call. */
  takeNotes(): string[] {
    const notes = this.#notes
    this.#notes = []
    return notes
  }

  async #resolveRef(ref: number): Promise<ResolvedRef> {
    const entry = this.#refs.get(ref)
    if (!entry) throw staleRefError(ref)

    const allFrames = await this.#frames.all()
    const liveFrame = allFrames.find((frame) => frame.id === entry.frameId)
    if (!liveFrame || liveFrame.session !== entry.session) throw staleRefError(ref)
    if (entry.loaderId !== undefined && liveFrame.loaderId !== entry.loaderId) {
      throw staleRefError(ref)
    }

    const chain = frameChainOf(liveFrame)
    if (chain.length !== entry.frameChain.length) throw staleRefError(ref)
    for (let index = 0; index < chain.length; index++) {
      const actual = chain[index]
      const expected = entry.frameChain[index]
      if (
        !actual ||
        !expected ||
        actual.id !== expected.frameId ||
        actual.session !== expected.session
      ) {
        throw staleRefError(ref)
      }
    }

    let parentOrigin: string | undefined
    let parentAllowed: boolean | undefined
    let finalPolicy: FramePolicy = { action: 'skip', reason: 'non-web' }

    for (let index = 0; index < chain.length; index++) {
      const node = chain[index]
      if (!node) throw staleRefError(ref)
      if (index === 0) {
        finalPolicy = this.#frames.classify(node)
      } else {
        const parent = chain[index - 1]
        if (!parent) throw staleRefError(ref)
        const owner = await this.#frames.ownerInfoIn(parent, node.id).catch(() => null)
        if (
          !owner ||
          !owner.visible ||
          owner.displayHidden ||
          owner.opacityHidden ||
          owner.inertOrHidden ||
          owner.clippedOut ||
          owner.isOffscreenTracker ||
          owner.width < 24 ||
          owner.height < 24
        ) {
          throw staleRefError(ref)
        }
        finalPolicy = this.#frames.classify(node, {
          ownerSrc: owner.src,
          ownerSandboxed: owner.sandboxed,
          parentOrigin,
          parentAllowed,
        })
      }
      if (finalPolicy.action !== 'allow') throw staleRefError(ref)
      parentAllowed = true
      parentOrigin = finalPolicy.effectiveOrigin
    }

    if (finalPolicy.action !== 'allow' || finalPolicy.effectiveOrigin !== entry.origin) {
      throw staleRefError(ref)
    }

    return { entry, frame: liveFrame, policy: finalPolicy }
  }

  async #locateTarget(
    ref: number,
    {
      scroll = true,
      allowLocalCovered = false,
      allowAncestorCovered = false,
    }: {
      scroll?: LocateScroll
      allowLocalCovered?: boolean
      allowAncestorCovered?: boolean
    } = {},
  ): Promise<{ target: Target; resolved: ResolvedRef }> {
    const resolved = await this.#resolveRef(ref)
    if (!resolved.frame.parent) {
      if (scroll === true && this.#isWatched()) {
        await this.#scrollTo(resolved)
      }
      const target = await this.#frames.call(
        resolved.frame,
        'locate',
        resolved.entry.localRef,
        scroll,
      )
      if (!target) throw staleRefError(ref)
      if (target.coveredBy !== null && !allowLocalCovered) {
        throw new AgentError(`"${target.label}" cannot be clicked: covered by ${target.coveredBy}.`)
      }
      return { target, resolved }
    }

    // Inside child frames, scroll ONLY local overflow containers + child window (no cross-process scrollIntoView).
    let localTarget = await this.#frames.call(
      resolved.frame,
      'locate',
      resolved.entry.localRef,
      scroll,
      true,
    )
    if (!localTarget) throw staleRefError(ref)

    if (scroll !== false) {
      let scrolledAny = false
      let pt: Point = { x: localTarget.x, y: localTarget.y }
      for (let inner = resolved.frame; inner.parent !== null; inner = inner.parent) {
        const isSessionRoot =
          inner.parent.parent === null || inner.parent.parent.session !== inner.parent.session
        const box = await this.#frames.frameBoxIn(inner.parent, inner.id, isSessionRoot)
        if (!box) throw staleRefError(ref)
        const ptInParent = mapPointInBox(box, pt)
        const didScroll = await this.#frames.scrollOwnerToPoint(inner.parent, inner.id, ptInParent)
        if (didScroll) {
          scrolledAny = true
          const updatedBox = await this.#frames.frameBoxIn(inner.parent, inner.id, isSessionRoot)
          if (!updatedBox) throw staleRefError(ref)
          pt = mapPointInBox(updatedBox, pt)
        } else {
          pt = ptInParent
        }
      }
      if (scrolledAny) {
        await sleep(ANCESTOR_SCROLL_PAUSE)
        localTarget = await this.#frames.call(
          resolved.frame,
          'locate',
          resolved.entry.localRef,
          false,
          true,
        )
        if (!localTarget) throw staleRefError(ref)
      }
    }

    if (localTarget.coveredBy !== null && !allowLocalCovered) {
      throw new AgentError(
        `"${localTarget.label}" cannot be clicked: covered by ${localTarget.coveredBy}.`,
      )
    }

    // Verify every ancestor frame owner is unhidden, unclipped and topmost at the target point.
    let ptForHit: Point = { x: localTarget.x, y: localTarget.y }
    for (let inner = resolved.frame; inner.parent !== null; inner = inner.parent) {
      const isSessionRoot =
        inner.parent.parent === null || inner.parent.parent.session !== inner.parent.session
      const box = await this.#frames.frameBoxIn(inner.parent, inner.id, isSessionRoot)
      if (!box) throw staleRefError(ref)
      const ptInParent = mapPointInBox(box, ptForHit)
      const hit = await this.#frames.hitCheckOwner(inner.parent, inner.id, ptInParent)
      if (!hit || hit.hidden) throw staleRefError(ref)
      if (!hit.ok && !allowAncestorCovered) {
        throw new AgentError(
          `"${localTarget.label}" cannot be clicked: covered by ${hit.coveredBy ?? 'overlay'}.`,
        )
      }
      ptForHit = ptInParent
    }

    const pagePoint = await this.#frames.mapPointToPage(resolved.frame, {
      x: localTarget.x,
      y: localTarget.y,
    })
    const pageRect = await this.#frames.mapBoxToPage(resolved.frame, localTarget.rect)
    if (!pagePoint || !pageRect) throw staleRefError(ref)

    return {
      target: {
        ...localTarget,
        x: pagePoint.x,
        y: pagePoint.y,
        rect: pageRect,
      },
      resolved,
    }
  }

  async #viewport(): Promise<{ width: number; height: number } | null> {
    const metrics = await this.#send<LayoutMetrics>('Page.getLayoutMetrics')
    const width = metrics.cssLayoutViewport?.clientWidth ?? metrics.layoutViewport?.clientWidth
    const height = metrics.cssLayoutViewport?.clientHeight ?? metrics.layoutViewport?.clientHeight
    if (
      typeof width !== 'number' ||
      typeof height !== 'number' ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width < 0 ||
      height < 0
    ) {
      return null
    }
    return { width, height }
  }

  async #actionContext(resolved?: ResolvedRef): Promise<ActionContext | null> {
    if (this.#page.isDestroyed()) return null
    const context = resolved
      ? await this.#frames
          .call(resolved.frame, 'actionContext', resolved.entry.localRef)
          .catch(() => null)
      : await this.#call('actionContext').catch(() => null)
    return typeof context === 'object' && context !== null ? context : null
  }

  async #point(x: number, y: number): Promise<void> {
    await this.#glide({ x, y })
    // The person may have taken the page while the cursor was on its way.
    this.#mustDrive()
    await this.#send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  }

  get #look(): CursorLook {
    return { name: this.#driver.title, color: this.#driver.color, step: this.#driver.doing }
  }

  async #glide({ x, y }: Point): Promise<void> {
    this.#cursor = { x, y }
    if (!this.#isWatched()) return
    this.#cursorShown = true
    const wait = await this.#call('moveCursor', { x, y }, this.#look, true).catch(() => 0)
    await sleep(wait)
  }

  #showCursor(): Promise<void> {
    if (this.#resting || !this.#isWatched()) return Promise.resolve()
    // Only decoration: a page that cannot show it must not stop the agent.
    const task = this.#call('placeCursor', this.#cursor, this.#look).then(
      () => {
        this.#cursorShown = true
      },
      () => undefined,
    )
    this.#pendingCursor = task
    void task.finally(() => {
      if (this.#pendingCursor === task) this.#pendingCursor = null
    })
    return task
  }

  /** Scrolls to an element at a pace the eye can follow. */
  async #scrollTo(resolved: ResolvedRef): Promise<void> {
    const deadline = Date.now() + 1500
    let last = await this.#frames.call(resolved.frame, 'reveal', resolved.entry.localRef, true)
    while (Date.now() < deadline) {
      await sleep(60)
      const now = await this.#frames.call(resolved.frame, 'reveal', resolved.entry.localRef, false)
      if (now === last) return
      last = now
    }
  }

  #wholePageClip(metrics: LayoutMetrics): object | undefined {
    const content = metrics.cssContentSize ?? metrics.contentSize
    if (
      content?.width === undefined ||
      content.height === undefined ||
      !Number.isFinite(content.width) ||
      !Number.isFinite(content.height) ||
      content.width <= 0 ||
      content.height <= 0
    ) {
      return undefined
    }
    // Chromium cannot draw a picture taller than this.
    const height = Math.min(content.height, 16_000)
    return { x: 0, y: 0, width: content.width, height, scale: 1 }
  }

  #enableChildSession(session: string): Promise<void> {
    if (this.#resting) return Promise.resolve()
    const task = (async () => {
      const commands: readonly [string, object][] = [
        ['Page.enable', {}],
        ['DOM.enable', {}],
        ['Runtime.enable', {}],
        ['Page.setInterceptFileChooserDialog', { enabled: true }],
        ['Emulation.setFocusEmulationEnabled', { enabled: true }],
      ]
      for (const [method, params] of commands) {
        if (this.#resting) return
        await this.#send(method, params, session).catch(() => undefined)
      }
    })()
    this.#enablingSessions.add(task)
    void task.finally(() => {
      this.#enablingSessions.delete(task)
    })
    return task
  }

  #attach(): Promise<void> {
    this.#ready ??= (async () => {
      if (!this.#page.debugger.isAttached()) this.#page.debugger.attach('1.3')
      await Promise.all([
        this.#send('Page.enable'),
        this.#send('DOM.enable'),
        this.#send('Runtime.enable').catch(() => undefined),
        this.#send('Network.enable'),
        this.#frames.watch(),
        this.#send('Page.setInterceptFileChooserDialog', { enabled: true }),
        // The page behaves as if it were in use, without ever taking the person's focus.
        this.#send('Emulation.setFocusEmulationEnabled', { enabled: true }),
        ...this.#frames.sessions().map((session) => this.#enableChildSession(session)),
      ])
    })().catch((error: unknown) => {
      this.#ready = null
      throw error
    })
    return this.#ready
  }

  #call<Name extends keyof PageTools>(
    name: Name,
    ...args: Parameters<PageTools[Name]>
  ): Promise<ReturnType<PageTools[Name]>> {
    return this.#frames.callPage(name, ...args)
  }

  async #send<Result = unknown>(
    method: string,
    params: object = {},
    session?: string,
    effect: Effect = effectOfCommand(method, params),
  ): Promise<Result> {
    const isInput = method.startsWith('Input.')
    if (isInput) this.#acting++
    const send = (): Promise<unknown> => this.#page.debugger.sendCommand(method, params, session)
    let timer: NodeJS.Timeout | undefined
    const tooLate = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new AgentError(`The page did not answer (${method}).`))
      }, COMMAND_TIMEOUT)
    })
    try {
      // Nothing waits between the check and the command.
      const sent = effect === 'acts' ? this.act(send) : effect === 'ends' ? this.#end(send) : send()
      return (await Promise.race([sent, tooLate])) as Result
    } finally {
      clearTimeout(timer)
      if (isInput) this.#acting--
    }
  }

  /**
   * The tab was made without native dialogs, because its agent answers them. Electron looks at
   * that preference for every dialog, so the person gets the usual ones while the page is theirs.
   * shortcut: Electron has no box for `prompt()`, which gets "cancelled"; needs one of our own.
   */
  #letPersonAnswer(): void {
    const read: unknown = Reflect.get(this.#page, 'getLastWebPreferences')
    if (typeof read !== 'function') return
    Reflect.set(this.#page, 'getLastWebPreferences', () => {
      const preferences: unknown = Reflect.apply(read, this.#page, [])
      if (typeof preferences !== 'object' || preferences === null) return preferences
      return { ...preferences, disableDialogs: !this.#isWithPerson }
    })
  }

  get #isWithPerson(): boolean {
    return this.#resting || this.#driver.paused
  }

  #problem(text: string): void {
    this.#problems.push(text.slice(0, LONGEST_PROBLEM))
    if (this.#problems.length > KEPT_PROBLEMS) this.#problems.shift()
  }

  #pruneRefsForSession(sessionId: string): void {
    for (const [ref, entry] of this.#refs) {
      if (
        entry.session === sessionId ||
        entry.frameChain.some((step) => step.session === sessionId)
      ) {
        this.#refs.delete(ref)
      }
    }
  }

  #pruneRefsForFrame(frameId: string): void {
    for (const [ref, entry] of this.#refs) {
      if (entry.frameId === frameId || entry.frameChain.some((step) => step.frameId === frameId)) {
        this.#refs.delete(ref)
      }
    }
  }

  #onEvent(method: string, params: unknown, eventSession: string | undefined): void {
    const on = <Name extends keyof ProtocolEvents>(
      name: Name,
      handle: (event: ProtocolEvents[Name]) => void,
    ): void => {
      if (method === name) handle(params as ProtocolEvents[Name])
    }
    on('Page.javascriptDialogOpening', ({ type, message, defaultPrompt }) => {
      if (this.#isWithPerson) return
      const accept = type === 'alert' || type === 'beforeunload' || this.#acceptDialogs
      this.#notes.push(
        `The page asked (${type}) "${message}": ${accept ? 'accepted' : 'dismissed'}`,
      )
      this.#send(
        'Page.handleJavaScriptDialog',
        { accept, promptText: defaultPrompt ?? '' },
        eventSession,
        // One that comes while the agent does nothing is not its doing.
        this.#stepping > 0 ? 'acts' : 'reads',
      ).catch((error: unknown) => {
        this.#problem(`dialog: ${String(error)}`)
      })
    })
    on('Target.attachedToTarget', ({ sessionId }) => {
      this.#frames.onAttached(sessionId)
      if (!this.#resting) {
        void this.#enableChildSession(sessionId)
      }
    })
    on('Target.detachedFromTarget', ({ sessionId }) => {
      this.#frames.onDetached(sessionId)
      this.#proofs.onCleared(sessionId)
      this.#pruneRefsForSession(sessionId)
      if (this.#fileChooser?.watchedSessions.has(sessionId)) {
        this.#fileChooser.abort('Upload cancelled: the frame disconnected before selecting a file.')
      }
    })
    on('Page.fileChooserOpened', ({ backendNodeId, frameId }) => {
      if (backendNodeId !== undefined) {
        this.#fileChooser?.onEvent({ backendNodeId, sessionId: eventSession, frameId })
      }
    })
    on('Page.frameNavigated', ({ frame }) => {
      if (typeof frame?.id !== 'string') return
      const isRoot = eventSession === undefined && frame.parentId === undefined
      if (isRoot) {
        this.#cursorShown = false
        this.#refs.clear()
      } else {
        this.#pruneRefsForFrame(frame.id)
      }
      this.#frames.onFrameNavigated(frame.id, eventSession, isRoot, {
        ...(typeof frame.url === 'string' ? { url: frame.url } : {}),
        ...(typeof frame.securityOrigin === 'string'
          ? { securityOrigin: frame.securityOrigin }
          : {}),
        ...(typeof frame.loaderId === 'string' ? { loaderId: frame.loaderId } : {}),
      })
      if (this.#fileChooser?.watchedFrameIds.has(frame.id)) {
        this.#fileChooser.abort('Upload cancelled: the frame navigated before selecting a file.')
      }
    })
    on('Page.frameDetached', ({ frameId }) => {
      if (typeof frameId === 'string') {
        this.#frames.onFrameDetached(frameId, eventSession)
        this.#pruneRefsForFrame(frameId)
        if (this.#fileChooser?.watchedFrameIds.has(frameId)) {
          this.#fileChooser.abort('Upload cancelled: the frame detached before selecting a file.')
        }
      }
    })
    on('Runtime.executionContextCreated', ({ context }) => {
      this.#proofs.onCreated(eventSession, context)
    })
    on('Runtime.executionContextDestroyed', ({ executionContextId, executionContextUniqueId }) => {
      this.#proofs.onDestroyed(eventSession, executionContextUniqueId)
      if (typeof executionContextId === 'number') {
        this.#frames.onExecutionContextDestroyed(executionContextId, eventSession)
      }
    })
    on('Runtime.executionContextsCleared', () => {
      this.#proofs.onCleared(eventSession)
      this.#frames.onExecutionContextsCleared(eventSession)
    })
    on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
      this.#problem(`error: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`)
    })
    on('Runtime.consoleAPICalled', ({ type, args }) => {
      if (type !== 'error') return
      this.#problem(`console: ${args.map((arg) => String(arg.value ?? arg.description)).join(' ')}`)
    })
    on('Network.responseReceived', ({ response }) => {
      if (response.status >= 400) this.#problem(`request: ${response.status} ${response.url}`)
    })
  }
}
