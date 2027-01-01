import { INPUT_COUNT } from '../shared/input-count.ts'

/** Longer than a busy page may take to get a probe: the browser ends it itself before this. */
const HIDDEN_FOR = 15_000

/**
 * Counts what arrives in this frame, so that the browser knows whether it takes the input of an
 * agent. Listening since before the page's own scripts, nothing there can stop an event on its way.
 * Only the numbers are kept, never what was pressed.
 */
export function countInputs(): void {
  let presses = 0
  let releases = 0
  let hideFrom = 0
  let hideUntil = 0
  const countPress = (event: Event): void => {
    if (!event.isTrusted) return
    presses += 1
    // A probe has no press: what is let go after one is the person's, or the agent's own.
    hideUntil = 0
  }
  const countRelease = (event: Event): void => {
    if (!event.isTrusted) return
    releases += 1
    // While the browser asks whether this document takes input, the page is not told of the
    // release it asks with, which is never older than the question. Every other one reaches it.
    const isProbe =
      event.type === 'keyup'
        ? Reflect.get(event, 'key') === 'Unidentified'
        : event.type !== 'pointercancel'
    if (isProbe && event.timeStamp >= hideFrom && performance.now() < hideUntil) {
      event.stopImmediatePropagation()
    }
  }
  // `pointerdown` also reaches a disabled button; `mousedown` comes alone if a button is still held.
  for (const type of ['pointerdown', 'mousedown', 'keydown']) {
    window.addEventListener(type, countPress, true)
  }
  // A native drag ends the press with `pointercancel`.
  for (const type of ['pointerup', 'mouseup', 'keyup', 'pointercancel']) {
    window.addEventListener(type, countRelease, true)
  }
  // `document.open` takes every listener away, these too. A page cannot listen for a name it does
  // not know, so only this one answers it.
  const probe = `fresta-${Math.random().toString(36).slice(2)}`
  let probes = 0
  let isDeaf = false
  window.addEventListener(probe, () => {
    probes += 1
  })
  Reflect.set(globalThis, INPUT_COUNT, (hide?: boolean): [number, number] | null => {
    if (hide !== undefined) {
      hideFrom = performance.now()
      hideUntil = hide ? hideFrom + HIDDEN_FOR : 0
    }
    const before = probes
    window.dispatchEvent(new Event(probe))
    isDeaf ||= probes === before
    // The PDF viewer takes the input in a document of its own, where nothing counts.
    if (document.contentType === 'application/pdf') return null
    // What was counted before it went deaf still says that it takes input.
    return isDeaf && presses + releases === 0 ? null : [presses, releases]
  })
}
