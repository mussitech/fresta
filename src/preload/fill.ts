import { ipcRenderer } from 'electron'
import {
  classifyField,
  isCodeField,
  isExcludedField,
  isNonLoginAutocomplete,
  type PageLoginSignals,
} from '../shared/login-fields.ts'
import type { FieldKind, Fill } from '../shared/logins.ts'
import {
  activeElementOf,
  compareDocumentOrder,
  containerOf,
  extractFieldSignals,
  extractPageSignals,
  hasFocusOf,
  inputs,
  inputsIn,
  isFor,
  isInput,
  isPassword,
  isRenderedVisible,
  isSingleCharInput,
  isSingleCharOtpBox,
  isText,
  isVisible,
  markPassword,
  noteUsername,
  queryOne,
  rectOf,
  rootOf,
  segmentedOtpSiblings,
  shadowRootOf,
} from './fields.ts'

interface OfferedField {
  input: HTMLInputElement
  kind: FieldKind
  container: Element | null
  root: Node
  password: HTMLInputElement | null
  username: HTMLInputElement | null
}

interface FieldAssessment {
  kind: FieldKind | null
  container: Element | null
  root: Node
  password: HTMLInputElement | null
  username: HTMLInputElement | null
}

/** The field the person is in, once the browser was told about it. */
let current: OfferedField | null = null
/** Whether the person moved here with the Tab key, and not the page by itself. */
let tabbed = false

const valueDescriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')

const isFillable = (input: HTMLInputElement | undefined): input is HTMLInputElement =>
  input !== undefined &&
  input.isConnected &&
  !input.disabled &&
  !input.readOnly &&
  input.type !== 'file' &&
  isVisible(input)

const isCandidatePassword = (input: HTMLInputElement): boolean =>
  isPassword(input) && !isNonLoginAutocomplete(input.autocomplete) && !isFor(input, 'one-time-code')

const isFillableSignInPassword = (
  input: HTMLInputElement | null | undefined,
  expectedContainer: Element | null,
  expectedRoot: Node,
): input is HTMLInputElement =>
  input !== null &&
  input !== undefined &&
  containerOf(input) === expectedContainer &&
  rootOf(input) === expectedRoot &&
  isCandidatePassword(input) &&
  !isFor(input, 'new-password') &&
  isFillable(input)

const isFillableUsername = (
  input: HTMLInputElement | null | undefined,
  expectedContainer: Element | null,
  expectedRoot: Node,
): input is HTMLInputElement =>
  input !== null &&
  input !== undefined &&
  containerOf(input) === expectedContainer &&
  rootOf(input) === expectedRoot &&
  isText(input) &&
  !isNonLoginAutocomplete(input.autocomplete) &&
  !isFor(input, 'one-time-code') &&
  (input.getAttribute('role') ?? '').trim().toLowerCase() !== 'searchbox' &&
  isFillable(input)

function siblingsFor(
  input: HTMLInputElement,
  container: Element | null,
  root: Node,
): HTMLInputElement[] {
  let result: HTMLInputElement[]
  if (container !== null) {
    result = inputsIn(container).filter((other) => containerOf(other) === container)
  } else {
    const scope = root instanceof ShadowRoot ? root : document
    result = inputs(scope).filter((other) => containerOf(other) === null && rootOf(other) === root)
  }
  if (!result.includes(input) && isRenderedVisible(input)) {
    result.push(input)
    result.sort(compareDocumentOrder)
  }
  return result
}

function usernameBefore(
  password: HTMLInputElement,
  siblings: readonly HTMLInputElement[],
  indexOf: ReadonlyMap<HTMLInputElement, number>,
  page: PageLoginSignals,
): HTMLInputElement | undefined {
  const passwordIndex = indexOf.get(password) ?? -1
  if (passwordIndex <= 0) return undefined
  const before = siblings.filter((candidate) => {
    const candidateIndex = indexOf.get(candidate) ?? -1
    if (candidateIndex < 0 || candidateIndex >= passwordIndex) return false
    if (!isText(candidate) || candidate.disabled || candidate.readOnly) return false
    if ((candidate.getAttribute('role') ?? '').trim().toLowerCase() === 'searchbox') return false
    if (isFor(candidate, 'one-time-code')) return false
    return !isNonLoginAutocomplete(candidate.autocomplete)
  })
  const declared = before.find((candidate) => isFor(candidate, 'username'))
  if (declared) return declared
  const nonCode = before.filter((candidate) => {
    if (isSingleCharInput(candidate)) return false
    const signals = extractFieldSignals(
      candidate,
      {
        hasVisiblePasswordSibling: true,
        isFirstVisiblePassword: false,
        isUsernameBeforePassword: false,
      },
      { skipLayout: true },
    )
    return !isCodeField(signals, page) && !isExcludedField(signals)
  })
  return nonCode.at(-1)
}

/** Single-pass O(N) classification and sibling pairing for an input. */
function assessField(input: HTMLInputElement): FieldAssessment {
  const container = containerOf(input)
  const root = rootOf(input)
  if (!isFillable(input)) {
    return { kind: null, container, root, password: null, username: null }
  }
  const siblings = siblingsFor(input, container, root)
  const indexOf = new Map<HTMLInputElement, number>()
  for (let index = 0; index < siblings.length; index++) {
    const item = siblings[index]
    if (item) indexOf.set(item, index)
  }
  const page = extractPageSignals(input)
  const visiblePasswords = siblings.filter(isCandidatePassword)
  const [firstPassword] = visiblePasswords
  const pairedUsername =
    firstPassword !== undefined ? usernameBefore(firstPassword, siblings, indexOf, page) : undefined
  const isUsernameBeforePassword = !isPassword(input) && pairedUsername === input
  const signals = extractFieldSignals(input, {
    hasVisiblePasswordSibling: visiblePasswords.length > 0,
    isFirstVisiblePassword: firstPassword === input,
    isUsernameBeforePassword,
  })
  const kind = classifyField(signals, page)
  const fillablePassword = isFillableSignInPassword(firstPassword, container, root)
    ? firstPassword
    : null
  const password = kind === 'password' ? input : kind === 'username' ? fillablePassword : null
  const username =
    kind === 'username' ? input : kind === 'password' ? (pairedUsername ?? null) : null
  return { kind, container, root, password, username }
}

function offer(input: HTMLInputElement): void {
  const { kind, container, root, password, username } = assessField(input)
  if (!kind) {
    withdraw()
    return
  }
  const { x, y, width, height } = rectOf(input)
  current = { input, kind, container, root, password, username }
  ipcRenderer.send('page-login-field', { kind, box: { x, y, width, height } })
}

function withdraw(): void {
  if (!current) return
  current = null
  ipcRenderer.send('page-login-field', null)
}

/** As if typed: frameworks only notice a change through the native setter and input events. */
function put(
  input: HTMLInputElement | undefined,
  value: string,
  isSecret: boolean,
  stillValid?: (input: HTMLInputElement) => boolean,
): boolean {
  if (!isFillable(input) || value === '') return false
  if (stillValid && !stillValid(input)) return false
  input.focus()
  // Re-verify immediately after focus(): a page focus listener may have hidden,
  // detached, disabled, moved, or mutated the field (e.g. to type="file" or new-password).
  if (!isFillable(input)) return false
  if (stillValid && !stillValid(input)) return false
  if (
    input.type === 'password' &&
    !isFor(input, 'one-time-code') &&
    !isNonLoginAutocomplete(input.autocomplete)
  ) {
    markPassword(input)
  }
  if (valueDescriptor?.set) valueDescriptor.set.call(input, value)
  else input.value = value
  try {
    input.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        composed: true,
        inputType: isSecret ? 'insertReplacementText' : 'insertText',
        data: isSecret ? null : value,
      }),
    )
  } catch {
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
  }
  input.dispatchEvent(new Event('change', { bubbles: true }))
  return true
}

const isFrameElement = (node: unknown): node is Element =>
  node instanceof Element && (node.localName === 'iframe' || node.localName === 'frame')

/** The currently focused child iframe/frame in this document, crossing open shadow roots. */
function activeFrame(): Element | null {
  let active = activeElementOf(document)
  while (active) {
    const shadow = shadowRootOf(active)
    if (!shadow) break
    const inner = activeElementOf(shadow)
    if (!inner || inner === active) break
    active = inner
  }
  return isFrameElement(active) ? active : null
}

/** Content-box origin of the active child frame in CSS pixels, matching page-frames `contentBox`. */
function activeFrameBox(): { x: number; y: number } | null {
  const frame = activeFrame()
  if (!frame || !isVisible(frame)) return null
  const rect = rectOf(frame)
  const style = getComputedStyle(frame)
  return {
    x: rect.left + (parseFloat(style.borderLeftWidth) || 0) + (parseFloat(style.paddingLeft) || 0),
    y: rect.top + (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.paddingTop) || 0),
  }
}

const mayHostOtherFrame = (): boolean =>
  window !== window.top || activeFrame() !== null || queryOne(document, 'iframe,frame') !== null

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
    if (current) withdraw()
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
    if (hasFocusOf(document)) withdraw()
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
    // The page may have changed since the person chose: re-verify everything (TOCTOU guard).
    if (!current) return
    const snapshot = current
    current = null
    const { input, kind, container, root } = snapshot
    if (location.origin !== fill.origin || !isFillable(input)) return
    const now = assessField(input)
    if (now.container !== container || now.root !== root || now.kind !== kind) return

    if (kind === 'code') {
      const code = fill.code.trim()
      if (code === '') return
      const group = segmentedOtpSiblings(input)
      if (group.length > 0) {
        if (group.length < code.length) return
        const startIndex = input === group[0] ? 0 : group.indexOf(input)
        if (startIndex < 0 || group.length - startIndex < code.length) return
        const isValidOtpBox = (box: HTMLInputElement): boolean =>
          containerOf(box) === container && rootOf(box) === root && isSingleCharOtpBox(box)
        let lastFilled: HTMLInputElement | null = null
        for (let offset = 0; offset < code.length; offset++) {
          const box = group[startIndex + offset]
          const char = code[offset]
          if (!box || !char) break
          if (!put(box, char, true, isValidOtpBox)) return
          lastFilled = box
        }
        if (lastFilled && isFillable(lastFilled)) lastFilled.focus()
        return
      }
      if (isSingleCharInput(input) && code.length > 1) return
      put(
        input,
        code,
        true,
        (el) =>
          containerOf(el) === container &&
          rootOf(el) === root &&
          !isNonLoginAutocomplete(el.autocomplete) &&
          (!isFor(el, 'username') || isFor(el, 'one-time-code')) &&
          (el.getAttribute('role') ?? '').trim().toLowerCase() !== 'searchbox' &&
          (isFor(el, 'one-time-code')
            ? ['text', 'tel', 'number', 'password'].includes(el.type)
            : !isPassword(el) && ['text', 'tel', 'number'].includes(el.type)) &&
          !(isSingleCharInput(el) && code.length > 1),
      )
      return
    }

    const password =
      kind === 'password'
        ? input
        : snapshot.password !== null &&
            now.password === snapshot.password &&
            isFillableSignInPassword(snapshot.password, container, root)
          ? snapshot.password
          : null
    const username =
      kind === 'username'
        ? input
        : snapshot.username !== null &&
            now.username === snapshot.username &&
            isFillableUsername(snapshot.username, container, root)
          ? snapshot.username
          : null
    const filledUsername =
      username !== null &&
      put(username, fill.username, false, (el) => isFillableUsername(el, container, root))
    const filledPassword =
      password !== null &&
      put(password, fill.password, true, (el) => isFillableSignInPassword(el, container, root))
    if (filledUsername || filledPassword) noteUsername(fill.username)
  })
}
