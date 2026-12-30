/** Finding the fields of a sign-in, for whatever runs beside a page. */

/** What a site says the field is for, in the words of the HTML standard. */
export const isFor = (
  input: HTMLInputElement,
  use: 'username' | 'new-password' | 'one-time-code',
): boolean => input.autocomplete.split(' ').includes(use)

// Many sites say nothing: only then do names and addresses give a clue.
const LOGIN_PAGE = /log-?in|sign-?in|auth|account|session|entrar|acess/i
const USERNAME = /user|e-?mail|login/i
/** Whether it may hold who signs in, on whatever page it is. */
export const mayBeUsername = (input: HTMLInputElement): boolean =>
  input.type === 'email' || USERNAME.test(`${input.autocomplete} ${input.name} ${input.id}`)
/** Whether it asks who signs in, with no password beside it. */
export const asksUsername = (input: HTMLInputElement): boolean =>
  isFor(input, 'username') ||
  (mayBeUsername(input) && LOGIN_PAGE.test(location.pathname + document.title))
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

const EMAIL = /[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[a-z]{2,}/gi
/** The email a password step shows as text beside its field; empty unless there is just one. */
export function shownEmail(password: HTMLInputElement): string {
  const emails = new Set(password.form?.innerText.match(EMAIL))
  const [email] = emails
  return emails.size === 1 && email ? email : ''
}

/** Who is signing in, for a password that is asked for once that field is gone. */
let lastUsername = ''
export const givenUsername = (): string => lastUsername
export const noteUsername = (username: string): void => {
  lastUsername = username
}

window.addEventListener(
  'input',
  (event) => {
    const [target] = event.composedPath()
    if (!isInput(target)) return
    if (target.type === 'password') passwords.add(target)
    else if (
      event.isTrusted &&
      isText(target) &&
      (isFor(target, 'username') || mayBeUsername(target))
    )
      noteUsername(target.value)
  },
  true,
)
