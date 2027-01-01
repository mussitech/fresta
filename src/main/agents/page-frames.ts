import { isMfaLocation } from '../../shared/mfa.ts'
import { sleep } from '../sleep.ts'
import { createCursor, type Point } from './cursor-script.ts'
import {
  classifyFrame,
  isCaptchaUrl,
  isInternalNonWebUrl,
  normalizeOrigin,
  type FramePolicy,
} from './frame-policy.ts'
import {
  createPageTools,
  type ActionContext,
  type Box,
  type CodeShape,
  type FocusedTarget,
  type FrameReadLine,
  type FrameReadResult,
  type InputMode,
  type LoginView,
  type NewPasswordView,
  type PageTools,
  type Target,
  type ToggleKind,
  type ToggleState,
} from './page-script.ts'

const FRESTA_REF = "globalThis[Symbol.for('fresta')]"
const PAGE_TOOLS = `(${FRESTA_REF} ??= (${createPageTools.toString()})((${createCursor.toString()})(), ${isMfaLocation.toString()}))`
const MISSING_TOOLS_MARKER = '__FRESTA_MISSING_TOOLS__'
/** One frame that hangs, such as an ad, must not hold the others. */
export const FRAME_TIMEOUT = 1500
/** A frame that scrolls moves the page around it a moment later. */
const SCROLL_PAUSE = 80
const FRAME_OBJECT_GROUP = 'fresta-read'

interface CachedWorld {
  contextId: number
  installed: boolean
}

const worldKey = (session: string | undefined, frameId: string): string =>
  `${session ?? ''}\0${frameId}`

const sessionPrefix = (session: string | undefined): string => `${session ?? ''}\0`

function isStaleContextError(error: unknown, methodName?: string): boolean {
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes(MISSING_TOOLS_MARKER)) return true
  if (
    /cannot find (?:execution )?context|execution context (?:was )?destroyed|no execution context|context with specified id/i.test(
      message,
    )
  ) {
    return true
  }
  if (
    methodName !== undefined &&
    new RegExp(
      `cannot read propert(?:y|ies) of undefined \\(reading '${methodName}'\\)|undefined is not an object`,
      'i',
    ).test(message)
  ) {
    return true
  }
  return false
}

function isMissingFrameError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /no frame (?:for given id|with id)|frame.*not found/i.test(message)
}

function evalExpression(installed: boolean, name: string, args: readonly unknown[]): string {
  const callArgs = JSON.stringify(args)
  if (installed) {
    return `((t)=>{if(!t)throw new Error('${MISSING_TOOLS_MARKER}');return t})(${FRESTA_REF}).${name}(...${callArgs})`
  }
  return `${PAGE_TOOLS}.${name}(...${callArgs})`
}

function evaluateError(raw: unknown): Error | null {
  const exceptionDetails = getField(raw, 'exceptionDetails')
  if (exceptionDetails === undefined) return null
  const description = getField(getField(exceptionDetails, 'exception'), 'description')
  const text = getField(exceptionDetails, 'text')
  return new Error(
    typeof description === 'string'
      ? description
      : typeof text === 'string'
        ? text
        : 'Runtime.evaluate failed',
  )
}

/**
 * What is done to the page: `acts` on it, which it may answer; `ends` what an act began; or only
 * `reads` it, as the cursor and the veil of a screenshot do too.
 */
export type Effect = 'reads' | 'acts' | 'ends'

/** Every page tool says it here: one that is not listed does not compile. */
const EFFECTS: Record<keyof PageTools, Effect | ((args: readonly unknown[]) => Effect)> = {
  focusElement: 'acts',
  selectText: 'acts',
  choose: 'acts',
  scrollLocalTo: 'acts',
  fillLogin: 'acts',
  fillCode: 'acts',
  fillNewPassword: 'acts',
  loginField: 'acts',
  loginButton: 'acts',
  newPasswordField: 'acts',
  clearLogin: 'ends',
  read: 'reads',
  readFrame: 'reads',
  resetFrameIds: 'reads',
  setFrameId: 'reads',
  hasFocusOn: 'reads',
  spinbuttonHasFocus: 'reads',
  focusedTarget: 'reads',
  checkFocusedToken: 'reads',
  actionContext: 'reads',
  toggleState: 'reads',
  fieldValue: 'reads',
  viewLogin: 'reads',
  codeField: 'reads',
  codeHasFocus: 'reads',
  loginHasFocus: 'reads',
  viewNewPassword: 'reads',
  site: 'reads',
  shownTexts: 'reads',
  veil: 'reads',
  unveil: 'reads',
  placeCursor: 'reads',
  moveCursor: 'reads',
  tapCursor: 'reads',
  showCursor: 'reads',
  isCursor: 'reads',
  // Bringing it into view scrolls the page with no input, and the page may answer.
  locate: ([, scroll]) => (scroll === false ? 'reads' : 'acts'),
  reveal: ([, start]) => (start === true ? 'acts' : 'reads'),
}

function effectOfTool(name: keyof PageTools, args: readonly unknown[]): Effect {
  const effect = EFFECTS[name]
  return typeof effect === 'function' ? effect(args) : effect
}

/**
 * Sends a command to the page, or to a frame that Chromium runs apart from it. `effect` is given
 * when the command alone does not tell it.
 */
export type Send = (
  method: string,
  params?: object,
  session?: string,
  effect?: Effect,
) => Promise<unknown>

export interface Frame {
  id: string
  /** Null for the page itself. */
  parent: Frame | null
  origin: string
  /** Frame URL reported by CDP, when present. */
  url?: string
  /** Loader generation reported by CDP, when present. */
  loaderId?: string
  /** A frame of another site has its own, because it runs in another process. */
  session: string | undefined
}

export interface FramePolicyConfig {
  adBlockEnabled?: () => boolean
  isHostAllowed?: (host: string) => boolean
}

export interface OwnerInfo {
  visible: boolean
  displayHidden: boolean
  width: number
  height: number
  src: string
  sandboxed: boolean
  inModal: boolean
  isOffscreenTracker: boolean
  opacityHidden: boolean
  inertOrHidden: boolean
  clippedOut: boolean
}

export interface OwnerHitResult {
  ok: boolean
  hidden: boolean
  coveredBy: string | null
}

export interface FrameBox {
  quad: readonly [Point, Point, Point, Point]
  contentWidth: number
  contentHeight: number
  inSessionRoot: boolean
}

interface FrameTree {
  frame: {
    id: string
    parentId?: string
    securityOrigin: string
    url?: string
    loaderId?: string
  }
  childFrames?: FrameTree[]
}

type Listed = FrameTree['frame'] & { session: string | undefined }

interface MeasuredContentBox {
  x: number
  y: number
  contentWidth?: number
  contentHeight?: number
  renderedWidth?: number
  renderedHeight?: number
  viewportWidth?: number
  viewportHeight?: number
}

export function raceTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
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

function quadArea(quad: readonly [Point, Point, Point, Point]): number {
  const [p0, p1, p2, p3] = quad
  return (
    0.5 *
    Math.abs(
      p0.x * p1.y -
        p1.x * p0.y +
        p1.x * p2.y -
        p2.x * p1.y +
        p2.x * p3.y -
        p3.x * p2.y +
        p3.x * p0.y -
        p0.x * p3.y,
    )
  )
}

function invertAffinePoint(
  point: Point,
  parentQuad: readonly [Point, Point, Point, Point],
  parentWidth: number,
  parentHeight: number,
): Point | null {
  const [p0, p1, , p3] = parentQuad
  const e1x = p1.x - p0.x
  const e1y = p1.y - p0.y
  const e2x = p3.x - p0.x
  const e2y = p3.y - p0.y
  const det = e1x * e2y - e1y * e2x
  if (!Number.isFinite(det) || Math.abs(det) < 1e-6) return null
  const dx = point.x - p0.x
  const dy = point.y - p0.y
  const u = (dx * e2y - dy * e2x) / det
  const v = (e1x * dy - e1y * dx) / det
  const x = u * parentWidth
  const y = v * parentHeight
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
}

/** Projects a session-root child quad into `parent`'s local viewport when `parentQuad` is affine. */
function unmapQuadFromParent(
  childQuad: readonly [Point, Point, Point, Point],
  parentQuad: readonly [Point, Point, Point, Point],
  parentWidth: number,
  parentHeight: number,
): readonly [Point, Point, Point, Point] | null {
  const [p0, p1, p2, p3] = parentQuad
  // Reject non-affine (perspective) parent quads so caller falls back cleanly.
  if (Math.hypot(p1.x + p3.x - p0.x - p2.x, p1.y + p3.y - p0.y - p2.y) > 1) return null
  const q0 = invertAffinePoint(childQuad[0], parentQuad, parentWidth, parentHeight)
  const q1 = invertAffinePoint(childQuad[1], parentQuad, parentWidth, parentHeight)
  const q2 = invertAffinePoint(childQuad[2], parentQuad, parentWidth, parentHeight)
  const q3 = invertAffinePoint(childQuad[3], parentQuad, parentWidth, parentHeight)
  if (!q0 || !q1 || !q2 || !q3) return null
  const mapped: readonly [Point, Point, Point, Point] = [q0, q1, q2, q3]
  const area = quadArea(mapped)
  return Number.isFinite(area) && area > 0 ? mapped : null
}

/** Validates an 8-number CDP quad and rejects degenerate/non-finite quads. */
export function parseQuad(raw: unknown): readonly [Point, Point, Point, Point] | null {
  if (!Array.isArray(raw) || raw.length !== 8) return null
  const nums: number[] = []
  for (const item of raw) {
    if (typeof item !== 'number' || !Number.isFinite(item)) return null
    nums.push(item)
  }
  const [x0, y0, x1, y1, x2, y2, x3, y3] = nums
  if (
    x0 === undefined ||
    y0 === undefined ||
    x1 === undefined ||
    y1 === undefined ||
    x2 === undefined ||
    y2 === undefined ||
    x3 === undefined ||
    y3 === undefined
  ) {
    return null
  }
  const area =
    0.5 * Math.abs(x0 * y1 - x1 * y0 + x1 * y2 - x2 * y1 + x2 * y3 - x3 * y2 + x3 * y0 - x0 * y3)
  if (!Number.isFinite(area) || area <= 0) return null
  return [
    { x: x0, y: y0 },
    { x: x1, y: y1 },
    { x: x2, y: y2 },
    { x: x3, y: y3 },
  ]
}

/** Maps a point inside a frame's content box via 4-corner bilinear interpolation. */
export function mapPointInBox(box: FrameBox, point: Point): Point {
  const [p0, p1, p2, p3] = box.quad
  if (
    !Number.isFinite(box.contentWidth) ||
    !Number.isFinite(box.contentHeight) ||
    box.contentWidth <= 0 ||
    box.contentHeight <= 0
  ) {
    return { x: p0.x + point.x, y: p0.y + point.y }
  }
  const u = point.x / box.contentWidth
  const v = point.y / box.contentHeight
  return {
    x: p0.x + u * (p1.x - p0.x) + v * (p3.x - p0.x) + u * v * (p0.x - p1.x + p2.x - p3.x),
    y: p0.y + u * (p1.y - p0.y) + v * (p3.y - p0.y) + u * v * (p0.y - p1.y + p2.y - p3.y),
  }
}

export function isBlankOrSrcdocUrl(url?: string): boolean {
  if (url === undefined) return false
  const lower = url.trim().toLowerCase()
  return (
    lower === '' ||
    lower === 'about:blank' ||
    lower === 'about:srcdoc' ||
    lower.startsWith('about:blank?') ||
    lower.startsWith('about:blank#')
  )
}

function isOptionalFiniteNumber(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value))
}

function isMeasuredContentBox(value: unknown): value is MeasuredContentBox {
  if (typeof value !== 'object' || value === null) return false
  const x: unknown = Reflect.get(value, 'x')
  const y: unknown = Reflect.get(value, 'y')
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  ) {
    return false
  }
  return (
    isOptionalFiniteNumber(Reflect.get(value, 'contentWidth')) &&
    isOptionalFiniteNumber(Reflect.get(value, 'contentHeight')) &&
    isOptionalFiniteNumber(Reflect.get(value, 'renderedWidth')) &&
    isOptionalFiniteNumber(Reflect.get(value, 'renderedHeight')) &&
    isOptionalFiniteNumber(Reflect.get(value, 'viewportWidth')) &&
    isOptionalFiniteNumber(Reflect.get(value, 'viewportHeight'))
  )
}

function isOwnerInfo(value: unknown): value is OwnerInfo {
  if (typeof value !== 'object' || value === null) return false
  return (
    typeof Reflect.get(value, 'visible') === 'boolean' &&
    typeof Reflect.get(value, 'displayHidden') === 'boolean' &&
    typeof Reflect.get(value, 'width') === 'number' &&
    typeof Reflect.get(value, 'height') === 'number' &&
    typeof Reflect.get(value, 'src') === 'string' &&
    typeof Reflect.get(value, 'sandboxed') === 'boolean' &&
    typeof Reflect.get(value, 'inModal') === 'boolean' &&
    typeof Reflect.get(value, 'isOffscreenTracker') === 'boolean' &&
    typeof Reflect.get(value, 'opacityHidden') === 'boolean' &&
    typeof Reflect.get(value, 'inertOrHidden') === 'boolean' &&
    typeof Reflect.get(value, 'clippedOut') === 'boolean'
  )
}

function isOwnerHitResult(value: unknown): value is OwnerHitResult {
  if (typeof value !== 'object' || value === null) return false
  const coveredBy: unknown = Reflect.get(value, 'coveredBy')
  return (
    typeof Reflect.get(value, 'ok') === 'boolean' &&
    typeof Reflect.get(value, 'hidden') === 'boolean' &&
    (coveredBy === null || typeof coveredBy === 'string')
  )
}

function asRecord(value: unknown): object | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : null
}

function getField(value: unknown, key: string): unknown {
  const rec = asRecord(value)
  return rec ? Reflect.get(rec, key) : undefined
}

function parseFrameTree(value: unknown): FrameTree | null {
  const frameVal = getField(value, 'frame')
  const id = getField(frameVal, 'id')
  const securityOrigin = getField(frameVal, 'securityOrigin')
  if (typeof id !== 'string' || typeof securityOrigin !== 'string') return null
  const parentId = getField(frameVal, 'parentId')
  const url = getField(frameVal, 'url')
  const loaderId = getField(frameVal, 'loaderId')
  const rawChildren = getField(value, 'childFrames')
  const childFrames = Array.isArray(rawChildren)
    ? rawChildren.map(parseFrameTree).filter((child): child is FrameTree => child !== null)
    : undefined
  return {
    frame: {
      id,
      securityOrigin,
      ...(typeof parentId === 'string' ? { parentId } : {}),
      ...(typeof url === 'string' ? { url } : {}),
      ...(typeof loaderId === 'string' ? { loaderId } : {}),
    },
    ...(childFrames && childFrames.length > 0 ? { childFrames } : {}),
  }
}

function parsePointOrNull(value: unknown): Point | null {
  const x = getField(value, 'x')
  const y = getField(value, 'y')
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  ) {
    return null
  }
  return { x, y }
}

function parseBox(value: unknown): Box | null {
  const left = getField(value, 'left')
  const top = getField(value, 'top')
  const width = getField(value, 'width')
  const height = getField(value, 'height')
  if (
    typeof left !== 'number' ||
    typeof top !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(left) ||
    !Number.isFinite(top) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    return null
  }
  return { left, top, width, height }
}

function isToggleKind(value: unknown): value is ToggleKind {
  return value === 'radio' || value === 'checkbox' || value === 'switch'
}

function parseToggleStateOrNull(value: unknown): ToggleState | null {
  const kind = getField(value, 'kind')
  const checked = getField(value, 'checked')
  if (!isToggleKind(kind) || typeof checked !== 'boolean') return null
  return { kind, checked }
}

function isInputMode(value: unknown): value is InputMode {
  return value === 'insert' || value === 'keys'
}

function parseTargetOrNull(value: unknown): Target | null {
  if (value === null || value === undefined) return null
  const x = getField(value, 'x')
  const y = getField(value, 'y')
  const rect = parseBox(getField(value, 'rect'))
  const label = getField(value, 'label')
  const kind = getField(value, 'kind')
  const coveredBy = getField(value, 'coveredBy')
  const rawToggle = getField(value, 'toggle')
  const rawInputMode = getField(value, 'inputMode')
  const rawSelectBeforeKeys = getField(value, 'selectBeforeKeys')
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    rect === null ||
    typeof label !== 'string' ||
    (kind !== 'select' && kind !== 'file' && kind !== 'other') ||
    (coveredBy !== null && typeof coveredBy !== 'string') ||
    (rawInputMode !== undefined && !isInputMode(rawInputMode)) ||
    (rawSelectBeforeKeys !== undefined && typeof rawSelectBeforeKeys !== 'boolean')
  ) {
    return null
  }
  const toggle = rawToggle === null ? null : parseToggleStateOrNull(rawToggle)
  if (rawToggle !== null && toggle === null) return null
  return {
    x,
    y,
    rect,
    label,
    kind,
    coveredBy,
    toggle,
    ...(rawInputMode !== undefined ? { inputMode: rawInputMode } : {}),
    ...(rawSelectBeforeKeys !== undefined ? { selectBeforeKeys: rawSelectBeforeKeys } : {}),
  }
}

function parseFocusedTarget(value: unknown): FocusedTarget {
  const status = getField(value, 'status')
  if (status === 'none') return { status: 'none' }
  if (status === 'frame') {
    const frameId = getField(value, 'frameId')
    return typeof frameId === 'string' && frameId !== ''
      ? { status: 'frame', frameId }
      : { status: 'blocked', reason: 'frame' }
  }
  if (status === 'blocked') {
    const reason = getField(value, 'reason')
    const label = getField(value, 'label')
    const coveredBy = getField(value, 'coveredBy')
    if (
      reason === 'sensitive' ||
      reason === 'hidden' ||
      reason === 'disabled' ||
      reason === 'covered' ||
      reason === 'offscreen' ||
      reason === 'frame' ||
      reason === 'select' ||
      reason === 'file'
    ) {
      return {
        status: 'blocked',
        reason,
        ...(typeof label === 'string' ? { label } : {}),
        ...(typeof coveredBy === 'string' ? { coveredBy } : {}),
      }
    }
    return { status: 'blocked', reason: 'hidden' }
  }
  if (status === 'ok') {
    const x = getField(value, 'x')
    const y = getField(value, 'y')
    const label = getField(value, 'label')
    const inputMode = getField(value, 'inputMode')
    const selectBeforeKeys = getField(value, 'selectBeforeKeys')
    const targetToken = getField(value, 'targetToken')
    const isSpinbutton = getField(value, 'isSpinbutton')
    if (
      typeof x === 'number' &&
      typeof y === 'number' &&
      Number.isFinite(x) &&
      Number.isFinite(y) &&
      typeof label === 'string' &&
      isInputMode(inputMode) &&
      typeof selectBeforeKeys === 'boolean' &&
      typeof targetToken === 'number' &&
      Number.isInteger(targetToken) &&
      targetToken > 0 &&
      (isSpinbutton === undefined || typeof isSpinbutton === 'boolean')
    ) {
      return {
        status: 'ok',
        x,
        y,
        label,
        inputMode,
        selectBeforeKeys,
        targetToken,
        ...(isSpinbutton !== undefined ? { isSpinbutton } : {}),
      }
    }
  }
  return { status: 'none' }
}

function parseStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') return null
    out.push(item)
  }
  return out
}

function parseFrameReadLines(value: unknown): FrameReadLine[] | null {
  if (!Array.isArray(value)) return null
  const out: FrameReadLine[] = []
  for (const item of value) {
    const text = getField(item, 'text')
    const rawRefs = getField(item, 'refs')
    if (typeof text !== 'string' || !Array.isArray(rawRefs)) return null
    const refs: number[] = []
    for (const ref of rawRefs) {
      if (typeof ref !== 'number' || !Number.isFinite(ref)) return null
      refs.push(ref)
    }
    out.push({ text, refs })
  }
  return out
}

function parseFrameReadResult(value: unknown): FrameReadResult {
  const text = getField(value, 'text')
  const lines = parseFrameReadLines(getField(value, 'lines'))
  const refCount = getField(value, 'refCount')
  const frames = parseStringArray(getField(value, 'frames'))
  if (
    typeof text !== 'string' ||
    lines === null ||
    typeof refCount !== 'number' ||
    !Number.isFinite(refCount) ||
    frames === null
  ) {
    throw new Error('Invalid readFrame result from page')
  }
  const partial = getField(value, 'partial') === true
  return { text, lines, refCount, frames, ...(partial ? { partial } : {}) }
}

function parseActionContext(value: unknown): ActionContext {
  const url = getField(value, 'url')
  const modalTitle = getField(value, 'modalTitle')
  const inModal = getField(value, 'inModal')
  const isSubmitAction = getField(value, 'isSubmitAction')
  const isCombobox = getField(value, 'isCombobox')
  const alerts = parseStringArray(getField(value, 'alerts'))
  const listboxOptions = parseStringArray(getField(value, 'listboxOptions'))
  if (
    (url !== undefined && typeof url !== 'string') ||
    (modalTitle !== null && typeof modalTitle !== 'string') ||
    typeof inModal !== 'boolean' ||
    typeof isSubmitAction !== 'boolean' ||
    typeof isCombobox !== 'boolean' ||
    alerts === null ||
    listboxOptions === null
  ) {
    throw new Error('Invalid actionContext result from page')
  }
  return {
    ...(url !== undefined ? { url } : {}),
    modalTitle,
    inModal,
    isSubmitAction,
    isCombobox,
    alerts,
    listboxOptions,
  }
}

function parseLoginView(value: unknown): LoginView {
  const origin = getField(value, 'origin')
  const path = getField(value, 'path')
  const username = getField(value, 'username')
  const password = getField(value, 'password')
  const code = getField(value, 'code')
  const codePending = getField(value, 'codePending')
  const usePassword = getField(value, 'usePassword')
  const alert = getField(value, 'alert')
  if (
    typeof origin !== 'string' ||
    typeof path !== 'string' ||
    typeof username !== 'boolean' ||
    typeof password !== 'boolean' ||
    typeof code !== 'boolean' ||
    typeof codePending !== 'boolean' ||
    typeof usePassword !== 'boolean' ||
    typeof alert !== 'string'
  ) {
    throw new Error('Invalid viewLogin result from page')
  }
  return { origin, path, username, password, code, codePending, usePassword, alert }
}

function parseNewPasswordViewOrNull(value: unknown): NewPasswordView | null {
  if (value === null || value === undefined) return null
  const origin = getField(value, 'origin')
  const current = getField(value, 'current')
  const longest = getField(value, 'longest')
  if (
    typeof origin !== 'string' ||
    typeof current !== 'boolean' ||
    (longest !== null && (typeof longest !== 'number' || !Number.isFinite(longest)))
  ) {
    return null
  }
  return { origin, current, longest }
}

function parseCodeField(value: unknown): CodeShape | 'forbidden' | 'not-a-code-field' {
  const boxes = getField(value, 'boxes')
  const longest = getField(value, 'longest')
  const digits = getField(value, 'digits')
  if (typeof boxes === 'number' && typeof longest === 'number' && typeof digits === 'boolean') {
    return { boxes, longest, digits }
  }
  return value === 'forbidden' ? value : 'not-a-code-field'
}

type ToolParsers = {
  [Name in keyof PageTools]: (value: unknown) => ReturnType<PageTools[Name]>
}

const TOOL_PARSERS: ToolParsers = {
  placeCursor: () => undefined,
  moveCursor: (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0),
  tapCursor: () => undefined,
  showCursor: () => undefined,
  isCursor: (value) => value === true,
  read: (value) => (typeof value === 'string' ? value : ''),
  readFrame: parseFrameReadResult,
  resetFrameIds: () => undefined,
  setFrameId: () => undefined,
  locate: parseTargetOrNull,
  scrollLocalTo: (value) => value === true,
  hasFocusOn: (value) => value === true,
  spinbuttonHasFocus: (value) => value === true,
  focusElement: (value) => value === true,
  focusedTarget: parseFocusedTarget,
  checkFocusedToken: (value) =>
    typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null,
  actionContext: parseActionContext,
  toggleState: parseToggleStateOrNull,
  fieldValue: (value) => (typeof value === 'string' ? value : null),
  reveal: (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null),
  selectText: (value) => value === true,
  choose: (value) => (typeof value === 'string' ? value : null),
  viewLogin: parseLoginView,
  loginField: parsePointOrNull,
  fillLogin: (value) => value === true,
  codeField: parseCodeField,
  fillCode: (value) =>
    value === 'filled' || value === 'wrong-length' || value === 'not-taken' || value === 'forbidden'
      ? value
      : 'not-a-code-field',
  codeHasFocus: (value) => value === true,
  loginHasFocus: (value) => value === true,
  loginButton: parsePointOrNull,
  viewNewPassword: parseNewPasswordViewOrNull,
  newPasswordField: parsePointOrNull,
  fillNewPassword: (value) => (value === null ? null : value === true),
  clearLogin: () => undefined,
  site: (value) => (typeof value === 'string' ? value : 'null'),
  shownTexts: (value) => {
    if (Array.isArray(value)) return value.filter((one) => typeof one === 'string')
    return value === 'too-much' ? value : 'changed'
  },
  veil: (value) => value === true,
  unveil: () => undefined,
}

/** A document that `cover.ts` writes in: read and uncovered there, even if it leaves the list. */
export interface CoveredDocument {
  frame: Frame
  veil: (...args: Parameters<PageTools['veil']>) => Promise<boolean>
  shownTexts: () => Promise<ReturnType<PageTools['shownTexts']>>
  unveil: () => Promise<void>
}

function isDescendantOf(frame: Frame, ancestorId: string): boolean {
  for (let current = frame.parent; current !== null; current = current.parent) {
    if (current.id === ancestorId) return true
  }
  return false
}

function sessionRootOf(frame: Frame): Frame {
  let current = frame
  while (current.parent && current.parent.session === current.session) {
    current = current.parent
  }
  return current
}

/** The page and the frames inside it, of the same site or of any other. */
export class PageFrames {
  readonly #send: Send
  readonly #policy: FramePolicyConfig
  readonly #sessions = new Set<string>()
  readonly #knownFrames = new Map<string, Frame>()
  readonly #frameRevision = new Map<string, number>()
  readonly #worlds = new Map<string, CachedWorld>()
  readonly #pendingWorlds = new Map<string, Promise<CachedWorld>>()
  readonly #pendingTokens = new Map<string, number>()
  #worldEpoch = 0
  #revSeq = 0
  #resetSeq = 0
  #inFlightAll = 0
  #rootFrame: Frame | null = null

  constructor(send: Send, policy: FramePolicyConfig = {}) {
    this.#send = send
    this.#policy = policy
  }

  /** Clears isolated-world and root caches without forgetting attached OOPIF sessions. */
  clearWorlds(): void {
    this.#worlds.clear()
    this.#pendingWorlds.clear()
    this.#pendingTokens.clear()
    this.#rootFrame = null
  }

  /** Clears session and frame caches; called only when the debugger actually detaches. */
  reset(): void {
    this.#resetSeq = ++this.#revSeq
    this.#sessions.clear()
    this.#knownFrames.clear()
    this.#frameRevision.clear()
    this.clearWorlds()
  }

  /** Currently attached child-target sessions, in attachment order (oldest -> newest). */
  sessions(): readonly string[] {
    return [...this.#sessions]
  }

  /** Returns the latest known metadata for `frameId`, if registered and live. */
  knownFrame(frameId: string): Frame | undefined {
    return this.#knownFrames.get(frameId)
  }

  /** Verifies that `frameId` is still live on `expectedSession` with matching origin and loaderId/URL. */
  matchesFrame(
    frameId: string,
    expectedSession: string | undefined,
    expectedOrigin: string,
    expectedLoaderId?: string,
    leafOwner?: { src?: string; sandboxed?: boolean },
    expectedUrl?: string,
  ): boolean {
    const known = this.#knownFrames.get(frameId)
    if (!known || known.session !== expectedSession) return false
    if (expectedLoaderId !== undefined) {
      if (known.loaderId !== expectedLoaderId) return false
    } else {
      if (known.loaderId !== undefined) return false
      if (expectedUrl !== undefined && known.url !== expectedUrl) return false
    }
    const policy = this.classifyChain(known, leafOwner)
    return policy.action === 'allow' && policy.effectiveOrigin === expectedOrigin
  }

  #bumpRevision(frameId: string): void {
    this.#frameRevision.set(frameId, ++this.#revSeq)
  }

  /** Learns of the frames of other sites, those that are there and those to come. */
  async watch(session?: string): Promise<void> {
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
    // Re-inserting moves re-attached sessions to the end so latest attached wins on process swap.
    this.#sessions.delete(session)
    this.#sessions.add(session)
    this.watch(session).catch(() => {
      // It is gone already.
    })
  }

  onDetached(session: string): void {
    this.#sessions.delete(session)
    this.#evictSession(session)
    for (const [id, frame] of this.#knownFrames) {
      if (frame.session === session) {
        this.#bumpRevision(id)
        this.#knownFrames.delete(id)
        this.#evictWorld(frame.session, id)
      }
    }
    for (const [id, frame] of this.#knownFrames) {
      for (let cur = frame.parent; cur !== null; cur = cur.parent) {
        if (cur.session === session) {
          this.#bumpRevision(id)
          this.#knownFrames.delete(id)
          this.#evictWorld(frame.session, id)
          break
        }
      }
    }
  }

  onExecutionContextDestroyed(contextId: number, session?: string): void {
    const prefix = sessionPrefix(session)
    for (const [key, entry] of this.#worlds) {
      if (key.startsWith(prefix) && entry.contextId === contextId) {
        this.#worlds.delete(key)
      }
    }
  }

  onExecutionContextsCleared(session?: string): void {
    this.#evictSession(session)
    if (session === undefined) this.#rootFrame = null
  }

  onFrameNavigated(
    frameId: string,
    session?: string,
    isRoot = false,
    meta?: { url?: string; securityOrigin?: string; loaderId?: string },
  ): void {
    const prev = this.#knownFrames.get(frameId)
    this.#bumpRevision(frameId)
    this.#evictWorld(session, frameId)
    if (prev && prev.session !== session) this.#evictWorld(prev.session, frameId)
    this.#evictDescendants(frameId)
    if (meta?.url !== undefined && meta.securityOrigin !== undefined) {
      if (isRoot || (prev !== undefined && prev.session === session)) {
        this.#knownFrames.set(frameId, {
          id: frameId,
          parent: isRoot ? null : (prev?.parent ?? null),
          origin: normalizeOrigin(meta.securityOrigin),
          url: meta.url,
          ...(meta.loaderId !== undefined ? { loaderId: meta.loaderId } : {}),
          session: isRoot ? undefined : session,
        })
      } else {
        this.#knownFrames.delete(frameId)
      }
    } else {
      this.#knownFrames.delete(frameId)
    }
    if (isRoot || (session === undefined && this.#rootFrame?.id === frameId)) {
      this.#rootFrame = null
    }
  }

  onFrameDetached(frameId: string, session?: string): void {
    const known = this.#knownFrames.get(frameId)
    this.#bumpRevision(frameId)
    this.#evictWorld(session, frameId)
    if (known && known.session !== session) this.#evictWorld(known.session, frameId)
    this.#evictDescendants(frameId)
    if (known && (known.session === session || session === undefined)) {
      this.#knownFrames.delete(frameId)
    }
    if (session === undefined && this.#rootFrame?.id === frameId) {
      this.#rootFrame = null
    }
  }

  #evictDescendants(ancestorId: string): void {
    for (const [id, frame] of this.#knownFrames) {
      if (isDescendantOf(frame, ancestorId)) {
        this.#bumpRevision(id)
        this.#evictWorld(frame.session, id)
        this.#knownFrames.delete(id)
      }
    }
  }

  /** Classifies a single frame against `frame-policy.ts`, using the live ad-block config. */
  classify(
    frame: Pick<Frame, 'url' | 'origin'>,
    context: {
      ownerSrc?: string
      ownerSandboxed?: boolean
      parentOrigin?: string
      parentAllowed?: boolean
    } = {},
  ): FramePolicy {
    return classifyFrame({
      url: frame.url,
      origin: frame.origin,
      ownerSrc: context.ownerSrc,
      ownerSandboxed: context.ownerSandboxed,
      parentOrigin: context.parentOrigin,
      parentAllowed: context.parentAllowed,
      adBlockEnabled: this.#policy.adBlockEnabled?.() ?? true,
      isHostAllowed: this.#policy.isHostAllowed,
    })
  }

  /** Classifies a frame along its full ancestor chain from root down. */
  classifyChain(frame: Frame, leafOwner?: { src?: string; sandboxed?: boolean }): FramePolicy {
    const chain: Frame[] = []
    for (let current: Frame | null = frame; current !== null; current = current.parent) {
      chain.push(current)
    }
    chain.reverse()
    let parentOrigin: string | undefined
    let parentAllowed: boolean | undefined
    let policy: FramePolicy = { action: 'skip', reason: 'non-web' }
    for (let index = 0; index < chain.length; index++) {
      const node = chain[index]
      if (!node) continue
      const isLeaf = index === chain.length - 1
      policy = this.classify(node, {
        ...(isLeaf && leafOwner
          ? { ownerSrc: leafOwner.src, ownerSandboxed: leafOwner.sandboxed }
          : {}),
        parentOrigin,
        parentAllowed,
      })
      if (policy.action !== 'allow') {
        parentAllowed = false
        parentOrigin = undefined
      } else {
        parentAllowed = true
        parentOrigin = policy.effectiveOrigin
      }
    }
    return policy
  }

  /** The page first, then its frames, each after the one it is in. */
  async all(): Promise<Frame[]> {
    const startRev = this.#revSeq
    const startReset = this.#resetSeq
    this.#inFlightAll++
    try {
      const lists = await Promise.all([
        this.#listed(undefined),
        ...[...this.#sessions].map(
          async (session) => (await raceTimeout(this.#listed(session), FRAME_TIMEOUT)) ?? [],
        ),
      ])
      if (this.#resetSeq !== startReset) return []
      // While a frame moves to another process both name it: latest attached session wins.
      const listed = new Map<string, Listed>()
      for (const item of lists.flat()) {
        const prev = listed.get(item.id)
        listed.set(item.id, {
          ...item,
          parentId: item.parentId ?? prev?.parentId,
        })
      }
      const frames = new Map<string, Frame>()
      const visiting = new Set<string>()
      const add = (entry: Listed): Frame | null => {
        const known = frames.get(entry.id)
        if (known) return known
        if (visiting.has(entry.id)) return null
        visiting.add(entry.id)
        const above = entry.parentId === undefined ? undefined : listed.get(entry.parentId)
        const parent = above ? add(above) : null
        visiting.delete(entry.id)
        if (entry.parentId !== undefined && !parent) return null
        const frame: Frame = {
          id: entry.id,
          parent,
          origin: normalizeOrigin(entry.securityOrigin),
          ...(entry.url !== undefined ? { url: entry.url } : {}),
          ...(entry.loaderId !== undefined ? { loaderId: entry.loaderId } : {}),
          session: entry.session,
        }
        frames.set(entry.id, frame)
        return frame
      }
      for (const frame of listed.values()) add(frame)

      // Never overwrite or resurrect frames whose revision advanced while all() was in flight.
      const nextKnown = new Map<string, Frame>()
      const advancedIds = new Set<string>()
      for (const [id, rev] of this.#frameRevision) {
        if (rev > startRev) {
          advancedIds.add(id)
          const live = this.#knownFrames.get(id)
          if (live) nextKnown.set(id, live)
        }
      }
      for (const [id, frame] of frames) {
        if (advancedIds.has(id)) continue
        if (frame.session !== undefined && !this.#sessions.has(frame.session)) continue
        let ancestorChanged = false
        for (let anc = frame.parent; anc !== null; anc = anc.parent) {
          if (
            (anc.session !== undefined && !this.#sessions.has(anc.session)) ||
            advancedIds.has(anc.id)
          ) {
            ancestorChanged = true
            break
          }
        }
        if (ancestorChanged) continue
        nextKnown.set(id, frame)
      }
      for (const [id, prev] of this.#knownFrames) {
        if (advancedIds.has(id)) continue
        const next = nextKnown.get(id)
        if (
          !next ||
          prev.session !== next.session ||
          (prev.loaderId !== undefined &&
            next.loaderId !== undefined &&
            prev.loaderId !== next.loaderId)
        ) {
          this.#evictWorld(prev.session, id)
          if (next) this.#evictWorld(next.session, id)
        }
      }
      this.#knownFrames.clear()
      for (const [id, frame] of nextKnown) this.#knownFrames.set(id, frame)
      const root = [...nextKnown.values()].find((frame) => frame.parent === null) ?? null
      if (root && !advancedIds.has(root.id)) this.#rootFrame = root
      return [...nextKnown.values()]
    } finally {
      this.#inFlightAll--
      if (this.#inFlightAll === 0) {
        for (const id of this.#frameRevision.keys()) {
          if (!this.#knownFrames.has(id)) this.#frameRevision.delete(id)
        }
      }
    }
  }

  async #fetchRootFrame(): Promise<Frame> {
    const startRev = this.#revSeq
    const startReset = this.#resetSeq
    const raw = await this.#send('Page.getFrameTree')
    const frameTree = parseFrameTree(getField(raw, 'frameTree'))
    if (!frameTree) throw new Error('Missing frameTree from Page.getFrameTree')
    const root: Frame = {
      id: frameTree.frame.id,
      parent: null,
      origin: normalizeOrigin(frameTree.frame.securityOrigin),
      ...(frameTree.frame.url !== undefined ? { url: frameTree.frame.url } : {}),
      ...(frameTree.frame.loaderId !== undefined ? { loaderId: frameTree.frame.loaderId } : {}),
      session: undefined,
    }
    if (this.#resetSeq !== startReset || (this.#frameRevision.get(root.id) ?? 0) > startRev) {
      return this.#knownFrames.get(root.id) ?? root
    }
    const prev = this.#knownFrames.get(root.id)
    if (
      prev &&
      prev.loaderId !== undefined &&
      root.loaderId !== undefined &&
      prev.loaderId !== root.loaderId
    ) {
      this.#evictWorld(undefined, root.id)
    }
    this.#knownFrames.set(root.id, root)
    this.#rootFrame = root
    return root
  }

  /** Runs one of the page tools in the page itself. */
  async callPage<Name extends keyof PageTools>(
    name: Name,
    ...args: Parameters<PageTools[Name]>
  ): Promise<ReturnType<PageTools[Name]>> {
    const cachedRoot =
      this.#rootFrame !== null && this.#knownFrames.has(this.#rootFrame.id) ? this.#rootFrame : null
    const root = cachedRoot ?? (await this.#fetchRootFrame())
    try {
      return await this.call(root, name, ...args)
    } catch (error: unknown) {
      if (cachedRoot !== null && (isStaleContextError(error, name) || isMissingFrameError(error))) {
        this.#rootFrame = null
        this.#evictWorld(undefined, root.id)
        const freshRoot = await this.#fetchRootFrame()
        return this.call(freshRoot, name, ...args)
      }
      throw error
    }
  }

  async call<Name extends keyof PageTools>(
    frame: Pick<Frame, 'id' | 'session'>,
    name: Name,
    ...args: Parameters<PageTools[Name]>
  ): Promise<ReturnType<PageTools[Name]>> {
    return this.#callWithOptions(frame, {}, name, ...args)
  }

  /** For `cover.ts` alone: a call that holds the frame to the document and origin it was judged by. */
  async siteForVeil(
    frame: Frame,
    options: { expectedOrigin?: string; expectedLoaderId?: string },
  ): Promise<string> {
    return this.#callWithOptions(frame, options, 'site')
  }

  /** For `cover.ts` alone: the document the frame shows now, held to the same as `siteForVeil`. */
  async documentForVeil(
    frame: Frame,
    options: { expectedOrigin?: string; expectedLoaderId?: string },
  ): Promise<CoveredDocument> {
    const world = await this.#worldOf(frame, options)
    const { session } = frame
    return {
      frame,
      veil: (...args) => this.#callIn(world, session, 'veil', ...args),
      shownTexts: () => this.#callIn(world, session, 'shownTexts'),
      unveil: () => this.#callIn(world, session, 'unveil'),
    }
  }

  async #callIn<Name extends keyof PageTools>(
    world: CachedWorld,
    session: string | undefined,
    name: Name,
    ...args: Parameters<PageTools[Name]>
  ): Promise<ReturnType<PageTools[Name]>> {
    const raw = await this.#send(
      'Runtime.evaluate',
      {
        expression: evalExpression(world.installed, name, args),
        contextId: world.contextId,
        returnByValue: true,
      },
      session,
      effectOfTool(name, args),
    )
    const evalErr = evaluateError(raw)
    if (evalErr !== null) throw evalErr
    world.installed = true
    const parser = TOOL_PARSERS[name]
    return parser(getField(getField(raw, 'result'), 'value'))
  }

  async #callWithOptions<Name extends keyof PageTools>(
    frame: Pick<Frame, 'id' | 'session'>,
    options: { expectedOrigin?: string; expectedLoaderId?: string },
    name: Name,
    ...args: Parameters<PageTools[Name]>
  ): Promise<ReturnType<PageTools[Name]>> {
    const invoke = async (forceFresh: boolean): Promise<ReturnType<PageTools[Name]>> => {
      const world = await this.#worldOf(frame, { ...options, forceFresh })
      return this.#callIn(world, frame.session, name, ...args)
    }
    try {
      return await invoke(false)
    } catch (error: unknown) {
      // A fill of a new password or of a code may have written before the error, and a second one, in the page
      // that came after, would answer that nothing was.
      const isOnce =
        options.expectedLoaderId !== undefined || name === 'fillNewPassword' || name === 'fillCode'
      if (isOnce || !isStaleContextError(error, name)) throw error
      this.#evictWorld(frame.session, frame.id)
      return invoke(true)
    }
  }

  /** Runs a tool in each policy-allowed frame; blocked, gone, or slow frames are left out. */
  async callEach<Name extends keyof PageTools>(
    frames: Frame[],
    name: Name,
    ...args: Parameters<PageTools[Name]>
  ): Promise<{ frame: Frame; result: ReturnType<PageTools[Name]> }[]> {
    const answers = await Promise.all(
      frames.map(async (frame) => {
        if (!(await this.#isAllowedForCall(frame))) return null
        const answer = this.call(frame, name, ...args).then(
          (result) => ({ frame, result }),
          () => null,
        )
        return frame.parent ? raceTimeout(answer, FRAME_TIMEOUT) : answer
      }),
    )
    return answers.filter((answer) => answer !== null)
  }

  /** Uncovers what `cover.ts` covered, whatever became of the covering. */
  async unveilEach(documents: readonly CoveredDocument[]): Promise<void> {
    await Promise.all(
      documents.map(async ({ frame, unveil }) => {
        // A frame that is busy gets it after the veil that is still waiting there.
        const answer = unveil().catch(() => undefined)
        if (frame.parent) await raceTimeout(answer, FRAME_TIMEOUT)
        else await answer
      }),
    )
  }

  /**
   * Registers `(iframeElement -> childFrameId)` in `parent`'s isolated-world WeakMap with
   * zero DOM mutations, clearing stale mappings first and releasing the CDP object group in `finally`.
   */
  async tagFrameOwners(parent: Frame, childIds: readonly string[]): Promise<void> {
    const run = async (forceFresh: boolean): Promise<void> => {
      const world = await this.#worldOf(parent, { forceFresh })
      const raw = await this.#send(
        'Runtime.evaluate',
        {
          expression: evalExpression(world.installed, 'resetFrameIds', []),
          contextId: world.contextId,
          returnByValue: true,
        },
        parent.session,
      )
      const evalErr = evaluateError(raw)
      if (evalErr !== null) throw evalErr
      world.installed = true
      if (childIds.length === 0) return
      try {
        for (const childId of childIds) {
          try {
            const ownerRaw = await this.#send(
              'DOM.getFrameOwner',
              { frameId: childId },
              parent.session,
            )
            const backendNodeId = getField(ownerRaw, 'backendNodeId')
            if (typeof backendNodeId !== 'number') continue
            const resolvedRaw = await this.#send(
              'DOM.resolveNode',
              {
                backendNodeId,
                executionContextId: world.contextId,
                objectGroup: FRAME_OBJECT_GROUP,
              },
              parent.session,
            )
            const objectId = getField(getField(resolvedRaw, 'object'), 'objectId')
            if (typeof objectId !== 'string' || objectId === '') continue
            const callRaw = await this.#send(
              'Runtime.callFunctionOn',
              {
                objectId,
                functionDeclaration: `function(id) { ${FRESTA_REF}.setFrameId(this, id); }`,
                arguments: [{ value: childId }],
                returnByValue: true,
              },
              parent.session,
            )
            const callErr = evaluateError(callRaw)
            if (callErr !== null) throw callErr
          } catch (error: unknown) {
            if (!forceFresh && isStaleContextError(error, 'setFrameId')) throw error
            // Child frame may have detached or navigated between tree snapshot and tagging.
          }
        }
      } finally {
        await this.#send(
          'Runtime.releaseObjectGroup',
          { objectGroup: FRAME_OBJECT_GROUP },
          parent.session,
        ).catch(() => undefined)
      }
    }
    try {
      await run(false)
    } catch (error: unknown) {
      if (
        !isStaleContextError(error, 'resetFrameIds') &&
        !isStaleContextError(error, 'setFrameId')
      ) {
        throw error
      }
      this.#evictWorld(parent.session, parent.id)
      await run(true)
    }
  }

  async #fetchQuad(
    backendNodeId: number,
    session: string | undefined,
  ): Promise<readonly [Point, Point, Point, Point] | null> {
    // Prefer DOM.getBoxModel().model.content: for <iframe>, DOM.getContentQuads returns the
    // border box (shifted and scaled by border+padding), whereas model.content is the exact CSS
    // content box in session-root viewport coordinates.
    const boxRaw = await this.#send('DOM.getBoxModel', { backendNodeId }, session).catch(() => null)
    const contentQuad = parseQuad(getField(getField(boxRaw, 'model'), 'content'))
    if (contentQuad) return contentQuad
    const quadsRaw = await this.#send('DOM.getContentQuads', { backendNodeId }, session).catch(
      () => null,
    )
    const quadsList = getField(quadsRaw, 'quads')
    return Array.isArray(quadsList) ? parseQuad(quadsList[0]) : null
  }

  /**
   * Measures an `<iframe>` owner in `parent`.
   * When `useQuads` is true, returns the session-root CDP quad (`inSessionRoot: true`) when available.
   * When `useQuads` is false under a non-session-root parent, projects CDP quads into `parent`'s
   * local viewport space (preserving CSS transforms) and falls back to scaled `measureContentBox`.
   */
  async frameBoxIn(parent: Frame, childId: string, useQuads: boolean): Promise<FrameBox | null> {
    const owner = await this.#callOnOwner(parent, childId, measureContentBox.toString())
    if (!owner || !isMeasuredContentBox(owner.value)) return null
    const measured = owner.value
    const contentWidth = measured.contentWidth ?? 0
    const contentHeight = measured.contentHeight ?? 0

    if (useQuads) {
      const quad = await this.#fetchQuad(owner.backendNodeId, parent.session)
      if (quad) {
        return { quad, contentWidth, contentHeight, inSessionRoot: true }
      }
    } else if (parent.parent !== null && parent.parent.session === parent.session) {
      const childQuad = await this.#fetchQuad(owner.backendNodeId, parent.session)
      if (childQuad) {
        const parentOwnerRaw = await this.#send(
          'DOM.getFrameOwner',
          { frameId: parent.id },
          parent.session,
        ).catch(() => null)
        const parentBackendNodeId = getField(parentOwnerRaw, 'backendNodeId')
        if (typeof parentBackendNodeId === 'number') {
          const parentQuad = await this.#fetchQuad(parentBackendNodeId, parent.session)
          if (parentQuad) {
            let parentWidth = measured.viewportWidth
            let parentHeight = measured.viewportHeight
            if (parentWidth === undefined || parentHeight === undefined) {
              const parentBox = await this.#callOnOwner(
                parent.parent,
                parent.id,
                measureContentBox.toString(),
              ).catch(() => null)
              if (parentBox && isMeasuredContentBox(parentBox.value)) {
                parentWidth = parentBox.value.contentWidth
                parentHeight = parentBox.value.contentHeight
              }
            }
            if (
              parentWidth !== undefined &&
              parentHeight !== undefined &&
              parentWidth > 0 &&
              parentHeight > 0
            ) {
              const localQuad = unmapQuadFromParent(
                childQuad,
                parentQuad,
                parentWidth,
                parentHeight,
              )
              if (localQuad) {
                return { quad: localQuad, contentWidth, contentHeight, inSessionRoot: false }
              }
            }
          }
        }
      }
    }

    const { x, y } = measured
    const renderedWidth = measured.renderedWidth ?? contentWidth
    const renderedHeight = measured.renderedHeight ?? contentHeight
    return {
      quad: [
        { x, y },
        { x: x + renderedWidth, y },
        { x: x + renderedWidth, y: y + renderedHeight },
        { x, y: y + renderedHeight },
      ],
      contentWidth,
      contentHeight,
      inSessionRoot: false,
    }
  }

  /** Inspects visibility, dimensions, sandbox, modal containment and clickjacking signals of an owner `<iframe>`. */
  async ownerInfoIn(parent: Frame, childId: string): Promise<OwnerInfo | null> {
    const owner = await this.#callOnOwner(parent, childId, inspectOwner.toString())
    return owner && isOwnerInfo(owner.value) ? owner.value : null
  }

  /**
   * Returns true if the frame's deepest open-shadow `activeElement` hosts a closed shadow root.
   * Uses CDP `DOM.describeNode` so closed shadow trees (invisible to JS) cannot hide sensitive fields.
   */
  async hasClosedShadowFocus(frame: Frame): Promise<boolean> {
    const run = async (forceFresh: boolean): Promise<boolean> => {
      const world = await this.#worldOf(frame, { forceFresh })
      const evalRaw = await this.#send(
        'Runtime.evaluate',
        {
          expression:
            '(()=>{let a=document.activeElement;while(a){const d=a.shadowRoot&&a.shadowRoot.activeElement;if(!d||d===a)break;a=d}return a})()',
          contextId: world.contextId,
          returnByValue: false,
          objectGroup: FRAME_OBJECT_GROUP,
        },
        frame.session,
      )
      const evalErr = evaluateError(evalRaw)
      if (evalErr !== null) throw evalErr
      const objectId = getField(getField(evalRaw, 'result'), 'objectId')
      if (typeof objectId !== 'string' || objectId === '') {
        throw new Error('Could not resolve focused element for closed shadow inspection')
      }
      try {
        const descRaw = await this.#send('DOM.describeNode', { objectId, depth: 0 }, frame.session)
        const node = asRecord(getField(descRaw, 'node'))
        if (node === null) {
          throw new Error('Missing node from DOM.describeNode during closed shadow inspection')
        }
        const shadowRoots = getField(node, 'shadowRoots')
        if (shadowRoots === undefined) return false
        if (!Array.isArray(shadowRoots)) {
          throw new Error('Malformed shadowRoots from DOM.describeNode')
        }
        return shadowRoots.some((root) => {
          const type = getField(root, 'shadowRootType')
          return type !== 'open' && type !== 'user-agent'
        })
      } finally {
        await this.#send('Runtime.releaseObject', { objectId }, frame.session).catch(
          () => undefined,
        )
      }
    }
    try {
      return await run(false)
    } catch (error: unknown) {
      if (!isStaleContextError(error)) throw error
      this.#evictWorld(frame.session, frame.id)
      return run(true)
    }
  }

  /** Verifies that `point` in `parent`'s viewport hits the `<iframe>` owner unblocked and unclipped. */
  async hitCheckOwner(
    parent: Frame,
    childId: string,
    point: Point,
  ): Promise<OwnerHitResult | null> {
    const owner = await this.#callOnOwner(parent, childId, checkOwnerHit.toString(), [
      point.x,
      point.y,
    ])
    return owner && isOwnerHitResult(owner.value) ? owner.value : null
  }

  /** Scrolls ONLY `parent`'s local overflow ancestors and `parent`'s window by exact delta to reveal `point`. */
  async scrollOwnerToPoint(parent: Frame, childId: string, point: Point): Promise<boolean> {
    const owner = await this.#callOnOwner(
      parent,
      childId,
      scrollOwnerToPointFn.toString(),
      [point.x, point.y],
      'acts',
    )
    return owner?.value === true
  }

  /** Maps a point from `frame`'s local viewport into top-level page viewport CSS pixels. */
  async mapPointToPage(frame: Frame, point: Point): Promise<Point | null> {
    const boxes = await this.#collectBoxesToPage(frame)
    if (!boxes) return null
    let current = point
    for (const box of boxes) current = mapPointInBox(box, current)
    return current
  }

  /** Maps a local bounding box in `frame` into top-level page viewport CSS pixels. */
  async mapBoxToPage(frame: Frame, rect: Box): Promise<Box | null> {
    const boxes = await this.#collectBoxesToPage(frame)
    if (!boxes) return null
    const corners: Point[] = [
      { x: rect.left, y: rect.top },
      { x: rect.left + rect.width, y: rect.top },
      { x: rect.left + rect.width, y: rect.top + rect.height },
      { x: rect.left, y: rect.top + rect.height },
    ]
    const mapped = corners.map((corner) => {
      let current = corner
      for (const box of boxes) current = mapPointInBox(box, current)
      return current
    })
    const xs = mapped.map((p) => p.x)
    const ys = mapped.map((p) => p.y)
    const minX = Math.min(...xs)
    const maxX = Math.max(...xs)
    const minY = Math.min(...ys)
    const maxY = Math.max(...ys)
    return { left: minX, top: minY, width: maxX - minX, height: maxY - minY }
  }

  /** Where the frame begins inside the page; null while it cannot be seen. */
  async placeOf(frame: Frame): Promise<Point | null> {
    return this.mapPointToPage(frame, { x: 0, y: 0 })
  }

  /** Where a point of that frame is in the whole page. */
  async inPage(frame: Frame, point: Point | null): Promise<Point | null> {
    if (!point || !frame.parent) return point
    await sleep(SCROLL_PAUSE)
    return this.mapPointToPage(frame, point)
  }

  /**
   * Walks ancestor hops using `DOM.getBoxModel` (with `DOM.getContentQuads` fallback) and jumping
   * straight to `parent`'s session root whenever quads succeed so same-session hops are never
   * double-counted and CSS transforms on nested same-origin or OOPIF iframes are preserved.
   */
  async #collectBoxesToPage(frame: Frame): Promise<FrameBox[] | null> {
    const boxes: FrameBox[] = []
    for (let inner = frame; inner.parent;) {
      const box = await this.frameBoxIn(inner.parent, inner.id, true)
      if (!box) return null
      boxes.push(box)
      inner = box.inSessionRoot ? sessionRootOf(inner.parent) : inner.parent
    }
    return boxes
  }

  async #callOnOwner(
    parent: Frame,
    childId: string,
    functionDeclaration: string,
    args: unknown[] = [],
    effect: Effect = 'reads',
  ): Promise<{ backendNodeId: number; value: unknown } | null> {
    const { session } = parent
    const run = async (
      forceFresh: boolean,
    ): Promise<{ backendNodeId: number; value: unknown } | null> => {
      const world = await this.#worldOf(parent, { forceFresh })
      const ownerRaw = await this.#send('DOM.getFrameOwner', { frameId: childId }, session)
      const backendNodeId = getField(ownerRaw, 'backendNodeId')
      if (typeof backendNodeId !== 'number') return null
      const resolvedRaw = await this.#send(
        'DOM.resolveNode',
        { backendNodeId, executionContextId: world.contextId },
        session,
      )
      const objectId = getField(getField(resolvedRaw, 'object'), 'objectId')
      if (typeof objectId !== 'string' || objectId === '') return null
      try {
        const calledRaw = await this.#send(
          'Runtime.callFunctionOn',
          {
            objectId,
            functionDeclaration,
            ...(args.length > 0 ? { arguments: args.map((value) => ({ value })) } : {}),
            returnByValue: true,
          },
          session,
          effect,
        )
        const callErr = evaluateError(calledRaw)
        if (callErr !== null) throw callErr
        return { backendNodeId, value: getField(getField(calledRaw, 'result'), 'value') }
      } finally {
        await this.#send('Runtime.releaseObject', { objectId }, session).catch(() => undefined)
      }
    }
    try {
      return await run(false)
    } catch (error: unknown) {
      if (!isStaleContextError(error)) throw error
      this.#evictWorld(parent.session, parent.id)
      return run(true)
    }
  }

  async #isAllowedForCall(frame: Frame): Promise<boolean> {
    if (frame.parent !== null && isBlankOrSrcdocUrl(frame.url)) {
      if (this.classifyChain(frame.parent).action !== 'allow') return false
      const owner = await this.ownerInfoIn(frame.parent, frame.id).catch(() => null)
      if (!owner) return false
      return (
        this.classifyChain(frame, { src: owner.src, sandboxed: owner.sandboxed }).action === 'allow'
      )
    }
    return this.classifyChain(frame).action === 'allow'
  }

  async #listed(session: string | undefined): Promise<Listed[]> {
    const raw = await this.#send('Page.getFrameTree', {}, session)
    const frameTree = parseFrameTree(getField(raw, 'frameTree'))
    if (!frameTree) return []
    const flat = ({ frame, childFrames = [] }: FrameTree): Listed[] => [
      { ...frame, session },
      ...childFrames.flatMap(flat),
    ]
    return flat(frameTree)
  }

  #evictWorld(session: string | undefined, frameId: string): void {
    const key = worldKey(session, frameId)
    this.#worlds.delete(key)
    this.#pendingWorlds.delete(key)
    this.#pendingTokens.delete(key)
  }

  #evictSession(session: string | undefined): void {
    const prefix = sessionPrefix(session)
    for (const key of this.#worlds.keys()) {
      if (key.startsWith(prefix)) this.#worlds.delete(key)
    }
    for (const key of this.#pendingWorlds.keys()) {
      if (key.startsWith(prefix)) {
        this.#pendingWorlds.delete(key)
        this.#pendingTokens.delete(key)
      }
    }
  }

  #enforcePolicy(
    frame: Pick<Frame, 'id' | 'session'>,
    {
      expectedOrigin,
      expectedLoaderId,
    }: {
      expectedOrigin?: string
      expectedLoaderId?: string
    },
  ): void {
    const known = this.#knownFrames.get(frame.id)
    if (!known || known.session !== frame.session) {
      throw new Error(`Frame policy blocked isolated world in unknown frame ${frame.id}`)
    }
    if (expectedLoaderId !== undefined && known.loaderId !== expectedLoaderId) {
      throw new Error(`Frame policy blocked stale loaderId in ${frame.id}`)
    }
    for (let current: Frame | null = known; current !== null; current = current.parent) {
      if (isInternalNonWebUrl(current.url) || isCaptchaUrl(current.url)) {
        throw new Error(`Frame policy blocked isolated world in ${frame.id}`)
      }
    }
    const policy = this.classifyChain(known)
    if (policy.action === 'captcha') {
      throw new Error(`Frame policy blocked isolated world in ${frame.id}`)
    }
    if (policy.action !== 'allow') {
      throw new Error(`Frame policy blocked isolated world in ${frame.id}`)
    }
    if (expectedOrigin !== undefined) {
      if (policy.effectiveOrigin !== expectedOrigin) {
        throw new Error(`Frame policy blocked origin mismatch in ${frame.id}`)
      }
    }
  }

  /** A cached world of our own in that frame, gated by `frame-policy.ts` before lookup or creation. */
  async #worldOf(
    frame: Pick<Frame, 'id' | 'session'>,
    {
      expectedOrigin,
      expectedLoaderId,
      forceFresh = false,
    }: {
      expectedOrigin?: string
      expectedLoaderId?: string
      forceFresh?: boolean
    } = {},
  ): Promise<CachedWorld> {
    this.#enforcePolicy(frame, { expectedOrigin, expectedLoaderId })
    const key = worldKey(frame.session, frame.id)
    if (forceFresh) {
      this.#evictWorld(frame.session, frame.id)
    } else {
      const cached = this.#worlds.get(key)
      if (cached) return cached
      const pending = this.#pendingWorlds.get(key)
      if (pending) return pending
    }
    const token = ++this.#worldEpoch
    const create = (async (): Promise<CachedWorld> => {
      const raw = await this.#send(
        'Page.createIsolatedWorld',
        { frameId: frame.id, worldName: 'fresta' },
        frame.session,
      )
      const executionContextId = getField(raw, 'executionContextId')
      if (typeof executionContextId !== 'number') {
        throw new Error(`Missing executionContextId from Page.createIsolatedWorld in ${frame.id}`)
      }
      const entry: CachedWorld = { contextId: executionContextId, installed: false }
      if (this.#pendingTokens.get(key) === token) {
        this.#worlds.set(key, entry)
      }
      return entry
    })().finally(() => {
      if (this.#pendingTokens.get(key) === token) {
        this.#pendingWorlds.delete(key)
        this.#pendingTokens.delete(key)
      }
    })
    this.#pendingTokens.set(key, token)
    this.#pendingWorlds.set(key, create)
    return create
  }
}

/** Runs in the parent frame on the `<iframe>` owner element to measure its content box. */
function measureContentBox(this: Element): MeasuredContentBox | null {
  const { x, y, width, height } = this.getBoundingClientRect()
  const style = getComputedStyle(this)
  const opacity = Number.parseFloat(style.opacity || '1')
  if (
    width <= 2 ||
    height <= 2 ||
    style.display === 'none' ||
    style.visibility === 'hidden' ||
    style.visibility === 'collapse' ||
    (Number.isFinite(opacity) && opacity <= 0.05)
  ) {
    return null
  }
  const borderLeft = Number.parseFloat(style.borderLeftWidth) || 0
  const borderRight = Number.parseFloat(style.borderRightWidth) || 0
  const borderTop = Number.parseFloat(style.borderTopWidth) || 0
  const borderBottom = Number.parseFloat(style.borderBottomWidth) || 0
  const paddingLeft = Number.parseFloat(style.paddingLeft) || 0
  const paddingRight = Number.parseFloat(style.paddingRight) || 0
  const paddingTop = Number.parseFloat(style.paddingTop) || 0
  const paddingBottom = Number.parseFloat(style.paddingBottom) || 0
  const clientW = typeof this.clientWidth === 'number' ? this.clientWidth : 0
  const clientH = typeof this.clientHeight === 'number' ? this.clientHeight : 0
  const contentWidth =
    clientW > 0
      ? Math.max(0, clientW - paddingLeft - paddingRight)
      : Math.max(0, width - borderLeft - borderRight - paddingLeft - paddingRight)
  const contentHeight =
    clientH > 0
      ? Math.max(0, clientH - paddingTop - paddingBottom)
      : Math.max(0, height - borderTop - borderBottom - paddingTop - paddingBottom)
  const rawOffsetW: unknown = Reflect.get(this, 'offsetWidth')
  const rawOffsetH: unknown = Reflect.get(this, 'offsetHeight')
  const offsetW = typeof rawOffsetW === 'number' && Number.isFinite(rawOffsetW) ? rawOffsetW : 0
  const offsetH = typeof rawOffsetH === 'number' && Number.isFinite(rawOffsetH) ? rawOffsetH : 0
  const scaleX = offsetW > 0 ? width / offsetW : 1
  const scaleY = offsetH > 0 ? height / offsetH : 1
  const view = this.ownerDocument.defaultView
  const viewportWidth =
    view &&
    typeof view.innerWidth === 'number' &&
    Number.isFinite(view.innerWidth) &&
    view.innerWidth > 0
      ? view.innerWidth
      : undefined
  const viewportHeight =
    view &&
    typeof view.innerHeight === 'number' &&
    Number.isFinite(view.innerHeight) &&
    view.innerHeight > 0
      ? view.innerHeight
      : undefined
  return {
    x: x + (borderLeft + paddingLeft) * scaleX,
    y: y + (borderTop + paddingTop) * scaleY,
    contentWidth,
    contentHeight,
    renderedWidth: contentWidth * scaleX,
    renderedHeight: contentHeight * scaleY,
    ...(viewportWidth !== undefined ? { viewportWidth } : {}),
    ...(viewportHeight !== undefined ? { viewportHeight } : {}),
  }
}

/** Runs in the parent frame on the `<iframe>` owner to inspect visibility & security signals. */
export function inspectOwner(this: Element): OwnerInfo {
  const MAX_HOPS = 64
  const isEl = (value: unknown): value is Element =>
    typeof value === 'object' && value !== null && 'nodeType' in value && value.nodeType === 1
  const parentOf = (el: Element): Element | null => {
    if (el.parentElement) return el.parentElement
    const root = el.getRootNode()
    if (root.nodeType === 11 && 'host' in root) {
      const host: unknown = Reflect.get(root, 'host')
      return isEl(host) ? host : null
    }
    return null
  }
  const overflowAxes = (style: CSSStyleDeclaration): { x: string; y: string } => {
    const raw = (style.overflow || 'visible').trim().split(/\s+/)
    return {
      x: style.overflowX || raw[0] || 'visible',
      y: style.overflowY || raw[1] || raw[0] || 'visible',
    }
  }
  const safeMatches = (el: Element, selector: string): boolean => {
    try {
      return el.matches(selector)
    } catch {
      return false
    }
  }
  const isHardClip = (v: string): boolean => v === 'hidden' || v === 'clip'
  const isScrollClip = (v: string): boolean => v === 'auto' || v === 'scroll'

  const rect = this.getBoundingClientRect()
  const selfStyle = getComputedStyle(this)
  const width = Number.isFinite(rect.width) ? rect.width : 0
  const height = Number.isFinite(rect.height) ? rect.height : 0
  const rawSrc: unknown = Reflect.get(this, 'src')
  const src =
    typeof rawSrc === 'string' && rawSrc !== '' ? rawSrc : (this.getAttribute('src') ?? '')
  const sandboxAttr = this.getAttribute('sandbox')
  const sandboxed =
    sandboxAttr !== null &&
    !sandboxAttr.trim().toLowerCase().split(/\s+/).includes('allow-same-origin')

  const ownerDoc = this.ownerDocument
  const docEl = ownerDoc.documentElement
  const selfPos = selfStyle.position || 'static'

  const checkSelf = (target: Element) => {
    let displayHidden = false
    let opacityHidden = false
    let inertOrHidden = false
    let clippedOut = false
    let inModal = false
    let effectiveOpacity = 1
    let containingMode: 'normal' | 'positioned' | 'fixed' =
      selfPos === 'fixed' ? 'fixed' : selfPos === 'absolute' ? 'positioned' : 'normal'
    let current: Element | null = target
    for (let hops = 0; current && hops <= MAX_HOPS; hops++) {
      const style = current === target ? selfStyle : getComputedStyle(current)
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.visibility === 'collapse'
      ) {
        displayHidden = true
      }
      const opacity = Number.parseFloat(style.opacity || '1')
      if (Number.isFinite(opacity)) {
        effectiveOpacity *= Math.max(0, Math.min(1, opacity))
        if (effectiveOpacity <= 0.05) opacityHidden = true
      }
      if (current.hasAttribute('inert')) {
        inertOrHidden = true
      }
      if (current !== target) {
        const role = current.getAttribute('role')
        if (
          (current.localName === 'dialog' && safeMatches(current, ':modal')) ||
          (current.getAttribute('aria-modal') === 'true' &&
            (role === 'dialog' || role === 'alertdialog' || current.localName === 'dialog'))
        ) {
          inModal = true
        }
        if (current !== docEl && style.display !== 'contents') {
          const pos = style.position || 'static'
          const hasFixedCb =
            (Boolean(style.transform) && style.transform !== 'none') ||
            (Boolean(style.filter) && style.filter !== 'none') ||
            (Boolean(style.perspective) && style.perspective !== 'none') ||
            /\b(paint|layout|strict|content)\b/.test(style.contain || 'none')
          const skippedByPosition =
            (containingMode === 'fixed' && !hasFixedCb) ||
            (containingMode === 'positioned' && pos === 'static' && !hasFixedCb)
          if (!skippedByPosition) {
            const { x: ox, y: oy } = overflowAxes(style)
            const hasPaint = /\b(paint|strict|content)\b/.test(style.contain || 'none')
            const isDocBody =
              current === ownerDoc.body ||
              (current.localName === 'body' && parentOf(current) === docEl)
            let hardX = isHardClip(ox) || hasPaint
            let hardY = isHardClip(oy) || hasPaint
            let scrollX = isScrollClip(ox)
            let scrollY = isScrollClip(oy)
            if (isDocBody && !hasPaint) {
              const docOv = overflowAxes(getComputedStyle(docEl))
              if (docOv.x === 'visible' && docOv.y === 'visible') {
                hardX = false
                hardY = false
                scrollX = false
                scrollY = false
              }
            }
            if (hardX || hardY || scrollX || scrollY) {
              const ar = current.getBoundingClientRect()
              if ((hardX || scrollX) && ar.width <= 0) clippedOut = true
              if ((hardY || scrollY) && ar.height <= 0) clippedOut = true
              if (hardX && (rect.right <= ar.left || rect.left >= ar.right)) clippedOut = true
              if (hardY && (rect.bottom <= ar.top || rect.top >= ar.bottom)) clippedOut = true
            }
            containingMode =
              pos === 'fixed' ? 'fixed' : pos === 'absolute' ? 'positioned' : 'normal'
          }
        }
      }
      current = parentOf(current)
    }
    if (current !== null) {
      inertOrHidden = true
    }
    return { displayHidden, opacityHidden, inertOrHidden, clippedOut, inModal }
  }
  const { displayHidden, opacityHidden, inertOrHidden, clippedOut, inModal } = checkSelf(this)

  const clip = selfStyle.getPropertyValue('clip').replace(/\s+/g, '')
  const clipPath = selfStyle.clipPath.replace(/\s+/g, '').toLowerCase()
  const cssClipped =
    clip === 'rect(0px,0px,0px,0px)' ||
    clip === 'rect(0,0,0,0)' ||
    clipPath.startsWith('inset(50%') ||
    clipPath.startsWith('inset(100%')
  const view = ownerDoc.defaultView
  const scrollX = view?.scrollX ?? 0
  const scrollY = view?.scrollY ?? 0
  const docRight = selfPos === 'fixed' ? rect.right : rect.right + scrollX
  const docBottom = selfPos === 'fixed' ? rect.bottom : rect.bottom + scrollY
  const isOffscreenTracker = cssClipped || docRight <= 0 || docBottom <= 0

  const tooSmall = width < 24 || height < 24
  const visible =
    !displayHidden &&
    !opacityHidden &&
    !inertOrHidden &&
    !clippedOut &&
    !isOffscreenTracker &&
    !tooSmall

  return {
    visible,
    displayHidden,
    width,
    height,
    src,
    sandboxed,
    inModal,
    isOffscreenTracker,
    opacityHidden,
    inertOrHidden,
    clippedOut,
  }
}

/** Runs in the parent frame on the `<iframe>` owner to verify point hit-testing and anti-clickjacking. */
export function checkOwnerHit(this: Element, px: number, py: number): OwnerHitResult {
  const MAX_HOPS = 64
  const isEl = (value: unknown): value is Element =>
    typeof value === 'object' && value !== null && 'nodeType' in value && value.nodeType === 1
  const parentOf = (el: Element): Element | null => {
    if (el.parentElement) return el.parentElement
    const root = el.getRootNode()
    if (root.nodeType === 11 && 'host' in root) {
      const host: unknown = Reflect.get(root, 'host')
      return isEl(host) ? host : null
    }
    return null
  }
  const clean = (text: string | null | undefined): string =>
    (text ?? '').replace(/\0/g, '').replace(/\s+/g, ' ').trim()
  /** As in the page tools: `GivenPasswords.hide` cuts what is marked. */
  const short = (text: string): string =>
    text.length > 120 ? `\uFDD0${text.slice(0, 20_000).replace(/[\uFDD0\uFDD1]/g, '')}\uFDD1` : text
  const overflowAxes = (style: CSSStyleDeclaration): { x: string; y: string } => {
    const raw = (style.overflow || 'visible').trim().split(/\s+/)
    return {
      x: style.overflowX || raw[0] || 'visible',
      y: style.overflowY || raw[1] || raw[0] || 'visible',
    }
  }
  const isClip = (v: string): boolean =>
    v === 'hidden' || v === 'clip' || v === 'auto' || v === 'scroll'

  const ownerDoc = this.ownerDocument
  const docEl = ownerDoc.documentElement
  const selfStyle = getComputedStyle(this)
  const selfPos = selfStyle.position || 'static'
  let containingMode: 'normal' | 'positioned' | 'fixed' =
    selfPos === 'fixed' ? 'fixed' : selfPos === 'absolute' ? 'positioned' : 'normal'

  const walkAncestors = (target: Element): OwnerHitResult | null => {
    let current: Element | null = target
    let effectiveOpacity = 1
    for (let hops = 0; current && hops <= MAX_HOPS; hops++) {
      const style = current === target ? selfStyle : getComputedStyle(current)
      const opacity = Number.parseFloat(style.opacity || '1')
      if (Number.isFinite(opacity)) {
        effectiveOpacity *= Math.max(0, Math.min(1, opacity))
      }
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.visibility === 'collapse' ||
        effectiveOpacity <= 0.05 ||
        current.hasAttribute('inert')
      ) {
        return { ok: false, hidden: true, coveredBy: 'hidden frame' }
      }
      if (current !== target && current !== docEl && style.display !== 'contents') {
        const pos = style.position || 'static'
        const hasFixedCb =
          (Boolean(style.transform) && style.transform !== 'none') ||
          (Boolean(style.filter) && style.filter !== 'none') ||
          (Boolean(style.perspective) && style.perspective !== 'none') ||
          /\b(paint|layout|strict|content)\b/.test(style.contain || 'none')
        const skippedByPosition =
          (containingMode === 'fixed' && !hasFixedCb) ||
          (containingMode === 'positioned' && pos === 'static' && !hasFixedCb)
        if (!skippedByPosition) {
          const { x: ox, y: oy } = overflowAxes(style)
          const hasPaint = /\b(paint|strict|content)\b/.test(style.contain || 'none')
          const isDocBody =
            current === ownerDoc.body ||
            (current.localName === 'body' && parentOf(current) === docEl)
          let clipX = isClip(ox) || hasPaint
          let clipY = isClip(oy) || hasPaint
          if (isDocBody && !hasPaint) {
            const docOv = overflowAxes(getComputedStyle(docEl))
            if (docOv.x === 'visible' && docOv.y === 'visible') {
              clipX = false
              clipY = false
            }
          }
          if (clipX || clipY) {
            const ar = current.getBoundingClientRect()
            if (clipX && (ar.width <= 0 || px < ar.left || px > ar.right)) {
              return { ok: false, hidden: false, coveredBy: 'clipped container' }
            }
            if (clipY && (ar.height <= 0 || py < ar.top || py > ar.bottom)) {
              return { ok: false, hidden: false, coveredBy: 'clipped container' }
            }
          }
          containingMode = pos === 'fixed' ? 'fixed' : pos === 'absolute' ? 'positioned' : 'normal'
        }
      }
      current = parentOf(current)
    }
    if (current !== null) {
      return { ok: false, hidden: true, coveredBy: 'hidden frame' }
    }
    return null
  }
  const blocked = walkAncestors(this)
  if (blocked) return blocked

  const view = ownerDoc.defaultView
  if (!view || px < 0 || py < 0 || px > view.innerWidth || py > view.innerHeight) {
    return { ok: false, hidden: false, coveredBy: 'outside viewport' }
  }

  let hit = ownerDoc.elementFromPoint(px, py)
  while (hit && hit !== this && hit.shadowRoot) {
    const deeper = hit.shadowRoot.elementFromPoint(px, py)
    if (!deeper || deeper === hit) break
    hit = deeper
  }
  if (hit === this) return { ok: true, hidden: false, coveredBy: null }
  return {
    ok: false,
    hidden: false,
    coveredBy: hit ? short(`${hit.localName} "${clean(hit.textContent)}"`) : 'nothing',
  }
}

/** Scrolls ONLY local overflow ancestors and `parent`'s window by exact delta to bring `(px, py)` into view. */
function scrollOwnerToPointFn(this: Element, px: number, py: number): boolean {
  const MAX_HOPS = 64
  const isEl = (value: unknown): value is Element =>
    typeof value === 'object' && value !== null && 'nodeType' in value && value.nodeType === 1
  const parentOf = (el: Element): Element | null => {
    if (el.parentElement) return el.parentElement
    const root = el.getRootNode()
    if (root.nodeType === 11 && 'host' in root) {
      const host: unknown = Reflect.get(root, 'host')
      return isEl(host) ? host : null
    }
    return null
  }
  const overflowAxes = (style: CSSStyleDeclaration): { x: string; y: string } => {
    const raw = (style.overflow || 'visible').trim().split(/\s+/)
    return {
      x: style.overflowX || raw[0] || 'visible',
      y: style.overflowY || raw[1] || raw[0] || 'visible',
    }
  }
  const isScrollable = (v: string): boolean => v === 'auto' || v === 'scroll'

  const ownerDoc = this.ownerDocument
  const docEl = ownerDoc.documentElement
  const selfPos = getComputedStyle(this).position || 'static'
  let inFixed = selfPos === 'fixed'
  let tx = px
  let ty = py
  let scrolled = false

  if (!inFixed) {
    let ancestor = parentOf(this)
    for (
      let hops = 0;
      ancestor && ancestor !== docEl && ancestor !== ownerDoc.body && hops < MAX_HOPS;
      hops++
    ) {
      const style = getComputedStyle(ancestor)
      const { x: ox, y: oy } = overflowAxes(style)
      const scrollX = isScrollable(ox)
      const scrollY = isScrollable(oy)
      if (scrollX || scrollY) {
        const ar = ancestor.getBoundingClientRect()
        let dx = 0
        let dy = 0
        if (scrollY && ar.height > 0) {
          const my = Math.min(40, ar.height / 4)
          if (ty < ar.top + my || ty > ar.bottom - my) {
            dy = ty - (ar.top + ar.height / 2)
          }
        }
        if (scrollX && ar.width > 0) {
          const mx = Math.min(40, ar.width / 4)
          if (tx < ar.left + mx || tx > ar.right - mx) {
            dx = tx - (ar.left + ar.width / 2)
          }
        }
        if (dx !== 0 || dy !== 0) {
          const beforeX = ancestor.scrollLeft
          const beforeY = ancestor.scrollTop
          const scrollByFn: unknown = Reflect.get(ancestor, 'scrollBy')
          if (typeof scrollByFn === 'function') {
            Reflect.apply(scrollByFn, ancestor, [{ left: dx, top: dy, behavior: 'instant' }])
          } else {
            ancestor.scrollLeft += dx
            ancestor.scrollTop += dy
          }
          const actualX = ancestor.scrollLeft - beforeX
          const actualY = ancestor.scrollTop - beforeY
          if (actualX !== 0) {
            tx -= actualX
            scrolled = true
          }
          if (actualY !== 0) {
            ty -= actualY
            scrolled = true
          }
        }
      }
      if (style.position === 'fixed') {
        inFixed = true
        break
      }
      ancestor = parentOf(ancestor)
    }
  }

  if (inFixed) return scrolled
  const view = ownerDoc.defaultView
  if (view && typeof view.scrollBy === 'function') {
    const vw = view.innerWidth
    const vh = view.innerHeight
    const mx = Math.min(80, vw / 4)
    const my = Math.min(80, vh / 4)
    const dx = tx < mx || tx > vw - mx ? tx - vw / 2 : 0
    const dy = ty < my || ty > vh - my ? ty - vh / 2 : 0
    if (dx !== 0 || dy !== 0) {
      const beforeX = view.scrollX
      const beforeY = view.scrollY
      view.scrollBy({ left: dx, top: dy, behavior: 'instant' })
      if (view.scrollX !== beforeX || view.scrollY !== beforeY) scrolled = true
    }
  }
  return scrolled
}
