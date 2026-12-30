import { sleep } from '../sleep.ts'
import { AgentError } from './agent-error.ts'
import type { CursorLook, Point } from './cursor-script.ts'
import { parseKey } from './keys.ts'
import { PageFrames, type Frame } from './page-frames.ts'
import type { PageTools, Target } from './page-script.ts'
import { fillNewPassword, newPasswordForm, type NewPassword } from './new-password.ts'
import type { NewPasswordView } from './page-script.ts'
import { signIn, signInSites, type Credentials, type Hands, type SignIn } from './sign-in.ts'
import { TYPING_PAUSE, typedSteps } from './typing.ts'

const LOAD_TIMEOUT = 20_000
const COMMAND_TIMEOUT = 15_000
const KEPT_PROBLEMS = 50
const LONGEST_PROBLEM = 8000
/** Long enough to see the press before the page reacts to it. */
const TAP = 110
const SCROLL_STEPS = 18

export interface PageDebugger {
  on(event: 'detach', listener: () => void): unknown
  on(event: 'message', listener: (event: unknown, method: string, params: unknown) => void): unknown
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

interface Driver {
  readonly title: string
  readonly color: string
  readonly doing: string | null
  readonly paused: boolean
}

interface ProtocolEvents {
  'Page.javascriptDialogOpening': { type: string; message: string; defaultPrompt?: string }
  'Page.fileChooserOpened': { backendNodeId?: number }
  'Runtime.exceptionThrown': {
    exceptionDetails: { text: string; exception?: { description?: string } }
  }
  'Runtime.consoleAPICalled': {
    type: string
    args: { value?: string | number | boolean | null; description?: string }[]
  }
  'Target.attachedToTarget': { sessionId: string }
  'Target.detachedFromTarget': { sessionId: string }
  'Network.responseReceived': { response: { url: string; status: number } }
}

/** How far a scroll has gone after each step, slow at both ends. */
function easedSteps(distance: number): number[] {
  return Array.from({ length: SCROLL_STEPS }, (_, index) => {
    const time = (index + 1) / SCROLL_STEPS
    return Math.round(distance * time ** 2 * (3 - 2 * time))
  })
}

/** Drives one tab from inside the browser: no system mouse, no keyboard, no focus. */
export class AgentPage {
  readonly #page: AgentWebContents
  readonly #driver: Driver
  readonly #isWatched: () => boolean
  readonly #frames = new PageFrames((...command) => this.#send(...command))
  #cursor: Point | null = null
  #ready: Promise<void> | null = null
  #queue: Promise<unknown> = Promise.resolve()
  #notes: string[] = []
  #problems: string[] = []
  #acceptDialogs = true
  #acting = 0
  #resting = false
  #onFileChooser: ((backendNodeId: number) => void) | null = null

  /** `isWatched` tells whether the person sees the page: only then is movement worth its time. */
  constructor(page: AgentWebContents, driver: Driver, isWatched: () => boolean) {
    this.#page = page
    this.#letPersonAnswer()
    this.#driver = driver
    this.#isWatched = isWatched
    page.debugger.on('detach', () => {
      this.#ready = null
    })
    page.debugger.on('message', (_event, method, params: unknown) => {
      this.#onEvent(method, params)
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

  /** The person may take the page while steps wait for their turn, or in the middle of one. */
  #mustDrive(): void {
    if (this.#isWithPerson) {
      throw new AgentError('The person has control of this tab. Call wait_for_human.')
    }
  }

  #enqueue<Result>(step: () => Promise<Result>): Promise<Result> {
    const run = this.#queue.then(async () => {
      await this.#attach()
      const result = await step()
      // The step may have led to another page, which does not have the cursor yet.
      void this.#showCursor()
      return result
    })
    this.#queue = run.catch(() => undefined)
    return run
  }

  async navigate(url: string): Promise<void> {
    void this.#page.loadURL(url).catch(() => {
      // The tab records why; `summary` reports it.
    })
    await this.settle()
  }

  /** Waits for the page to stop loading, within a limit: some pages never do. */
  async settle(): Promise<void> {
    await sleep(150)
    const deadline = Date.now() + LOAD_TIMEOUT
    while (!this.#page.isDestroyed() && this.#page.isLoadingMainFrame() && Date.now() < deadline) {
      await sleep(100)
    }
  }

  /** While its agent is away the page is an ordinary one for the person. */
  rest(): Promise<void> {
    this.#resting = true
    return this.#enqueue(async () => {
      await this.#call('showCursor', false)
      await Promise.all([
        this.#send('Page.setInterceptFileChooserDialog', { enabled: false }),
        this.#send('Emulation.setFocusEmulationEnabled', { enabled: false }),
        this.#send('Network.disable'),
        this.#send('Runtime.disable'),
      ])
    })
  }

  resume(): void {
    this.#resting = false
    // The next step switches on again what `rest` switched off.
    this.#ready = null
  }

  read(): Promise<string> {
    return this.#call('read')
  }

  async click(ref: number, { double = false, acceptDialogs = true } = {}): Promise<string> {
    const target = await this.#locate(ref)
    if (target.kind === 'select') throw new AgentError('This is a list: use select_option.')
    if (target.kind === 'file') throw new AgentError('This is a file field: use upload_files.')
    await this.clickAt(target.x, target.y, { double, acceptDialogs })
    return target.label
  }

  async clickAt(
    x: number,
    y: number,
    { double = false, acceptDialogs = true } = {},
  ): Promise<void> {
    this.#acceptDialogs = acceptDialogs
    await this.#point(x, y)
    if (this.#isWatched()) {
      await this.#call('tapCursor')
      await sleep(TAP)
    }
    this.#mustDrive()
    for (let clickCount = 1; clickCount <= (double ? 2 : 1); clickCount++) {
      const button = { x, y, button: 'left', clickCount }
      await this.#send('Input.dispatchMouseEvent', { type: 'mousePressed', ...button })
      await this.#send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...button })
    }
    await this.settle()
  }

  async type(ref: number, text: string, { submit = false } = {}): Promise<string> {
    const label = await this.click(ref)
    await this.#call('selectText')
    if (text === '') await this.press('Backspace')
    else {
      let typed = ''
      for (const now of this.#isWatched() ? typedSteps(text) : [text]) {
        if (typed !== '') await sleep(TYPING_PAUSE)
        this.#mustDrive()
        await this.#send('Input.insertText', { text: now.slice(typed.length) })
        typed = now
      }
    }
    if (submit) await this.press('Enter')
    return label
  }

  async press(key: string): Promise<void> {
    const press = parseKey(key)
    if (!press) throw new AgentError(`Unknown key "${key}". Examples: Enter, Escape, Control+A.`)
    await this.#send('Input.dispatchKeyEvent', {
      type: press.text ? 'keyDown' : 'rawKeyDown',
      ...press,
    })
    await this.#send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: press.key,
      code: press.code,
      modifiers: press.modifiers,
      windowsVirtualKeyCode: press.windowsVirtualKeyCode,
    })
    await this.settle()
  }

  async selectOption(ref: number, option: string): Promise<string> {
    if (this.#isWatched()) {
      const list = await this.#locate(ref, true)
      await this.#glide(list)
    }
    const label = await this.#call('choose', ref, option)
    if (label === null) throw new AgentError(`No list [${ref}] with the option "${option}".`)
    await this.settle()
    return label
  }

  async scroll(deltaY: number, ref?: number): Promise<void> {
    const target = ref === undefined ? undefined : await this.#locate(ref, true)
    const size = await this.#send<{
      cssLayoutViewport: { clientWidth: number; clientHeight: number }
    }>('Page.getLayoutMetrics')
    const { clientWidth, clientHeight } = size.cssLayoutViewport
    const x = target?.x ?? clientWidth / 2
    const y = target?.y ?? clientHeight / 2
    const watched = this.#isWatched()
    if (watched && target) await this.#glide(target)
    let scrolled = 0
    for (const part of watched ? easedSteps(deltaY) : [deltaY]) {
      await this.#send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x,
        y,
        deltaX: 0,
        deltaY: part - scrolled,
      })
      scrolled = part
    }
    await sleep(250)
  }

  async upload(ref: number, files: string[]): Promise<string> {
    const target = await this.#locate(ref, true)
    const chosen = new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new AgentError('The page did not ask for a file after the click.'))
      }, 5000)
      this.#onFileChooser = (node) => {
        clearTimeout(timer)
        resolve(node)
      }
    })
    const [backendNodeId] = await Promise.all([chosen, this.clickAt(target.x, target.y)]).finally(
      () => {
        this.#onFileChooser = null
      },
    )
    await this.#send('DOM.setFileInputFiles', { files, backendNodeId })
    await this.settle()
    return target.label
  }

  /** What each site already has, as `secretsOf` tells, comes out as dots. */
  async screenshot(fullPage: boolean, secretsOf: (origin: string) => string[]): Promise<string> {
    await this.#call('showCursor', false)
    let veiled: Frame[] = []
    try {
      veiled = (await this.#frames.all()).filter(
        ({ parent, origin }) => !parent || secretsOf(origin).length > 0,
      )
      // A frame that cannot be covered means no picture.
      await Promise.all(
        veiled.map((frame) => this.#frames.call(frame, 'veil', secretsOf(frame.origin))),
      )
      const { data } = await this.#send<{ data: string }>('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: fullPage,
        ...(fullPage && { clip: await this.#wholePage() }),
      })
      return data
    } finally {
      await this.#frames.callEach(veiled, 'unveil')
      await this.#call('showCursor', true)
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
        asShown(await this.read())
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

  fillNewPassword(password: NewPassword): Promise<boolean> {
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
        await this.#call('tapCursor')
        await sleep(TAP)
      },
      clickAt: (x, y) => this.clickAt(x, y),
      press: (key) => this.press(key),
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

  async #locate(ref: number, allowCovered = false): Promise<Target> {
    if (this.#isWatched()) await this.#scrollTo(ref)
    const target = await this.#call('locate', ref)
    if (!target) throw new AgentError(`[${ref}] is no longer on the page: call read_page again.`)
    if (target.coveredBy !== null && !allowCovered) {
      throw new AgentError(`"${target.label}" cannot be clicked: covered by ${target.coveredBy}.`)
    }
    return target
  }

  async #point(x: number, y: number): Promise<void> {
    await this.#glide({ x, y })
    await this.#send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  }

  get #look(): CursorLook {
    return { name: this.#driver.title, color: this.#driver.color, step: this.#driver.doing }
  }

  async #glide({ x, y }: Point): Promise<void> {
    this.#cursor = { x, y }
    await sleep(await this.#call('moveCursor', { x, y }, this.#look, this.#isWatched()))
  }

  async #showCursor(): Promise<void> {
    if (this.#resting || !this.#isWatched()) return
    // Only decoration: a page that cannot show it must not stop the agent.
    await this.#call('placeCursor', this.#cursor, this.#look).catch(() => undefined)
  }

  /** Scrolls to an element at a pace the eye can follow. */
  async #scrollTo(ref: number): Promise<void> {
    const deadline = Date.now() + 1500
    let last = await this.#call('reveal', ref, true)
    while (Date.now() < deadline) {
      await sleep(60)
      const now = await this.#call('reveal', ref, false)
      if (now === last) return
      last = now
    }
  }

  async #wholePage(): Promise<object> {
    const { cssContentSize } = await this.#send<{
      cssContentSize: { width: number; height: number }
    }>('Page.getLayoutMetrics')
    // Chromium cannot draw a picture taller than this.
    const height = Math.min(cssContentSize.height, 16_000)
    return { x: 0, y: 0, width: cssContentSize.width, height, scale: 1 }
  }

  #attach(): Promise<void> {
    this.#ready ??= (async () => {
      if (!this.#page.debugger.isAttached()) this.#page.debugger.attach('1.3')
      await Promise.all([
        this.#send('Page.enable'),
        this.#send('Runtime.enable'),
        this.#send('Network.enable'),
        this.#frames.watch(),
        this.#send('Page.setInterceptFileChooserDialog', { enabled: true }),
        // The page behaves as if it were in use, without ever taking the person's focus.
        this.#send('Emulation.setFocusEmulationEnabled', { enabled: true }),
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
  ): Promise<Result> {
    const isInput = method.startsWith('Input.')
    if (isInput) this.#acting++
    let timer: NodeJS.Timeout | undefined
    const tooLate = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new AgentError(`The page did not answer (${method}).`))
      }, COMMAND_TIMEOUT)
    })
    try {
      return (await Promise.race([
        this.#page.debugger.sendCommand(method, params, session),
        tooLate,
      ])) as Result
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

  #onEvent(method: string, params: unknown): void {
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
      this.#send('Page.handleJavaScriptDialog', { accept, promptText: defaultPrompt ?? '' }).catch(
        (error: unknown) => {
          this.#problem(`dialog: ${String(error)}`)
        },
      )
    })
    on('Target.attachedToTarget', ({ sessionId }) => {
      this.#frames.onAttached(sessionId)
    })
    on('Target.detachedFromTarget', ({ sessionId }) => {
      this.#frames.onDetached(sessionId)
    })
    on('Page.fileChooserOpened', ({ backendNodeId }) => {
      if (backendNodeId !== undefined) this.#onFileChooser?.(backendNodeId)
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
