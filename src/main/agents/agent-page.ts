import type { WebContents } from 'electron'
import { sleep } from '../sleep.ts'
import { createCursor, type CursorLook, type Point } from './cursor-script.ts'
import { parseKey } from './keys.ts'
import {
  createPageTools,
  type LoginField,
  type LoginView,
  type PageTools,
  type Target,
} from './page-script.ts'

const LOAD_TIMEOUT = 20_000
const COMMAND_TIMEOUT = 15_000
const KEPT_PROBLEMS = 50
const LONGEST_PROBLEM = 8000
/** Long enough to see the press before the page reacts to it. */
const TAP = 110
const TYPING_STEPS = 24
const TYPING_PAUSE = 28
const SCROLL_STEPS = 18
/** How long a site may take to react to a step of its sign-in. */
const SIGN_IN_STEP = 12_000
const SIGN_IN_STEPS = 8

/** Something the agent can act on, in words meant for it. */
export class AgentError extends Error {}

export interface Credentials {
  /** Every site that may get them. */
  origins: string[]
  /** Empty when the site asks only for a password. */
  username: string
  /** Empty when the site sends a code or a link by email instead. */
  password: string
  code: (() => string) | null
}

/** Where a sign-in stopped. */
export type SignIn =
  | { end: 'done' | 'needs-code' | 'needs-username' | 'email-sent' | 'no-form' }
  | { end: 'refused'; reason: string }
  | { end: 'elsewhere'; origin: string }

interface Driver {
  readonly name: string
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
  'Network.responseReceived': { response: { url: string; status: number } }
}

/** How far a scroll has gone after each step, slow at both ends. */
function easedSteps(distance: number): number[] {
  return Array.from({ length: SCROLL_STEPS }, (_, index) => {
    const time = (index + 1) / SCROLL_STEPS
    return Math.round(distance * time ** 2 * (3 - 2 * time))
  })
}

/** What a field holds after each step of typing: letter by letter, in larger steps if it is long. */
function typedSteps(text: string): string[] {
  const letters = Array.from(text)
  const count = Math.min(letters.length, TYPING_STEPS)
  return Array.from({ length: count }, (_, index) =>
    letters.slice(0, Math.ceil((letters.length * (index + 1)) / count)).join(''),
  )
}

/** Drives one tab from inside the browser: no system mouse, no keyboard, no focus. */
export class AgentPage {
  readonly #page: WebContents
  readonly #driver: Driver
  readonly #isWatched: () => boolean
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
  constructor(page: WebContents, driver: Driver, isWatched: () => boolean) {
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

  /** `secrets` are the ones the site already has: they come out as dots. */
  async screenshot(fullPage: boolean, secrets: string[]): Promise<string> {
    await this.#call('showCursor', false)
    try {
      await this.#call('veil', secrets)
      const { data } = await this.#send<{ data: string }>('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: fullPage,
        ...(fullPage && { clip: await this.#wholePage() }),
      })
      return data
    } finally {
      await this.#call('unveil')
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

  /**
   * Goes through a sign-in, whatever its order: looks at what the page asks for, gives it that,
   * and looks again. It is one step for the agent, which sees nothing until it ends.
   */
  async signIn(credentials: Credentials): Promise<SignIn> {
    try {
      return await this.#fillSignIn(credentials)
    } finally {
      // Some sites keep the form, hidden or disabled: "show password" would then reveal it.
      await this.#call('clearLogin').catch(() => undefined)
    }
  }

  async #fillSignIn({ origins, username, password, code }: Credentials): Promise<SignIn> {
    const given = new Set<LoginField | 'use-password'>()
    let view = await this.#call('viewLogin')
    for (let step = 0; step < SIGN_IN_STEPS; step++) {
      if (this.#driver.paused) throw new AgentError('The person took control during the sign-in.')
      const { origin } = view
      if (!origins.includes(origin)) {
        return given.size > 0 ? { end: 'elsewhere', origin } : { end: 'no-form' }
      }
      let next: LoginField | 'use-password'
      if (view.code && !view.password) {
        if (!code) return { end: 'needs-code' }
        next = 'code'
      } else if (view.password && password !== '') next = 'password'
      else if (view.username && given.size === 0 && username === '') {
        return { end: 'needs-username' }
      } else if (view.username && !given.has('username') && username !== '') next = 'username'
      else if (view.usePassword && password !== '') next = 'use-password'
      else if (given.has('password') || given.has('code')) {
        return view.username ? { end: 'refused', reason: view.alert } : { end: 'done' }
      } else if (given.has('username')) {
        if (password !== '' && view.username) return { end: 'refused', reason: view.alert }
        return password === '' ? { end: 'email-sent' } : { end: 'no-form' }
      } else return { end: 'no-form' }

      if (given.has(next)) return { end: 'refused', reason: view.alert }
      given.add(next)
      if (next === 'use-password') {
        if (view.usePassword) await this.clickAt(view.usePassword.x, view.usePassword.y)
      } else {
        if (next === 'password' && view.username && username !== '') {
          given.add('username')
          await this.#enter(origin, 'username', username)
        }
        const value = { username, password, code: code?.() ?? '' }[next]
        if (!(await this.#enter(origin, next, value))) return { end: 'no-form' }
        await this.#sendLogin(next)
      }
      view = await this.#afterStep(view)
    }
    return { end: 'no-form' }
  }

  /** Fills a field in. When the person is watching, the pointer goes there and the text is typed. */
  async #enter(origin: string, field: LoginField, value: string): Promise<boolean> {
    const place = this.#isWatched() ? await this.#call('loginField', field) : null
    if (place) {
      await this.#glide(place)
      await this.#call('tapCursor')
      await sleep(TAP)
      for (const typed of typedSteps(value).slice(0, -1)) {
        if (!(await this.#call('fillLogin', origin, field, typed))) return false
        await sleep(TYPING_PAUSE)
      }
    }
    return this.#call('fillLogin', origin, field, value)
  }

  /** Presses the button of the form; many only work a moment after the field is filled. */
  async #sendLogin(field: LoginField): Promise<void> {
    const deadline = Date.now() + 2000
    while (Date.now() < deadline) {
      await sleep(100)
      const button = await this.#call('loginButton', field)
      if (button) {
        await this.clickAt(button.x, button.y)
        return
      }
    }
    // Some send themselves once the last digit is in.
    await this.press('Enter')
  }

  /** Waits for the page to answer a step: other fields, another page, or a complaint. */
  async #afterStep(before: LoginView): Promise<LoginView> {
    const keyOf = ({ origin, username, password, code, usePassword, alert }: LoginView): string =>
      JSON.stringify([origin, username, password, code, usePassword !== null, alert])
    const deadline = Date.now() + SIGN_IN_STEP
    let last = before
    let stable = 0
    while (Date.now() < deadline) {
      await sleep(200)
      // Between two pages there is a moment with no page to ask.
      const now = await this.#call('viewLogin').catch(() => null)
      if (!now || this.#page.isLoadingMainFrame()) {
        stable = 0
        continue
      }
      stable = keyOf(now) === keyOf(last) ? stable + 1 : 0
      last = now
      // A page that is still drawing itself shows nothing for a moment.
      const isBlank = !now.username && !now.password && !now.code && now.usePassword === null
      if (keyOf(now) !== keyOf(before) && stable >= (isBlank ? 6 : 2)) return now
    }
    return last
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
    return { name: this.#driver.name, color: this.#driver.color, step: this.#driver.doing }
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

  async #call<Name extends keyof PageTools>(
    name: Name,
    ...args: Parameters<PageTools[Name]>
  ): Promise<ReturnType<PageTools[Name]>> {
    const { frameTree } = await this.#send<{ frameTree: { frame: { id: string } } }>(
      'Page.getFrameTree',
    )
    const { executionContextId } = await this.#send<{ executionContextId: number }>(
      'Page.createIsolatedWorld',
      { frameId: frameTree.frame.id, worldName: 'fresta' },
    )
    const expression = `(globalThis[Symbol.for('fresta')] ??= (${createPageTools.toString()})((${createCursor.toString()})())).${name}(...${JSON.stringify(args)})`
    const { result, exceptionDetails } = await this.#send<{
      result: { value?: unknown }
      exceptionDetails?: { exception?: { description?: string }; text: string }
    }>('Runtime.evaluate', { expression, contextId: executionContextId, returnByValue: true })
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    }
    return result.value as ReturnType<PageTools[Name]>
  }

  async #send<Result = unknown>(method: string, params: object = {}): Promise<Result> {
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
        this.#page.debugger.sendCommand(method, params),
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
