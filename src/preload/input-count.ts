import { INPUT_COUNT } from '../shared/input-count.ts'

/**
 * Counts what arrives in this frame, so that the browser knows whether a press or a key of an agent
 * did. Listening since before the page's own scripts, nothing there can stop an event on its way.
 * Only the number is kept, never what was pressed.
 */
export function countInputs(): void {
  let received = 0
  const count = (event: Event): void => {
    if (event.isTrusted) received += 1
  }
  // `pointerdown` also reaches a disabled button; `mousedown` comes alone if a button is still held.
  for (const type of ['pointerdown', 'mousedown', 'keydown']) {
    window.addEventListener(type, count, true)
  }
  // `document.open` takes every listener away, these too. A page cannot listen for a name it does
  // not know, so only this one answers it.
  const probe = `fresta-${Math.random().toString(36).slice(2)}`
  let probes = 0
  let isDeaf = false
  window.addEventListener(probe, () => {
    probes += 1
  })
  Reflect.set(globalThis, INPUT_COUNT, (): number | null => {
    const before = probes
    window.dispatchEvent(new Event(probe))
    isDeaf ||= probes === before
    // The PDF viewer takes the input in a document of its own, where nothing counts.
    return isDeaf || document.contentType === 'application/pdf' ? null : received
  })
}
