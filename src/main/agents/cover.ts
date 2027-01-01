/**
 * Covers passwords for the time of one picture. A page learns nothing from it about the passwords of
 * other sites: each frame is covered only for those of its own site, and the others are looked for
 * here, once the picture is taken, in texts read without touching the page.
 */
import { AgentError } from './agent-error.ts'
import { FRAME_TIMEOUT, raceTimeout, type Frame, type PageFrames } from './page-frames.ts'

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
  'No picture: this page shows a password that Fresta does not cover, such as one of another site.'
const CHANGED = 'No picture: the page changed while its passwords were covered. Try again.'

const optionsOf = ({ frame, expectedOrigin }: CoverTarget) => ({
  expectedOrigin,
  ...(frame.loaderId !== undefined ? { expectedLoaderId: frame.loaderId } : {}),
})

const depthOf = (frame: Frame): number => (frame.parent ? depthOf(frame.parent) + 1 : 0)

/** A frame inside the page has little time, and its failure is null: it is left blank. */
const inTime = <T>(frame: Frame, work: Promise<T>): Promise<T | null> =>
  frame.parent ? raceTimeout(work, FRAME_TIMEOUT) : work

/**
 * Takes the picture with `capture` while `targets` are covered, and uncovers them whatever happens.
 * `before` are all the frames the page had. With no `passwords` there are only fields to mask.
 */
export async function pictureCovered<T>(
  frames: PageFrames,
  before: readonly Frame[],
  targets: readonly CoverTarget[],
  passwords: Passwords | null,
  capture: () => Promise<T>,
): Promise<{ taken: T; isPartlyBlank: boolean }> {
  const touched: Frame[] = []
  const covered = new Map<string, CoverTarget>()
  let isPartlyBlank = false

  const cover = async (target: CoverTarget): Promise<void> => {
    const { frame } = target
    const options = optionsOf(target)
    let origin = target.expectedOrigin
    if (passwords) {
      const site = await inTime(frame, frames.callForVeil(frame, 'site', options))
      // A sandbox gives a frame no site: it is not touched inside, and its parent blanks it.
      if (site === 'null' && !frame.parent) throw new AgentError(NO_SITE)
      if (site === null || site === 'null') return
      origin = site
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
    touched.push(frame)
    const secrets = passwords?.patternsOf(origin) ?? []
    const blanked = await inTime(
      frame,
      frames.callForVeil(frame, 'veil', options, secrets, origin, isHiding),
    )
    if (blanked === null) return
    isPartlyBlank ||= blanked
    covered.set(frame.id, target)
  }

  /** What is not covered must hold no password at all, and no new frame may have come. */
  const check = async (all: Passwords): Promise<void> => {
    const known = new Set(before.map((frame) => frame.id))
    const came = (await frames.all()).some(
      (frame) => !known.has(frame.id) && (!frame.parent || covered.has(frame.parent.id)),
    )
    if (came) throw new AgentError(CHANGED)
    await Promise.all(
      [...covered.values()].map(async (target) => {
        const read = frames.callForVeil(target.frame, 'shownTexts', optionsOf(target))
        const texts = await raceTimeout(read, FRAME_TIMEOUT)
        if (texts === null) throw new AgentError(CHANGED)
        if (texts.some((text) => all.isIn(text))) throw new AgentError(UNCOVERED)
      }),
    )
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
    if (![...covered.values()].some(({ frame }) => !frame.parent)) throw new AgentError(NO_SITE)
    const taken = await capture()
    if (passwords) await check(passwords)
    return { taken, isPartlyBlank }
  } finally {
    await frames.unveilEach(touched)
  }
}
