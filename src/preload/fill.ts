import { ipcRenderer } from 'electron'
import type { FieldKind, Fill } from '../shared/logins.ts'
import { inputs, isInput, isPassword, isText, LOGIN_PAGE } from './fields.ts'

const CODE = /one-?time|otp|2fa|mfa|verification/i
const USERNAME = /user|e-?mail|login/i

/** The field the person is in, once the browser was told about it. */
let current: { input: HTMLInputElement; kind: FieldKind } | null = null
/** Whether the person moved here with the Tab key, and not the page by itself. */
let tabbed = false

const siblingsOf = (input: HTMLInputElement): HTMLInputElement[] =>
  inputs().filter((other) => other.form === input.form)
const usernameBefore = (password: HTMLInputElement): HTMLInputElement | undefined => {
  const all = siblingsOf(password)
  return all.slice(0, all.indexOf(password)).findLast(isText)
}

/** What a saved account can put in this field, or null when it is not for signing in. */
function kindOf(input: HTMLInputElement): FieldKind | null {
  if (input.disabled || input.readOnly) return null
  const { autocomplete, name, id } = input
  const passwords = siblingsOf(input).filter(isPassword)
  if (isPassword(input)) {
    // A new password, or its repetition, is not a saved one.
    return autocomplete === 'new-password' || passwords[0] !== input ? null : 'password'
  }
  if (!isText(input)) return null
  if (CODE.test(`${autocomplete} ${name} ${id}`)) return 'code'
  const [password] = passwords
  if (password) return usernameBefore(password) === input ? 'username' : null
  const isNamed = input.type === 'email' || USERNAME.test(`${autocomplete} ${name} ${id}`)
  return isNamed && LOGIN_PAGE.test(location.pathname + document.title) ? 'username' : null
}

function offer(input: HTMLInputElement): void {
  const kind = kindOf(input)
  if (!kind) return
  const { x, y, width, height } = input.getBoundingClientRect()
  current = { input, kind }
  ipcRenderer.send('page-login-field', { kind, box: { x, y, width, height } })
}
function withdraw(): void {
  if (!current) return
  current = null
  ipcRenderer.send('page-login-field', null)
}

/** As if typed: frameworks only notice a change that comes with its events. */
function put(input: HTMLInputElement | undefined, value: string): void {
  if (!input || value === '') return
  input.focus()
  input.value = value
  for (const type of ['input', 'change']) input.dispatchEvent(new Event(type, { bubbles: true }))
}

/** Tells the browser when the person is in a field that a saved account can fill in. */
export function offerLogins(): void {
  const on = <Type extends keyof WindowEventMap>(
    type: Type,
    listener: (event: WindowEventMap[Type], input: HTMLInputElement | null) => void,
  ): void => {
    window.addEventListener(
      type,
      (event) => {
        const [target] = event.composedPath()
        listener(event, isInput(target) ? target : null)
      },
      { capture: true, passive: true },
    )
  }
  on('click', (event, input) => {
    if (event.isTrusted && input) offer(input)
  })
  on('keydown', (event, input) => {
    if (!event.isTrusted) return
    tabbed = event.key === 'Tab'
    if (event.key === 'ArrowDown' && input && !current) offer(input)
  })
  on('focusin', (_event, input) => {
    if (input && tabbed) offer(input)
    tabbed = false
  })
  on('focusout', () => {
    // Choosing from the list takes the keyboard away from the page, but not from its field.
    if (document.hasFocus()) withdraw()
  })
  on('input', (event, input) => {
    if (!event.isTrusted || !input) return
    if (input.value === '') offer(input)
    else withdraw()
  })
  on('scroll', withdraw)
  on('pagehide', withdraw)

  ipcRenderer.on('fill-login', (_event, fill: Fill) => {
    // The page may have changed since the person chose.
    if (!current?.input.isConnected || location.origin !== fill.origin) return
    const { input, kind } = current
    current = null
    if (kind === 'code') {
      put(input, fill.code)
      return
    }
    const password = kind === 'password' ? input : siblingsOf(input).find(isPassword)
    put(kind === 'username' ? input : usernameBefore(input), fill.username)
    put(password, fill.password)
  })
}
