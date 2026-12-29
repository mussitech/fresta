import { ipcRenderer } from 'electron'
import { inputs, isInput, isPassword, LOGIN_PAGE } from './fields.ts'
import { offerLogins } from './fill.ts'

/** Runs beside every page, out of its reach, and only notices sign-ins typed by a real person. */

const SENDS = 'button,input[type="submit"],[role="button"]'
const asksPassword = (): boolean => inputs().some(isPassword)

/** What was typed, or null when it is not a sign-in, such as a change of password. */
function readLogin(): { username: string; password: string } | null {
  const shown = inputs()
  const typed = shown.filter((input) => isPassword(input) && input.value !== '')
  const [first] = typed
  if (typed.some((input) => input.value !== first?.value)) return null
  const names = shown.filter(
    (input) => !isPassword(input) && ['text', 'email', 'tel'].includes(input.type) && input.value,
  )
  const before = first && names.filter((input) => shown.indexOf(input) < shown.indexOf(first))
  const username = before ? before.at(-1) : names.find((input) => input.type === 'email')
  if (!first && !(username && LOGIN_PAGE.test(location.pathname + document.title))) return null
  return { username: username?.value ?? '', password: first?.value ?? '' }
}

let watch = 0
function report(): void {
  const login = readLogin()
  if (!login) return
  ipcRenderer.send('page-login', login)
  window.clearInterval(watch)
  const start = Date.now()
  watch = window.setInterval(() => {
    const waited = Date.now() - start
    // A site that asks for the password in its next step needs a moment to do so.
    const passed = waited > (login.password === '' ? 2500 : 600) && !asksPassword()
    if (passed) ipcRenderer.send('page-login-passed')
    if (passed || waited > 15_000) window.clearInterval(watch)
  }, 300)
}

offerLogins()
window.addEventListener(
  'submit',
  (event) => {
    if (event.isTrusted) report()
  },
  true,
)
// Without a form there is no submit: a button or Enter does the same.
window.addEventListener(
  'click',
  (event) => {
    const [target] = event.composedPath()
    const button = target instanceof Element ? target.closest(SENDS) : null
    if (event.isTrusted && button && !button.closest('form')) report()
  },
  true,
)
window.addEventListener(
  'keydown',
  (event) => {
    const [target] = event.composedPath()
    if (event.isTrusted && event.key === 'Enter' && isInput(target) && !target.form) report()
  },
  true,
)
// The next page tells whether the site accepted: a refused sign-in asks for the password again.
window.addEventListener('load', () => {
  window.setTimeout(() => {
    if (!asksPassword()) ipcRenderer.send('page-login-passed')
  }, 800)
})
