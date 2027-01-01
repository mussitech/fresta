import { isMfaLocation } from '../../shared/mfa.ts'
import { sleep } from '../sleep.ts'
import type { Aim, KeyTarget } from './agent-page.ts'
import { AgentError, PageReplaced } from './agent-error.ts'
import type { Point } from './cursor-script.ts'
import type { Frame, PageFrames } from './page-frames.ts'
import type { LoginField, LoginStep, LoginView } from './page-script.ts'
import { TYPING_PAUSE, typedSteps } from './typing.ts'

/** How long a site may take to react to a step of its sign-in. */
const STEP_TIMEOUT = 12_000
const MOST_STEPS = 8

export type LoginFrames = Pick<PageFrames, 'all' | 'call' | 'callEach' | 'placeOf' | 'inPage'>

export interface Credentials {
  /** Every site that may get them. */
  origins: string[]
  /** Empty when the site asks only for a password. */
  username: string
  /** Empty when the site sends a code or a link by email instead. */
  password: string
  getCode?: (origin: string) => Promise<string>
}

/** Where a sign-in stopped. */
export type SignIn =
  /** `withoutPassword`: it got there with no password typed, so it proves none. */
  | { end: 'done'; withoutPassword?: true }
  | { end: 'needs-code'; withoutPassword?: true }
  | { end: 'needs-username' }
  | { end: 'email-sent' }
  | { end: 'no-form' }
  | { end: 'refused'; reason: string; codeTried?: boolean; onMfa?: boolean }
  | { end: 'elsewhere'; origin: string }

/** What a sign-in needs from the page it is on. */
export interface Hands {
  readonly frames: LoginFrames
  isWatched: () => boolean
  isPaused: () => boolean
  /** A pop-up closes itself once the person is signed in. */
  isClosed: () => boolean
  isLoading: (withFrames: boolean) => boolean
  /** Shows the pointer there, as in a click. */
  pointAt: (place: Point) => Promise<void>
  clickAt: (x: number, y: number, aim: Aim) => Promise<void>
  press: (key: string, target: KeyTarget) => Promise<void>
  /** Test hook for deterministic timing without real sleeps. */
  wait?: (ms: number) => Promise<void>
  /** Test hook for controllable clock. */
  now?: () => number
}

/** A sign-in form, in the page or in one of its frames. */
interface Form {
  frame: Frame
  view: LoginView
}

const asksSecret = ({ view }: Form): boolean => view.password || view.code
const asksAnything = (form: Form): boolean =>
  asksSecret(form) || form.view.username || form.view.usePassword
const isMfaView = (view: LoginView): boolean =>
  view.code || view.codePending || isMfaLocation(view.path)

/** What the page and its frames ask for. The page is always there, and comes first. */
async function formsIn(frames: LoginFrames): Promise<Form[]> {
  const answers = await frames.callEach(await frames.all(), 'viewLogin')
  const forms = answers.map(({ frame, result }) => ({ frame, view: result }))
  const shown = await Promise.all(
    forms.map(async (form) => {
      if (!form.frame.parent) return true
      return (
        (asksAnything(form) || form.view.codePending) &&
        (await frames.placeOf(form.frame).catch(() => null)) !== null
      )
    }),
  )
  return forms.filter((_form, index) => shown[index])
}

/** The sites that ask for a password or a code here, or for the start of a sign-in. */
export async function signInSites(
  frames: LoginFrames,
): Promise<{ secret: string[]; other: string[] }> {
  const forms = (await formsIn(frames)).filter(({ view }) => /^https?:/.test(view.origin))
  const sites = (list: Form[]): string[] => list.map(({ view }) => view.origin)
  return {
    secret: sites(forms.filter(asksSecret)),
    other: sites(forms.filter((form) => asksAnything(form) && !asksSecret(form))),
  }
}

/**
 * Goes through a sign-in, whatever its order: looks at what the page asks for, gives it that,
 * and looks again.
 */
export async function signIn(hands: Hands, credentials: Credentials): Promise<SignIn> {
  const flow = new Flow(hands, credentials)
  try {
    const result = await flow.run()
    const isIn = result.end === 'done' || result.end === 'needs-code'
    return isIn && !flow.typedPassword ? { ...result, withoutPassword: true } : result
  } finally {
    // Some sites keep the form, hidden or disabled: "show password" would then reveal it.
    await flow.clear().catch(() => undefined)
  }
}

class Flow {
  readonly #hands: Hands
  readonly #credentials: Credentials
  readonly #wait: (ms: number) => Promise<void>
  readonly #now: () => number
  readonly #given = new Set<LoginStep>()
  /** The frames that got something. */
  readonly #touched = new Set<string>()
  #form: Form | null = null

  constructor(hands: Hands, credentials: Credentials) {
    this.#hands = hands
    this.#credentials = credentials
    this.#wait = hands.wait ?? sleep
    this.#now = hands.now ?? Date.now
  }

  async run(): Promise<SignIn> {
    const { origins, username, password, getCode } = this.#credentials
    const given = this.#given
    let form = await this.#look()
    for (let step = 0; form && step < MOST_STEPS; step++) {
      if (this.#hands.isPaused())
        throw new AgentError('The person took control during the sign-in.')
      const { view } = form
      const { origin } = view
      if (!origins.includes(origin)) {
        return given.size > 0 || asksSecret(form)
          ? { end: 'elsewhere', origin }
          : { end: 'no-form' }
      }
      let next: LoginStep
      if (view.code && !view.password) {
        if (!getCode) return { end: 'needs-code' }
        next = 'code'
      } else if (view.password && password !== '') next = 'password'
      else if (view.username && given.size === 0 && username === '') {
        return { end: 'needs-username' }
      } else if (view.username && !given.has('username') && username !== '') next = 'username'
      else if (view.usePassword && password !== '') next = 'use-password'
      else if (given.has('password') || given.has('code')) {
        if (isMfaView(view)) {
          if (given.has('code')) {
            return {
              end: 'refused',
              reason:
                view.alert || 'Verification code was not accepted; still on verification page.',
              codeTried: true,
              onMfa: true,
            }
          }
          if (!getCode) return { end: 'needs-code' }
          return {
            end: 'refused',
            reason: view.alert || 'Still on verification page.',
            codeTried: false,
            onMfa: true,
          }
        }
        return view.username
          ? { end: 'refused', reason: view.alert, codeTried: given.has('code'), onMfa: false }
          : { end: 'done' }
      } else if (given.has('username')) {
        if (isMfaView(view)) {
          if (!getCode) return { end: 'needs-code' }
          return {
            end: 'refused',
            reason: view.alert || 'Still on verification page.',
            codeTried: given.has('code'),
            onMfa: true,
          }
        }
        if (password !== '' && view.username) {
          return { end: 'refused', reason: view.alert, codeTried: given.has('code'), onMfa: false }
        }
        return password === '' ? { end: 'email-sent' } : { end: 'no-form' }
      } else return { end: 'no-form' }

      if (given.has(next)) {
        return {
          end: 'refused',
          reason:
            next === 'code'
              ? view.alert || 'Verification code was not accepted; still on verification page.'
              : view.alert,
          codeTried: given.has('code'),
          onMfa: isMfaView(view),
        }
      }
      this.#form = form
      this.#touched.add(form.frame.id)
      if (next === 'password' && view.username && username !== '') {
        given.add('username')
        await this.#enter(form, 'username', username)
      }
      given.add(next)
      if (next !== 'use-password') {
        const value =
          next === 'code'
            ? await (getCode?.(origin) ?? Promise.resolve(''))
            : next === 'username'
              ? username
              : password
        if (this.#hands.isPaused())
          throw new AgentError('The person took control during the sign-in.')
        if (!(await this.#enter(form, next, value))) return { end: 'no-form' }
      }
      await this.#send(form, next).catch((error: unknown) => {
        if (!this.#hands.isClosed()) throw error
      })
      form = await this.#afterStep(form)
    }
    // Without a page there is nothing left that asks.
    if (form) return { end: 'no-form' }
    if (given.has('password') || given.has('code')) return { end: 'done' }
    return { end: password === '' && given.has('username') ? 'email-sent' : 'no-form' }
  }

  get typedPassword(): boolean {
    return this.#given.has('password')
  }

  async clear(): Promise<void> {
    const { frames } = this.#hands
    const touched = (await frames.all()).filter(({ id }) => this.#touched.has(id))
    await frames.callEach(touched, 'clearLogin')
  }

  /** The form to go on with; null while there is no page to ask. */
  async #look(): Promise<Form | null> {
    const forms = await formsIn(this.#hands.frames)
    const page = forms.find(({ frame }) => !frame.parent)
    if (!page) return null
    const last = this.#form
    const isSame = ({ frame }: Form): boolean => !last || frame.id === last.frame.id
    const own = forms.filter(({ view }) => this.#credentials.origins.includes(view.origin))
    // At the start, a password asked for by another site says more than an email field here,
    // which may be for a newsletter.
    const best =
      own.find(asksSecret) ??
      (last ? undefined : forms.find(asksSecret)) ??
      own.find((form) => form.view.codePending && isSame(form)) ??
      own.find((form) => form.view.codePending) ??
      own.find((form) => asksAnything(form) && isSame(form))
    if (best) return best
    if (!last) return page
    if (!last.frame.parent) return page
    // Its frame is done. Preserve the main page's MFA state so a disappearing MFA iframe never
    // masks an ongoing verification as a completed sign-in.
    const nothing = {
      username: false,
      password: false,
      code: page.view.code,
      codePending: page.view.codePending,
      usePassword: false,
    }
    return { frame: page.frame, view: { ...page.view, ...nothing, origin: last.view.origin } }
  }

  /** Fills a field in. When the person is watching, the pointer goes there and the text is typed. */
  async #enter({ frame, view }: Form, field: LoginField, value: string): Promise<boolean> {
    const { frames } = this.#hands
    const place = this.#hands.isWatched()
      ? await frames.inPage(frame, await frames.call(frame, 'loginField', field))
      : null
    if (place) {
      await this.#hands.pointAt(place)
      for (const typed of typedSteps(value).slice(0, -1)) {
        if (!(await frames.call(frame, 'fillLogin', view.origin, field, typed))) return false
        await this.#wait(TYPING_PAUSE)
      }
    }
    return frames.call(frame, 'fillLogin', view.origin, field, value)
  }

  /** Presses the button of the form; many only work a moment after the field is filled. */
  async #send({ frame }: Form, step: LoginStep): Promise<void> {
    const { frames } = this.#hands
    const deadline = this.#now() + 2000
    const find = async (): Promise<Point | null> =>
      frames.inPage(frame, await frames.call(frame, 'loginButton', step))
    for (;;) {
      const button = await find()
      if (button) {
        // A site that sends by itself once filled takes the button or the page away: nothing is
        // left to press.
        const gone = new Error('The button of the form is gone.')
        await this.#hands
          .clickAt(button.x, button.y, {
            wanted: frame,
            relocate: async () => {
              const now = await find()
              if (now) return now
              throw gone
            },
          })
          .catch((error: unknown) => {
            if (error !== gone && !(error instanceof PageReplaced)) throw error
          })
        return
      }
      if (this.#now() >= deadline) break
      await this.#wait(100)
    }
    // Some send themselves once the last digit is in.
    if (step !== 'use-password') {
      await this.#hands.press('Enter', {
        wanted: frame,
        undone: 'The form was filled in, Enter was not pressed',
        stillWanted: () => frames.call(frame, 'loginHasFocus', step),
      })
    }
  }

  /** Waits for the page to answer a step: other fields, another page, or a complaint. */
  async #afterStep(before: Form): Promise<Form | null> {
    const keyOf = ({ frame, view }: Form): string => JSON.stringify([frame.id, view])
    const deadline = this.#now() + STEP_TIMEOUT
    let last = before
    let stable = 0
    while (this.#now() < deadline) {
      await this.#wait(100)
      if (this.#hands.isClosed()) return null
      // Between two pages there is a moment with no page to ask.
      const now = await this.#look().catch(() => null)
      if (!now || this.#hands.isLoading(before.frame.parent !== null)) {
        stable = 0
        continue
      }
      stable = keyOf(now) === keyOf(last) ? stable + 1 : 0
      last = now
      // Keep waiting while an MFA step is submitting or still rendering on an MFA route.
      const waitingOnMfa =
        (now.view.codePending || isMfaLocation(now.view.path)) &&
        !asksAnything(now) &&
        now.view.alert === ''
      // A page that is still drawing itself shows nothing for a moment.
      if (
        !waitingOnMfa &&
        keyOf(now) !== keyOf(before) &&
        stable >= (asksAnything(now) || now.view.alert !== '' ? 4 : 11)
      ) {
        return now
      }
    }
    return last
  }
}
