import { ipcRenderer } from 'electron'
import {
  asksUsername,
  givenUsername,
  inputs,
  isFor,
  isInput,
  isPassword,
  mayBeUsername,
  shownEmail,
} from './fields.ts'
import { offerLogins } from './fill.ts'
import { tellPermissionStates } from './permission-state.ts'

/** Runs beside every page, out of its reach, and notices sign-ins typed by a real person. */

const SENDS = 'button,input[type="submit"],[role="button"]'
const asksPassword = (): boolean => inputs().some(isPassword)

interface Login {
  username: string
  password: string
  /** Only who it is, in case the password is asked for in a next step. */
  isHint: boolean
}

/** A field out of sight in which the site keeps who is signing in, for password managers. */
const rememberedUsername = (): string =>
  [...document.querySelectorAll('input')].find(
    (input) => !isPassword(input) && isFor(input, 'username') && input.value !== '',
  )?.value ?? ''

/** What was typed, or null when it is not a sign-in, such as a change of password. */
function readLogin(): Login | null {
  const shown = inputs()
  const typed = shown.filter((input) => isPassword(input) && input.value !== '')
  const [first] = typed
  if (typed.some((input) => input.value !== first?.value)) return null
  const names = shown.filter(
    (input) => !isPassword(input) && ['text', 'email', 'tel'].includes(input.type) && input.value,
  )
  const declared = names.find((input) => isFor(input, 'username'))
  if (first) {
    const before = names.filter((input) => shown.indexOf(input) < shown.indexOf(first))
    const username =
      (declared ?? before.at(-1))?.value ??
      (rememberedUsername() || givenUsername() || shownEmail(first))
    return { username, password: first.value, isHint: false }
  }
  const username = declared ?? names.find(mayBeUsername)
  if (!username) return null
  // Without a password it has to be clear: a search or a newsletter is no sign-in.
  const isSignIn = username === declared || (username.type === 'email' && asksUsername(username))
  return { username: username.value, password: '', isHint: !isSignIn }
}

let watch = 0
function report(): void {
  const login = readLogin()
  if (!login) return
  ipcRenderer.send('page-login', login)
  if (login.isHint) return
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

if (process.isMainFrame) tellPermissionStates()
offerLogins()
window.addEventListener(
  'submit',
  (event) => {
    if (event.isTrusted) report()
  },
  true,
)
// Without a form there is no submit: a button does the same.
window.addEventListener(
  'click',
  (event) => {
    const [target] = event.composedPath()
    const button = target instanceof Element ? target.closest(SENDS) : null
    if (event.isTrusted && button && !button.closest('form')) report()
  },
  true,
)
// Enter too, and some sites answer it themselves, so that their form is never submitted.
window.addEventListener(
  'keydown',
  (event) => {
    const [target] = event.composedPath()
    if (event.isTrusted && event.key === 'Enter' && isInput(target)) report()
  },
  true,
)
// However the site goes on to its next page, that one may ask only for the password.
window.addEventListener('pagehide', () => {
  const username = givenUsername()
  if (username) ipcRenderer.send('page-login', { username, password: '', isHint: true })
})
// The next page tells whether the site accepted: a refused sign-in asks for the password again.
window.addEventListener('load', () => {
  window.setTimeout(() => {
    if (!asksPassword()) ipcRenderer.send('page-login-passed')
  }, 800)
})
