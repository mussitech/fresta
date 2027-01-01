import type { Frame } from './page-frames.ts'
import type { NewPasswordView } from './page-script.ts'
import type { Hands, LoginFrames } from './sign-in.ts'

export interface NewPassword {
  /** For an account the site already has, as opposed to one being created. */
  isChange: boolean
  /** Every site that may get it. */
  origins: string[]
  /** Empty when the account is new. */
  current: string
  fresh: string
}

interface Form {
  frame: Frame
  view: NewPasswordView
}

/** The form that asks for a new password, in the page or in one of its frames. */
export async function newPasswordForm(
  frames: LoginFrames,
  isChange: boolean,
): Promise<Form | null> {
  const answers = await frames.callEach(await frames.all(), 'viewNewPassword', isChange)
  for (const { frame, result } of answers) {
    if (!result) continue
    const isSeen = !frame.parent || (await frames.placeOf(frame).catch(() => null)) !== null
    if (isSeen) return { frame, view: result }
  }
  return null
}

/**
 * Fills it in, and leaves it to be sent: such forms also have boxes to tick and a captcha. Null when
 * nothing was written; false when not all of it was taken.
 */
export async function fillNewPassword(
  { frames, isWatched, pointAt }: Hands,
  { isChange, origins, current, fresh }: NewPassword,
): Promise<boolean | null> {
  const form = await newPasswordForm(frames, isChange)
  if (!form || !origins.includes(form.view.origin)) return null
  const { frame, view } = form
  if (isWatched()) {
    const point = await frames.call(frame, 'newPasswordField', isChange)
    const place = await frames.inPage(frame, point)
    if (place) await pointAt(place)
  }
  return frames.call(frame, 'fillNewPassword', view.origin, isChange, current, fresh)
}
