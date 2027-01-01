/**
 * Covers passwords for the time of one picture. A page learns nothing from it about the passwords of
 * other sites: each frame is covered only for those of its own site, and the others are looked for
 * here, in texts read without touching the page, once it is uncovered again. What is done to the
 * page, and when, is the same whatever is found.
 */
import { AgentError } from './agent-error.ts'
import {
  FRAME_TIMEOUT,
  raceTimeout,
  type CoveredDocument,
  type Frame,
  type PageFrames,
} from './page-frames.ts'

export interface Passwords {
  isIn: (text: string) => boolean
  /** Sources of regular expressions for the ones that site already has. */
  patternsOf: (origin: string) => string[]
}

export interface CoverTarget {
  frame: Frame
  expectedOrigin: string
}

const NO_SITE =
  'No picture: this page cannot be looked into, so a password on it could not be hidden.'
const UNCOVERED =
  'No picture: this page shows a password that Fresta does not cover, such as one of another site. Use read_page instead.'
const TOO_SLOW =
  'No picture: a frame of this page was too slow to be searched for passwords. Use read_page instead.'
const TOO_MUCH =
  'No picture: this page has too much text to search for passwords. Use read_page instead.'
/** Of all the frames together: it is searched in the main process, which waits for nothing else. */
const MOST_TEXT = 5_000_000

/** The page did not stay the same all the way: another picture may do. */
export class PageChanged extends AgentError {
  constructor() {
    super('No picture: the page changed while its passwords were covered. Try again.')
  }
}

type Shown = Awaited<ReturnType<CoveredDocument['shownTexts']>> | 'slow'

const depthOf = (frame: Frame): number => (frame.parent ? depthOf(frame.parent) + 1 : 0)

/** A frame inside the page has little time, and its failure is null: it is left blank. */
const inTime = <T>(frame: Frame, work: Promise<T>): Promise<T | null> =>
  frame.parent ? raceTimeout(work, FRAME_TIMEOUT) : work

/** Never fails: what went wrong is judged later, with the rest. */
async function shownIn({ frame, shownTexts }: CoveredDocument): Promise<Shown> {
  const answer = shownTexts().catch((): Shown => 'changed')
  return frame.parent ? ((await raceTimeout(answer, FRAME_TIMEOUT)) ?? 'slow') : answer
}

/** What is not covered must hold no password at all, and no new frame may have come. */
async function judgePicture(
  frames: PageFrames,
  before: readonly Frame[],
  covered: ReadonlyMap<string, CoveredDocument>,
  shown: readonly Shown[],
  passwords: Passwords,
): Promise<void> {
  const known = new Set(before.map((frame) => frame.id))
  const came = (await frames.all()).some(
    (frame) => !known.has(frame.id) && (!frame.parent || covered.has(frame.parent.id)),
  )
  if (came || shown.includes('changed')) throw new PageChanged()
  if (shown.includes('slow')) throw new AgentError(TOO_SLOW)
  const texts = shown.flatMap((one) => (Array.isArray(one) ? one : []))
  const length = texts.reduce((total, text) => total + text.length, 0)
  if (shown.includes('too-much') || length > MOST_TEXT) throw new AgentError(TOO_MUCH)
  if (texts.some((text) => passwords.isIn(text))) throw new AgentError(UNCOVERED)
}

/**
 * Takes the picture with `capture` while `targets` are covered, and uncovers them whatever happens.
 * `before` are all the frames the page had. With no `passwords` there are only fields to mask. The
 * picture may be used only once `judge` allows it.
 */
export async function pictureCovered<T>(
  frames: PageFrames,
  before: readonly Frame[],
  targets: readonly CoverTarget[],
  passwords: Passwords | null,
  capture: () => Promise<T>,
): Promise<{ taken: T; isPartlyBlank: boolean; judge: () => Promise<void> }> {
  const touched: CoveredDocument[] = []
  const covered = new Map<string, CoveredDocument>()
  let isPartlyBlank = false

  const cover = async ({ frame, expectedOrigin }: CoverTarget): Promise<void> => {
    const options = {
      expectedOrigin,
      ...(frame.loaderId !== undefined ? { expectedLoaderId: frame.loaderId } : {}),
    }
    let origin = expectedOrigin
    let secrets: string[] = []
    if (passwords) {
      const site = await inTime(frame, frames.siteForVeil(frame, options))
      // A sandbox gives a frame no site: it is not touched inside, and its parent blanks it. The
      // page itself has no parent: none of the passwords is its own, so they are only looked for.
      if (site === null || (site === 'null' && frame.parent)) return
      if (site !== 'null') {
        origin = site
        secrets = passwords.patternsOf(site)
      }
    }
    const children = targets.filter((one) => one.frame.parent?.id === frame.id)
    const ready = children.filter((one) => covered.has(one.frame.id))
    // Only the frames tagged here stay in the picture.
    const isHiding = passwords !== null || ready.length < children.length
    if (isHiding) {
      const ids = ready.map((one) => one.frame.id)
      const tagged = await inTime(frame, frames.tagFrameOwners(frame, ids))
      if (tagged === null) return
    }
    const document = await inTime(frame, frames.documentForVeil(frame, options))
    if (document === null) return
    touched.push(document)
    const blanked = await inTime(frame, document.veil(secrets, origin, isHiding))
    if (blanked === null) return
    isPartlyBlank ||= blanked
    covered.set(frame.id, document)
  }

  try {
    // The innermost first: a frame is kept in the picture only once it is covered itself.
    for (
      let depth = Math.max(0, ...targets.map((one) => depthOf(one.frame)));
      depth >= 0;
      depth--
    ) {
      await Promise.all(targets.filter((one) => depthOf(one.frame) === depth).map(cover))
    }
    const isPageCovered = [...covered.values()].some(({ frame }) => !frame.parent)
    if (passwords && !isPageCovered) throw new AgentError(NO_SITE)
    const taken = await capture()
    // Only read here: deciding now would tell the page, by when it is uncovered, what was found.
    const shown = passwords ? await Promise.all([...covered.values()].map(shownIn)) : []
    const judge = async (): Promise<void> => {
      if (passwords) await judgePicture(frames, before, covered, shown, passwords)
    }
    return { taken, isPartlyBlank, judge }
  } finally {
    await frames.unveilEach(touched)
  }
}
