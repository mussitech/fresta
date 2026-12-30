import { isMfaLocation } from '../../shared/mfa.ts'
import { sleep } from '../sleep.ts'
import { createCursor, type Point } from './cursor-script.ts'
import { createPageTools, type PageTools } from './page-script.ts'

const PAGE_TOOLS = `(globalThis[Symbol.for('fresta')] ??= (${createPageTools.toString()})((${createCursor.toString()})(), ${isMfaLocation.toString()}))`
/** One frame that hangs, such as an ad, must not hold the others. */
const FRAME_TIMEOUT = 1500
/** A frame that scrolls moves the page around it a moment later. */
const SCROLL_PAUSE = 80

/** Sends a command to the page, or to a frame that Chromium runs apart from it. */
export type Send = <Result = unknown>(
  method: string,
  params?: object,
  session?: string,
) => Promise<Result>

export interface Frame {
  id: string
  /** Null for the page itself. */
  parent: Frame | null
  origin: string
  /** A frame of another site has its own, because it runs in another process. */
  session: string | undefined
}

interface FrameTree {
  frame: { id: string; parentId?: string; securityOrigin: string }
  childFrames?: FrameTree[]
}
type Listed = FrameTree['frame'] & { session: string | undefined }

/** The page and the frames inside it, of the same site or of any other. */
export class PageFrames {
  readonly #send: Send
  readonly #sessions = new Set<string>()

  constructor(send: Send) {
    this.#send = send
  }

  /** Learns of the frames of other sites, those that are there and those to come. */
  async watch(session?: string): Promise<void> {
    if (session === undefined) this.#sessions.clear()
    await this.#send(
      'Target.setAutoAttach',
      {
        autoAttach: true,
        waitForDebuggerOnStart: false,
        flatten: true,
        filter: [{ type: 'iframe' }],
      },
      session,
    )
  }

  onAttached(session: string): void {
    this.#sessions.add(session)
    this.watch(session).catch(() => {
      // It is gone already.
    })
  }

  onDetached(session: string): void {
    this.#sessions.delete(session)
  }

  /** The page first, then its frames, each after the one it is in. */
  async all(): Promise<Frame[]> {
    const lists = await Promise.all([
      this.#listed(undefined),
      ...[...this.#sessions].map((session) => this.#listed(session).catch(() => [])),
    ])
    // While a frame moves to another process both name it: the newest is right.
    const listed = new Map(lists.flat().map((frame) => [frame.id, frame]))
    const frames = new Map<string, Frame>()
    const add = ({ id, parentId, securityOrigin, session }: Listed): Frame | null => {
      const known = frames.get(id)
      if (known) return known
      const above = parentId === undefined ? undefined : listed.get(parentId)
      const parent = above ? add(above) : null
      if (parentId !== undefined && !parent) return null
      const frame = { id, parent, origin: securityOrigin, session }
      frames.set(id, frame)
      return frame
    }
    for (const frame of listed.values()) add(frame)
    return [...frames.values()]
  }

  /** Runs one of the page tools in the page itself. */
  async callPage<Name extends keyof PageTools>(
    name: Name,
    ...args: Parameters<PageTools[Name]>
  ): Promise<ReturnType<PageTools[Name]>> {
    const { frameTree } = await this.#send<{ frameTree: FrameTree }>('Page.getFrameTree')
    return this.call({ id: frameTree.frame.id, session: undefined }, name, ...args)
  }

  async call<Name extends keyof PageTools>(
    frame: Pick<Frame, 'id' | 'session'>,
    name: Name,
    ...args: Parameters<PageTools[Name]>
  ): Promise<ReturnType<PageTools[Name]>> {
    const { result, exceptionDetails } = await this.#send<{
      result: { value?: unknown }
      exceptionDetails?: { exception?: { description?: string }; text: string }
    }>(
      'Runtime.evaluate',
      {
        expression: `${PAGE_TOOLS}.${name}(...${JSON.stringify(args)})`,
        contextId: await this.#worldOf(frame),
        returnByValue: true,
      },
      frame.session,
    )
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    }
    return result.value as ReturnType<PageTools[Name]>
  }

  /** Runs a tool in each frame; those that are gone, or do not answer, are left out. */
  async callEach<Name extends keyof PageTools>(
    frames: Frame[],
    name: Name,
    ...args: Parameters<PageTools[Name]>
  ): Promise<{ frame: Frame; result: ReturnType<PageTools[Name]> }[]> {
    const answers = await Promise.all(
      frames.map((frame) => {
        const answer = this.call(frame, name, ...args).then(
          (result) => ({ frame, result }),
          () => null,
        )
        const tooLate = sleep(FRAME_TIMEOUT).then(() => null)
        return frame.parent ? Promise.race([answer, tooLate]) : answer
      }),
    )
    return answers.filter((answer) => answer !== null)
  }

  /** Where the frame begins inside the page; null while it cannot be seen. */
  async placeOf(frame: Frame): Promise<Point | null> {
    const place = { x: 0, y: 0 }
    for (let inner = frame; inner.parent; inner = inner.parent) {
      const box = await this.#boxIn(inner.parent, inner.id)
      if (!box) return null
      place.x += box.x
      place.y += box.y
    }
    return place
  }

  /** Where a point of that frame is in the whole page. */
  async inPage(frame: Frame, point: Point | null): Promise<Point | null> {
    if (!point || !frame.parent) return point
    await sleep(SCROLL_PAUSE)
    const start = await this.placeOf(frame)
    return start && { x: start.x + point.x, y: start.y + point.y }
  }

  async #boxIn(parent: Frame, id: string): Promise<Point | null> {
    const { session } = parent
    const { backendNodeId } = await this.#send<{ backendNodeId: number }>(
      'DOM.getFrameOwner',
      { frameId: id },
      session,
    )
    const { object } = await this.#send<{ object: { objectId: string } }>(
      'DOM.resolveNode',
      { backendNodeId, executionContextId: await this.#worldOf(parent) },
      session,
    )
    const { result } = await this.#send<{ result: { value: Point | null } }>(
      'Runtime.callFunctionOn',
      {
        objectId: object.objectId,
        functionDeclaration: contentBox.toString(),
        returnByValue: true,
      },
      session,
    )
    return result.value
  }

  async #listed(session: string | undefined): Promise<Listed[]> {
    const { frameTree } = await this.#send<{ frameTree: FrameTree }>(
      'Page.getFrameTree',
      {},
      session,
    )
    const flat = ({ frame, childFrames = [] }: FrameTree): Listed[] => [
      { ...frame, session },
      ...childFrames.flatMap(flat),
    ]
    return flat(frameTree)
  }

  /** A world of our own in that frame, which its page cannot see or change. */
  async #worldOf({ id, session }: Pick<Frame, 'id' | 'session'>): Promise<number> {
    const { executionContextId } = await this.#send<{ executionContextId: number }>(
      'Page.createIsolatedWorld',
      { frameId: id, worldName: 'fresta' },
      session,
    )
    return executionContextId
  }
}

/** Runs in the page, on the element that holds a frame. */
function contentBox(this: Element): Point | null {
  const { x, y, width, height } = this.getBoundingClientRect()
  const style = getComputedStyle(this)
  if (width <= 2 || height <= 2 || style.visibility === 'hidden') return null
  return {
    x: x + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
    y: y + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop),
  }
}
