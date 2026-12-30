import { ipcRenderer } from 'electron'
import type { FieldKind, Fill } from '../shared/logins.ts'
import { asksUsername, inputs, isFor, isInput, isPassword, isText, noteUsername } from './fields.ts'

const CODE = /one-?time|otp|2fa|mfa|verification/i

/** The field the person is in, once the browser was told about it. */
let current: { input: HTMLInputElement; kind: FieldKind } | null = null
/** Whether the person moved here with the Tab key, and not the page by itself. */
let tabbed = false

const siblingsOf = (input: HTMLInputElement): HTMLInputElement[] =>
  inputs().filter((other) => other.form === input.form)
const usernameBefore = (password: HTMLInputElement): HTMLInputElement | undefined => {
  const all = siblingsOf(password)
  const before = all.slice(0, all.indexOf(password)).filter(isText)
  return before.find((input) => isFor(input, 'username')) ?? before.at(-1)
}

/** What a saved account can put in this field, or null when it is not for signing in. */
function kindOf(input: HTMLInputElement): FieldKind | null {
  if (input.disabled || input.readOnly) return null
  const passwords = siblingsOf(input).filter(isPassword)
  if (isPassword(input)) {
    // A new password, or its repetition, is not a saved one.
    return isFor(input, 'new-password') || passwords[0] !== input ? null : 'password'
  }
  if (!isText(input)) return null
  if (isFor(input, 'one-time-code') || CODE.test(`${input.name} ${input.id}`)) return 'code'
  const [password] = passwords
  if (password) return usernameBefore(password) === input ? 'username' : null
  return asksUsername(input) ? 'username' : null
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

const isFrameElement = (node: unknown): node is Element =>
  node instanceof Element && (node.localName === 'iframe' || node.localName === 'frame')

/** The currently focused child iframe/frame in this document, crossing open shadow roots. */
function activeFrame(): Element | null {
  let active = document.activeElement
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement
  return isFrameElement(active) ? active : null
}

/** Content-box origin of the active child frame in CSS pixels, matching page-frames `contentBox`. */
function activeFrameBox(): { x: number; y: number } | null {
  const frame = activeFrame()
  if (!frame) return null
  const rect = frame.getBoundingClientRect()
  const style = getComputedStyle(frame)
  if (rect.width <= 2 || rect.height <= 2 || style.visibility === 'hidden') return null
  return {
    x: rect.left + (parseFloat(style.borderLeftWidth) || 0) + (parseFloat(style.paddingLeft) || 0),
    y: rect.top + (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.paddingTop) || 0),
  }
}

const mayHostOtherFrame = (): boolean =>
  window !== window.top || activeFrame() !== null || document.querySelector('iframe,frame') !== null

/** Tells the browser when the person is in a field that a saved account can fill in. */
export function offerLogins(): void {
  let lastAncestorScroll = 0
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
  on('pointerdown', (event, input) => {
    if (!event.isTrusted) return
    tabbed = false
    if (current && input === current.input) return
    if (mayHostOtherFrame()) ipcRenderer.send('page-frame-dismiss')
  })
  on('click', (event, input) => {
    if (event.isTrusted && input) offer(input)
  })
  on('keydown', (event, input) => {
    if (!event.isTrusted) return
    tabbed = event.key === 'Tab'
    if (event.key === 'ArrowDown' && input) offer(input)
  })
  // Non-capturing: reset only when the frame itself blurs, never on an inner element's blur
  // during a same-frame Tab move.
  window.addEventListener(
    'blur',
    () => {
      tabbed = false
    },
    { passive: true },
  )
  on('focusin', (event, input) => {
    if (!event.isTrusted) return
    if (input && tabbed) offer(input)
    else if (
      tabbed &&
      !current &&
      activeFrame() === null &&
      !isFrameElement(event.composedPath()[0]) &&
      mayHostOtherFrame()
    ) {
      ipcRenderer.send('page-frame-dismiss')
    }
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
  on('scroll', () => {
    withdraw()
    if (activeFrame() === null) return
    const now = Date.now()
    if (now - lastAncestorScroll < 50) return
    lastAncestorScroll = now
    ipcRenderer.send('page-ancestor-scroll')
  })
  on('pagehide', withdraw)

  ipcRenderer.on('page-frame-box', (_event, reqId: number) => {
    lastAncestorScroll = 0
    ipcRenderer.send('page-frame-box-result', { reqId, point: activeFrameBox() })
  })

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
    noteUsername(fill.username)
    put(kind === 'username' ? input : usernameBefore(input), fill.username)
    put(password, fill.password)
  })
}
