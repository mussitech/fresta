import { INPUT_COUNT } from '../../shared/input-count.ts'
import { sleep } from '../sleep.ts'
import { AgentError } from './agent-error.ts'
import type { Frame, Send } from './page-frames.ts'

/*
 * Chromium drops presses and keys while it holds the drawing of a page (a new page not shown yet, a
 * navigation behind another tab, a late first frame) and still tells the debugger that all went
 * well. So each one is looked for in the page, and sent again only when it surely did not arrive:
 * a second press could pay or send twice.
 */

/** `unknown`: nothing says whether it arrived, so it was sent once and no more. */
export type Receipt = 'received' | 'unknown'

const AGAIN_AFTER = 50
const LONGEST_WAIT = 10_000
/** A frame of the page that does not answer must not hold every press. */
const FRAME_ANSWER = 1000
/** What the debugger says of a document that is no longer there. */
const GONE =
  /uniqueContextId not found|Cannot find context|context was destroyed|navigated or closed|Target closed|Session with given id/i

interface Context {
  session: string | undefined
  /** Not the short id, which a new process gives out again. */
  uniqueId: string
  frameId: string
}

/** The count of one frame before the input was sent. */
interface Count {
  context: Context
  isPage: boolean
  count: number
}

type Answer = { count: number } | 'gone' | 'silent' | 'not-counting'

const keyOf = (session: string | undefined, uniqueId: string): string =>
  `${session ?? ''} ${uniqueId}`

export class InputReceipts {
  readonly #send: Send
  readonly #frames: () => Promise<Frame[]>
  /** The isolated worlds of the page: one in each frame is the preload's. */
  readonly #contexts = new Map<string, Context>()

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
    const frameId: unknown = Reflect.get(about, 'frameId')
    if (typeof frameId !== 'string' || Reflect.get(about, 'type') !== 'isolated') return
    this.#contexts.set(keyOf(session, uniqueId), { session, uniqueId, frameId })
  }

  /** `Runtime.executionContextDestroyed`. */
  onDestroyed(session: string | undefined, uniqueId: unknown): void {
    if (typeof uniqueId === 'string') this.#contexts.delete(keyOf(session, uniqueId))
  }

  /** `Runtime.executionContextsCleared`: those of one process. */
  onCleared(session: string | undefined): void {
    for (const [key, context] of this.#contexts) {
      if (context.session === session) this.#contexts.delete(key)
    }
  }

  /** The debugger let go of the page. */
  reset(): void {
    this.#contexts.clear()
  }

  /**
   * Sends a press or a key with `send`, again until the page has it. `check` throws when it must not
   * be sent any more; `isClosed` is of a page that it closed.
   */
  async deliver(
    send: () => Promise<unknown>,
    check: () => void,
    isClosed: () => boolean,
  ): Promise<Receipt> {
    const deadline = Date.now() + LONGEST_WAIT
    for (;;) {
      const { counts, isBlind } = await this.#count()
      check()
      await send()
      if (isClosed()) return 'received'
      const seen = await this.#compare(counts)
      if (seen === 'received') return seen
      // A frame that does not count may be the one that got it.
      if (seen === 'unknown' || isBlind) return 'unknown'
      if (Date.now() >= deadline) {
        throw new AgentError('The page has not drawn yet, so it did not get the input: try again.')
      }
      await sleep(AGAIN_AFTER)
      check()
    }
  }

  async #count(): Promise<{ counts: Count[]; isBlind: boolean }> {
    const frames = await this.#frames().catch(() => [])
    const found = await Promise.all(frames.map((frame) => this.#countOf(frame)))
    const counts = found.filter((count) => count !== null)
    return { counts, isBlind: counts.length === 0 || counts.length < frames.length }
  }

  async #countOf(frame: Frame): Promise<Count | null> {
    for (const context of this.#contexts.values()) {
      if (context.frameId !== frame.id || context.session !== frame.session) continue
      const isPage = frame.parent === null
      const answer = await this.#ask(context, isPage)
      if (typeof answer === 'object') return { context, isPage, count: answer.count }
    }
    return null
  }

  async #compare(counts: Count[]): Promise<Receipt | 'lost'> {
    const seen = await Promise.all(
      counts.map(async ({ context, isPage, count }) => {
        const answer = await this.#ask(context, isPage)
        if (typeof answer === 'object') return answer.count > count ? 'received' : 'lost'
        // A page that went somewhere else got it. A frame of it may have gone by itself.
        return answer === 'gone' && isPage ? 'received' : 'unknown'
      }),
    )
    if (seen.includes('received')) return 'received'
    return seen.includes('unknown') ? 'unknown' : 'lost'
  }

  async #ask({ session, uniqueId }: Context, isPage: boolean): Promise<Answer> {
    const asked = this.#send(
      'Runtime.evaluate',
      {
        expression: `globalThis.${INPUT_COUNT}?.()`,
        uniqueContextId: uniqueId,
        returnByValue: true,
      },
      session,
    ).then(
      (answer): Answer => {
        const result: unknown =
          typeof answer === 'object' && answer !== null ? Reflect.get(answer, 'result') : null
        const value: unknown =
          typeof result === 'object' && result !== null ? Reflect.get(result, 'value') : null
        return typeof value === 'number' ? { count: value } : 'not-counting'
      },
      (error: unknown): Answer => (GONE.test(String(error)) ? 'gone' : 'silent'),
    )
    if (isPage) return asked
    let timer: NodeJS.Timeout | undefined
    const tooLate = new Promise<Answer>((resolve) => {
      timer = setTimeout(() => {
        resolve('silent')
      }, FRAME_ANSWER)
    })
    try {
      return await Promise.race([asked, tooLate])
    } finally {
      clearTimeout(timer)
    }
  }
}
