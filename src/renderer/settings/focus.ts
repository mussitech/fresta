/** The one way the settings give the focus back when the control that had it leaves the screen. */

const SCREEN = '.settings > main:not([hidden])'

export const onScreen = (selector: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`${SCREEN} ${selector}`)

export function focusTitle(): void {
  const title = onScreen('h1')
  if (!title) return
  title.tabIndex = -1
  title.focus()
}

/**
 * Once `leaving` is gone, the focus goes to what `next` finds, or else to the screen's title. It does
 * nothing when the focus has gone somewhere by itself.
 */
export function focusAfter(
  leaving: Element,
  next: () => HTMLElement | null | undefined = () => null,
): void {
  const stop = (): void => {
    observer.disconnect()
    document.removeEventListener('focusin', stop)
  }
  const observer = new MutationObserver(() => {
    if (leaving.isConnected) return
    stop()
    if (document.activeElement !== document.body) return
    const target = next()
    if (target && !target.matches(':disabled')) target.focus()
    else focusTitle()
  })
  observer.observe(document.body, { childList: true, subtree: true })
  document.addEventListener('focusin', stop)
}

/** For a control that takes its row away: the same one of the next row, or else of the one before. */
export function focusAfterRemoving(control: HTMLElement, row: string, same: string): void {
  const rows = [...document.querySelectorAll<HTMLElement>(`${SCREEN} ${row}`)]
  const own = control.closest<HTMLElement>(row)
  const at = own ? rows.indexOf(own) : -1
  const near = [...rows.slice(at + 1), ...rows.slice(0, Math.max(at, 0)).toReversed()]
  focusAfter(control, () =>
    near
      .filter((one) => one.isConnected)
      .map((one) => one.querySelector<HTMLElement>(same))
      .find((one) => one !== null),
  )
}
