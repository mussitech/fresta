import type { Point } from './cursor-script.ts'
import type { ActionContext, Box, ToggleState } from './page-script.ts'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const MAX_PNG_DIMENSION = 0x7fff_ffff

export interface Size {
  width: number
  height: number
}

export interface ScreenshotGeometry {
  viewport: Size
  image: Size | null
  scroll: Point
  fullPage: boolean
}

export interface Screenshot extends ScreenshotGeometry {
  png: Buffer
  mime: 'image/png'
  /** A frame is left blank, as no password could be hidden inside it. */
  isPartlyBlank: boolean
}

export type DropPosition = 'before' | 'after' | 'center'

export type DropAxis = 'vertical' | 'horizontal'

export type FeedbackAction = 'click' | 'type' | 'type-submit' | 'drag'

export interface ClickResult {
  label: string
  toggle?: {
    before: ToggleState
    after: ToggleState | null
  }
  feedback?: string[]
}

export interface TypeResult {
  label: string
  feedback?: string[]
  valueMismatch?: { actualLength: number; expectedLength: number } | 'missing'
}

export interface DragResult {
  fromLabel: string
  toLabel: string
  position: DropPosition
  feedback?: string[]
}

/** Reads width and height from a PNG IHDR header, or null if the buffer is not a valid PNG. */
export function pngDimensions(png: Buffer): Size | null {
  if (png.length < 24) return null
  if (!png.subarray(0, 8).equals(PNG_SIGNATURE)) return null
  if (png.readUInt32BE(8) !== 13) return null
  if (png.toString('ascii', 12, 16) !== 'IHDR') return null
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  if (width === 0 || height === 0 || width > MAX_PNG_DIMENSION || height > MAX_PNG_DIMENSION) {
    return null
  }
  return { width, height }
}

/** One-line coordinate summary so agents map screenshots cleanly to CSS viewport `click_at`. */
export function formatScreenshotGeometry({
  viewport,
  image,
  scroll,
  fullPage,
}: ScreenshotGeometry): string {
  const hasViewport =
    Number.isFinite(viewport.width) &&
    Number.isFinite(viewport.height) &&
    viewport.width > 0 &&
    viewport.height > 0
  const clickAtHint = hasViewport
    ? ` Pass CSS viewport coordinates (0..${viewport.width}, 0..${viewport.height}) to click_at.`
    : ''
  if (fullPage) {
    const prefix = image ? `Full page image: ${image.width}x${image.height} px` : 'Full page'
    return `${prefix}; current viewport: ${viewport.width}x${viewport.height} CSS px at scroll (${scroll.x}, ${scroll.y}).${clickAtHint}`
  }
  const details = image
    ? `image: ${image.width}x${image.height} px, scroll: ${scroll.x}, ${scroll.y}`
    : `scroll: ${scroll.x}, ${scroll.y}`
  return `Viewport: ${viewport.width}x${viewport.height} CSS px (${details}).${clickAtHint}`
}

/** Computes the drop coordinate on `toBox` along the chosen or dominant drag axis. */
export function dropPointFor(
  from: Point,
  toBox: Box,
  position: DropPosition,
  axis?: DropAxis,
): Point {
  const toCenterX = toBox.left + toBox.width / 2
  const toCenterY = toBox.top + toBox.height / 2
  if (position === 'center') return { x: toCenterX, y: toCenterY }
  const factor = position === 'before' ? 0.18 : 0.82
  const resolvedAxis: DropAxis =
    axis ??
    (Math.abs(toCenterY - from.y) >= Math.abs(toCenterX - from.x) ? 'vertical' : 'horizontal')
  if (resolvedAxis === 'vertical') {
    return { x: toCenterX, y: toBox.top + toBox.height * factor }
  }
  return { x: toBox.left + toBox.width * factor, y: toCenterY }
}

function formatListboxOptions(options: readonly string[]): string {
  const overflowMarker = options.find((opt) => /^\(\+\d+ more\)$/.test(opt))
  const items = options.filter((opt) => opt !== overflowMarker)
  const shown = items
    .slice(0, 5)
    .map((option) => `"${option}"`)
    .join(', ')
  const extra = overflowMarker ?? (items.length > 5 ? `(+${items.length - 5} more)` : undefined)
  return extra !== undefined ? `${shown} ${extra}` : shown
}

/** Summarizes new alerts, stuck modals after submit, and open combobox options after an action. */
export function formatActionFeedback(
  before: ActionContext | null,
  after: ActionContext | null,
  action: FeedbackAction,
  options?: { navigated?: boolean },
): string[] {
  if (!after) return []
  const lines: string[] = []
  const beforeAlerts = new Set(before?.alerts ?? [])
  const newAlerts = after.alerts.filter((alert) => !beforeAlerts.has(alert)).slice(0, 3)
  const newAlertSet = new Set(newAlerts)
  for (const alert of newAlerts) {
    lines.push(`Error appeared: "${alert}"`)
  }

  const navigated =
    options?.navigated ??
    (before?.url !== undefined &&
      after.url !== undefined &&
      before.url !== '' &&
      after.url !== '' &&
      before.url !== after.url)
  const isModalSubmit =
    before !== null &&
    before.inModal &&
    ((action === 'click' && before.isSubmitAction) ||
      (action === 'type-submit' && !before.isCombobox))
  if (isModalSubmit && after.modalTitle !== null && !navigated) {
    if (before.modalTitle !== null && after.modalTitle !== before.modalTitle) {
      lines.push(`Modal "${after.modalTitle}" opened.`)
    } else {
      const existing = after.alerts[0]
      const extra = existing !== undefined && !newAlertSet.has(existing) ? ` (${existing})` : ''
      lines.push(`Modal "${after.modalTitle}" is still open.${extra}`)
    }
  }

  const prevOptions = before?.listboxOptions ?? []
  const optionsChanged =
    after.listboxOptions.length !== prevOptions.length ||
    after.listboxOptions.some((option, index) => prevOptions[index] !== option)
  if (
    after.listboxOptions.length > 0 &&
    ((action === 'type' && (before?.isCombobox === true || after.isCombobox)) ||
      (action === 'click' && optionsChanged))
  ) {
    lines.push(
      `Dropdown open (${formatListboxOptions(after.listboxOptions)}) — call read_page and click an option.`,
    )
  }

  return lines
}

const withFeedback = (base: string, feedback?: string[]): string =>
  feedback && feedback.length > 0 ? [base, ...feedback].join('\n') : base

/** Formats the result of `click(ref)`, warning when a toggleable control stayed unchanged. */
export function formatClickResult({ label, toggle, feedback }: ClickResult): string {
  let base = `Clicked "${label}"`
  if (toggle) {
    const { before, after } = toggle
    if (
      after !== null &&
      !(before.kind === 'radio' && before.checked && after.checked) &&
      after.checked === before.checked
    ) {
      base = `Clicked "${label}", but its state did not change (still ${after.checked ? 'checked' : 'unchecked'}).`
    }
  }
  return withFeedback(base, feedback)
}

/** Formats the result of `type_text(ref, ...)`, preserving the `Typed in "..."` prefix. */
export function formatTypeResult({ label, feedback, valueMismatch }: TypeResult): string {
  let mismatchLine: string | null = null
  if (valueMismatch === 'missing') {
    mismatchLine = 'The field does not show the typed text as typed: read the page.'
  } else if (valueMismatch) {
    const { actualLength, expectedLength } = valueMismatch
    mismatchLine =
      actualLength === expectedLength
        ? 'Field value differs from typed text.'
        : `Field value differs from typed text (got ${actualLength} chars, expected ${expectedLength}).`
  }
  const lines = [...(mismatchLine !== null ? [mismatchLine] : []), ...(feedback ?? [])]
  return withFeedback(`Typed in "${label}"`, lines)
}

/** Formats the result of `drag(...)`, reporting the drop relation and any new alert. */
export function formatDragResult({ fromLabel, toLabel, position, feedback }: DragResult): string {
  const relation = position === 'center' ? 'to' : position
  return withFeedback(`Dragged "${fromLabel}" ${relation} "${toLabel}"`, feedback)
}
