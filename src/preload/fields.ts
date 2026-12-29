/** Finding the fields of a sign-in, for whatever runs beside a page. */

export const LOGIN_PAGE = /log-?in|sign-?in|auth|account|session|entrar|acess/i
/** "Show password" turns the field into plain text: it is still the password. */
const passwords = new WeakSet<HTMLInputElement>()

export const isInput = (target: unknown): target is HTMLInputElement =>
  target instanceof HTMLInputElement
const isVisible = (element: Element): boolean => element.getClientRects().length > 0

export function inputs(root: Document | ShadowRoot = document): HTMLInputElement[] {
  return [...root.querySelectorAll('*')].flatMap((element) => [
    ...(isInput(element) && isVisible(element) ? [element] : []),
    ...(element.shadowRoot ? inputs(element.shadowRoot) : []),
  ])
}
export const isPassword = (input: HTMLInputElement): boolean =>
  input.type === 'password' || passwords.has(input)
/** Where a username, an email or a code goes. */
export const isText = (input: HTMLInputElement): boolean =>
  !isPassword(input) && ['text', 'email', 'tel', 'number'].includes(input.type)

window.addEventListener(
  'input',
  (event) => {
    const [target] = event.composedPath()
    if (isInput(target) && target.type === 'password') passwords.add(target)
  },
  true,
)
