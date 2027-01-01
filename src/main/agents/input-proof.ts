import { INPUT_COUNT } from '../../shared/input-count.ts'
import { sleep } from '../sleep.ts'
import { AgentError } from './agent-error.ts'
import type { Frame, Send } from './page-frames.ts'

/*
 * Chromium drops presses and keys while it holds the drawing of a new document, and still tells the
 * debugger that all went well. So before the first one, the document that will get it is asked with
 * a probe that does nothing: a release with no press before it, by the same route. The press or key
 * itself is then sent once, and never again: a second one could pay or send twice.
 */

const AGAIN_AFTER = 50
const LONGEST_WAIT = 10_000
/** A frame of the page that does not answer must not hold every press. */
const FRAME_ANSWER = 1000

export interface Context {
  session: string | undefined
  /** Not the short id, which a new process gives out again. */
  uniqueId: string
  frameId: string
}

/** Presses and releases a document has got, or why it does not say. */
type State = readonly [number, number] | 'unreadable' | 'pending'

interface Doc {
  isPage: boolean
  context: Context | null
  state: State
}

export interface Proof {
  /** The documents that take the input, as they were right before it. */
  docs: Doc[]
  /** Nothing tells whether the input will arrive. */
  isUnconfirmed: boolean
  /** It had to be asked: the page may have been drawn only now. */
  wasAsked: boolean
}

export interface Question {
  /** Send the probes, by the route of a press and of a key. A key has no second one. */
  probe: () => Promise<unknown>
  otherProbe?: () => Promise<unknown>
  /** The frame that must get the input; else whichever the probe reaches. */
  wanted?: Frame
  /** `documents()` as it was when the step began: what came since is not what was meant. */
  since?: ReadonlySet<Context>
  /** Throws when nothing must be sent any more. */
  check: () => void
  isClosed: () => boolean
  /** What an error says was not done. */
  undone: string
}

const keyOf = ({ session, uniqueId }: Pick<Context, 'session' | 'uniqueId'>): string =>
  `${session ?? ''} ${uniqueId}`

const hasInput = ({ state }: Doc): boolean => typeof state === 'object' && state[0] + state[1] > 0

/** The documents of `after` that got a release since `before`. */
const reached = (before: Doc[], after: Doc[]): Doc[] =>
  after.filter(({ context, state }) => {
    const was = before.find((doc) => doc.context === context)?.state
    return typeof state === 'object' && typeof was === 'object' && state[1] > was[1]
  })

export class InputProofs {
  readonly #send: Send
  readonly #frames: () => Promise<Frame[]>
  /** The isolated worlds of the page: one in each frame is the preload's. */
  readonly #contexts = new Map<string, Context>()
  /** Whether the debugger reports documents at all: without that none can be read. */
  #isReporting = false

  constructor(send: Send, frames: () => Promise<Frame[]>) {
    this.#send = send
    this.#frames = frames
  }

  /** `Runtime.executionContextCreated`. */
  onCreated(session: string | undefined, context: unknown): void {
    if (typeof context !== 'object' || context === null) return
    const uniqueId: unknown = Reflect.get(context, 'uniqueId')
    const about: unknown = Reflect.get(context, 'auxData')
    if (typeof uniqueId !== 'string' || typeof about !== 'object' || about === null) return
    this.#isReporting = true
    const frameId: unknown = Reflect.get(about, 'frameId')
    if (typeof frameId !== 'string' || Reflect.get(about, 'type') !== 'isolated') return
    this.#contexts.set(keyOf({ session, uniqueId }), { session, uniqueId, frameId })
  }

  /** `Runtime.executionContextDestroyed`. */
  onDestroyed(session: string | undefined, uniqueId: unknown): void {
    if (typeof uniqueId === 'string') this.#contexts.delete(keyOf({ session, uniqueId }))
  }

  /** `Runtime.executionContextsCleared`: those of one process. */
  onCleared(session: string | undefined): void {
    for (const [key, context] of this.#contexts) {
      if (context.session === session) this.#contexts.delete(key)
    }
  }

  /** The debugger let go of the page, or no longer reports its documents. */
  reset(): void {
    this.#contexts.clear()
    this.#isReporting = false
  }

  documents(): ReadonlySet<Context> {
    return new Set(this.#contexts.values())
  }

  /**
   * Waits until the document that will get the input is known to take it. Throws, with nothing sent,
   * if that does not come or the document gives way to another meanwhile.
   */
  async prove({
    probe,
    otherProbe,
    wanted,
    since,
    check,
    isClosed,
    undone,
  }: Question): Promise<Proof> {
    const deadline = Date.now() + LONGEST_WAIT
    const changed = (): AgentError =>
      new AgentError(`The page changed. ${undone}. Read the page before you try again.`)
    let first: Context | null = null
    let wasAsked = false
    if (!this.#isReporting) {
      check()
      return { docs: [], isUnconfirmed: true, wasAsked }
    }
    for (;;) {
      const frames = await this.#frames().catch(() => [])
      const targets = wanted
        ? frames.filter(({ id, session }) => id === wanted.id && session === wanted.session)
        : frames
      const before = await this.#read(targets)
      check()
      if (isClosed() || (wanted && frames.length > 0 && targets.length === 0)) throw changed()
      // The document asked at the start: one that takes its place is not the one meant.
      const main = before.find((doc) => wanted !== undefined || doc.isPage)?.context ?? null
      if (main && first && main !== first) throw changed()
      const isNew = main && !first && since && !since.has(main)
      if (isNew && [...since].some(({ frameId }) => frameId === main.frameId)) throw changed()
      first ??= main
      const isLate = Date.now() >= deadline
      const proof = (docs: Doc[], isUnconfirmed = false): Proof => ({
        docs,
        isUnconfirmed,
        wasAsked,
      })
      if (before.length > 0 && before.every(hasInput)) return proof(before)
      if (wanted && before[0]?.state === 'unreadable') return proof(before, true)
      if (targets.length > 0) {
        wasAsked = true
        await probe()
        let got = reached(before, await this.#read(targets))
        // Nothing of the page is under the point, as on a scrollbar: a key asks it too.
        if (got.length === 0 && otherProbe && !wanted) {
          check()
          await otherProbe()
          got = reached(before, await this.#read(targets))
        }
        if (got.length > 0) return proof(got)
      }
      // One that does not say may be the one: sent once, unless the page itself is still new.
      const isDrawn = before.some((doc) => doc.isPage && hasInput(doc))
      const isMute = !wanted && before.some(({ state }) => state === 'unreadable')
      if (frames.length === 0 ? isLate : isMute && (isDrawn || isLate)) return proof(before, true)
      if (isLate) {
        throw new AgentError(
          `The page has not drawn yet, so it takes no input. ${undone}. Read the page before you try again.`,
        )
      }
      await sleep(AGAIN_AFTER)
    }
  }

  /** Whether the documents of the proof are still the ones there. Nothing may wait after it. */
  isSame({ docs }: Proof): boolean {
    return docs.every(({ context }) => !context || this.#contexts.has(keyOf(context)))
  }

  /** Whether a document got the press that followed the proof, and not its release. */
  async isHeld({ docs }: Proof): Promise<boolean> {
    const held = await Promise.all(
      docs.map(async ({ context, isPage, state }) => {
        if (!context || typeof state !== 'object') return false
        const now = await this.#ask(context, isPage)
        return typeof now === 'object' && now[0] > state[0] && now[1] <= state[1]
      }),
    )
    return held.includes(true)
  }

  async #read(frames: Frame[]): Promise<Doc[]> {
    return Promise.all(
      frames.map(async (frame): Promise<Doc> => {
        const isPage = frame.parent === null
        let doc: Doc = { isPage, context: null, state: 'pending' }
        for (const context of this.#contexts.values()) {
          if (context.frameId !== frame.id || context.session !== frame.session) continue
          const state = await this.#ask(context, isPage)
          if (state !== 'pending') doc = { isPage, context, state }
          if (typeof state === 'object') break
        }
        return doc
      }),
    )
  }

  async #ask({ session, uniqueId }: Context, isPage: boolean): Promise<State> {
    const asked = this.#send(
      'Runtime.evaluate',
      {
        expression: `globalThis.${INPUT_COUNT}?.()`,
        uniqueContextId: uniqueId,
        returnByValue: true,
      },
      session,
    ).then(
      (answer): State => {
        const result: unknown =
          typeof answer === 'object' && answer !== null ? Reflect.get(answer, 'result') : null
        const value: unknown =
          typeof result === 'object' && result !== null ? Reflect.get(result, 'value') : null
        if (!Array.isArray(value)) return 'unreadable'
        const counts: unknown[] = value
        const [presses, releases] = counts
        return typeof presses === 'number' && typeof releases === 'number'
          ? [presses, releases]
          : 'unreadable'
      },
      // A context that is gone is of a document that gave way to another.
      (error: unknown): State =>
        /context|navigated or closed|Target closed|Session with given id/i.test(String(error))
          ? 'pending'
          : 'unreadable',
    )
    if (isPage) return asked
    let timer: NodeJS.Timeout | undefined
    const tooLate = new Promise<State>((resolve) => {
      timer = setTimeout(() => {
        resolve('unreadable')
      }, FRAME_ANSWER)
    })
    try {
      return await Promise.race([asked, tooLate])
    } finally {
      clearTimeout(timer)
    }
  }
}
