import { ipcRenderer } from 'electron'
import {
  asksUsername as classifyAsksUsername,
  isCheckoutContext,
  isCodeField,
  isExcludedField,
  isNewsletterOrNonLoginForm,
  isNonLoginAutocomplete,
  mayBeUsername as classifyMayBeUsername,
  type FieldSignals,
  type PageLoginSignals,
} from '../shared/login-fields.ts'
import {
  closestOf,
  containerOf,
  extractFieldSignals,
  extractPageSignals,
  formElementsOf,
  givenUsername,
  hasHiddenPasswordInForm,
  inputs,
  isExcludedInput,
  isFor,
  isInput,
  isPassword,
  isSingleCharInput,
  queryAll,
  rootOf,
  shownEmail,
} from './fields.ts'
import { offerLogins } from './fill.ts'
import { countInputs } from './input-count.ts'
import { tellPermissionStates } from './permission-state.ts'

/** Runs beside every page, out of its reach, and notices sign-ins typed by a real person. */

const SENDS = 'button,input[type="submit"],[role="button"]'
const MAX_REMEMBERED_SCAN = 200

const isCapturePassword = (input: HTMLInputElement): boolean =>
  isPassword(input) && !isFor(input, 'one-time-code') && !isNonLoginAutocomplete(input.autocomplete)

const asksPassword = (): boolean => inputs().some(isCapturePassword)

interface Login {
  username: string
  password: string
  /** Only who it is, in case the password is asked for in a next step. */
  isHint: boolean
}

const isRememberedUsernameInput = (element: Element): element is HTMLInputElement =>
  isInput(element) &&
  !isPassword(element) &&
  ['hidden', 'text', 'email', 'tel'].includes(element.type) &&
  !isNonLoginAutocomplete(element.autocomplete) &&
  !isFor(element, 'one-time-code') &&
  isFor(element, 'username') &&
  !isExcludedInput(element) &&
  element.value !== ''

/** A field out of sight in which the site keeps who is signing in, for password managers. */
function rememberedUsernameIn(password: HTMLInputElement, container: Element | null): string {
  if (password.form) {
    const elements = formElementsOf(password.form)
    if (elements) {
      const limit = Math.min(elements.length, MAX_REMEMBERED_SCAN)
      for (let index = 0; index < limit; index++) {
        const element = elements[index]
        if (element && isRememberedUsernameInput(element)) return element.value
      }
    }
    return ''
  }
  if (container !== null) {
    let scanned = 0
    for (const element of queryAll(container, 'input')) {
      if (++scanned > MAX_REMEMBERED_SCAN) break
      if (
        isInput(element) &&
        containerOf(element) === container &&
        isRememberedUsernameInput(element)
      ) {
        return element.value
      }
    }
    return ''
  }
  const root = rootOf(password)
  const scope: ParentNode | null =
    root instanceof Document || root instanceof ShadowRoot ? root : null
  if (!scope) return ''
  let scanned = 0
  for (const element of queryAll(scope, 'input')) {
    if (++scanned > MAX_REMEMBERED_SCAN) break
    if (
      isInput(element) &&
      containerOf(element) === null &&
      rootOf(element) === root &&
      isRememberedUsernameInput(element)
    ) {
      return element.value
    }
  }
  return ''
}

/** What was typed, or null when it is not a sign-in, such as a change of password. */
function readLogin(): Login | null {
  const shown = inputs()
  const indexOf = new Map<HTMLInputElement, number>()
  for (let index = 0; index < shown.length; index++) {
    const item = shown[index]
    if (item) indexOf.set(item, index)
  }

  const typed = shown.filter((input) => isCapturePassword(input) && input.value !== '')
  const [first] = typed
  if (typed.some((input) => input.value !== first?.value)) return null

  const hiddenPasswordCache = new Map<Element, boolean>()
  const hiddenPasswordOf = (input: HTMLInputElement): boolean => {
    const container = containerOf(input)
    if (!container) return false
    const cached = hiddenPasswordCache.get(container)
    if (cached !== undefined) return cached
    const value = hasHiddenPasswordInForm(input)
    hiddenPasswordCache.set(container, value)
    return value
  }

  const pageCache = new Map<Node, PageLoginSignals>()
  const pageOf = (input: HTMLInputElement): PageLoginSignals => {
    const key = containerOf(input) ?? closestOf(input, 'header, nav, footer') ?? rootOf(input)
    const cached = pageCache.get(key)
    if (cached) return cached
    const value = extractPageSignals(input)
    pageCache.set(key, value)
    return value
  }

  const fieldCache = new Map<HTMLInputElement, FieldSignals>()
  const fieldOf = (input: HTMLInputElement): FieldSignals => {
    const cached = fieldCache.get(input)
    if (cached) return cached
    const value = extractFieldSignals(
      input,
      {},
      { skipLayout: true, hasHiddenPasswordInForm: hiddenPasswordOf(input) },
    )
    fieldCache.set(input, value)
    return value
  }

  const names = shown.filter(
    (input) =>
      !isPassword(input) &&
      !input.disabled &&
      !input.readOnly &&
      ['text', 'email', 'tel'].includes(input.type) &&
      input.value !== '' &&
      !isNonLoginAutocomplete(input.autocomplete) &&
      !isFor(input, 'one-time-code') &&
      !isSingleCharInput(input) &&
      !isExcludedField(fieldOf(input)),
  )

  const hasPositiveUsername = (input: HTMLInputElement): boolean => {
    const field = fieldOf(input)
    return classifyMayBeUsername(field) || classifyAsksUsername(field, pageOf(input))
  }

  if (first) {
    const firstIndex = indexOf.get(first) ?? -1
    const firstContainer = containerOf(first)
    const firstRoot = rootOf(first)
    const sameContainerNames =
      firstContainer !== null
        ? names.filter((input) => containerOf(input) === firstContainer)
        : names.filter((input) => containerOf(input) === null && rootOf(input) === firstRoot)

    const declaredInContainer = sameContainerNames.find((input) => isFor(input, 'username'))
    if (declaredInContainer) {
      return { username: declaredInContainer.value, password: first.value, isHint: false }
    }

    const sameContainerBefore = sameContainerNames.filter((input) => {
      if ((indexOf.get(input) ?? -1) >= firstIndex) return false
      return !isCodeField(fieldOf(input), pageOf(input))
    })
    if (sameContainerBefore.length > 0) {
      const positive = sameContainerBefore.findLast(hasPositiveUsername)
      // Same-form/dialog siblings already passed !isExcludedField && !isNonLoginAutocomplete;
      // on formless pages require a positive username signal rather than a blind fallback.
      const matched = positive ?? (firstContainer !== null ? sameContainerBefore.at(-1) : undefined)
      if (matched) {
        return { username: matched.value, password: first.value, isHint: false }
      }
    }

    // Step 2 (no username input inside this form/dialog): prefer remembered/given/shown identity
    // before ever considering inputs outside this container.
    const carried =
      rememberedUsernameIn(first, firstContainer) || givenUsername() || shownEmail(first)
    if (carried !== '') {
      return { username: carried, password: first.value, isHint: false }
    }

    if (firstContainer !== null) {
      return { username: '', password: first.value, isHint: false }
    }

    const outsideBefore = names.filter(
      (input) =>
        (indexOf.get(input) ?? -1) < firstIndex &&
        containerOf(input) === null &&
        rootOf(input) === firstRoot &&
        (isFor(input, 'username') || hasPositiveUsername(input)),
    )
    const bestOutside =
      outsideBefore.find((input) => isFor(input, 'username')) ?? outsideBefore.at(-1)
    return { username: bestOutside?.value ?? '', password: first.value, isHint: false }
  }

  // Without a password it has to be clear: a search, newsletter, or checkout is no sign-in.
  const candidates = names.filter((input) => {
    if (isFor(input, 'username')) return true
    const field = fieldOf(input)
    const page = pageOf(input)
    return !isNewsletterOrNonLoginForm(page, field) && !isCheckoutContext(page, field)
  })
  const declared = candidates.find((input) => isFor(input, 'username'))
  const username =
    declared ??
    candidates.find((input) => classifyAsksUsername(fieldOf(input), pageOf(input))) ??
    candidates.find((input) => classifyMayBeUsername(fieldOf(input)))
  if (!username) return null
  const field = fieldOf(username)
  const page = pageOf(username)
  // A hidden password in the same form signals Step 1 of a 2-step sign-in: capture as a hint.
  const isSignIn =
    !field.hasHiddenPasswordInForm &&
    (username === declared || (username.type === 'email' && classifyAsksUsername(field, page)))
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

countInputs()
if (process.isMainFrame) tellPermissionStates()
// Asked by the browser, to know whether this page came before or after an exception was taken back.
ipcRenderer.on('page-began', (_event, commit: number, asked: number) => {
  const [navigation] = performance.getEntriesByType('navigation')
  // A page written by a `javascript:` address was brought by no request: it has nothing to say.
  if (!(navigation instanceof PerformanceNavigationTiming) || navigation.responseStart <= 0) return
  // Nor may a prefetch or a prerender. The cache may: it keeps nothing that came by an exception.
  if ('deliveryType' in navigation && navigation.deliveryType === 'navigational-prefetch') return
  if ('activationStart' in navigation && navigation.activationStart !== 0) return
  ipcRenderer.send('page-began', commit, asked, performance.timeOrigin, performance.now())
})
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
    const button = target instanceof Element ? closestOf(target, SENDS) : null
    if (event.isTrusted && button && !closestOf(button, 'form')) report()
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
