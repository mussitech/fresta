import type { CursorTools, Point } from './cursor-script.ts'

export type ToggleKind = 'radio' | 'checkbox' | 'switch'

export interface ToggleState {
  kind: ToggleKind
  checked: boolean
}

export interface Box {
  left: number
  top: number
  width: number
  height: number
}

export type ReadScope = 'auto' | 'modal' | 'page'

export interface ReadOptions {
  scope?: ReadScope
  includeUrls?: boolean
  preserveRefs?: boolean
}

export interface FrameReadOptions extends ReadOptions {
  startRef?: number
  deferFrames?: boolean
  frameNonce?: string
  maxNodes?: number
  /**
   * The text alone, as it shows on screen, to find a code in it: no marks, and `<br>` breaks the
   * line. A line from a row of a list of messages starts with `ROW_MARK`.
   */
  plain?: boolean
}

export const ROW_MARK = '\u0001'

export interface FrameReadLine {
  text: string
  refs: number[]
}

export interface FrameReadResult {
  text: string
  lines: FrameReadLine[]
  refCount: number
  frames: string[]
  /** A `plain` read did not reach all of the frame. */
  partial?: boolean
}

export type LocateScroll = boolean | 'offscreen'

export interface ActionContext {
  url?: string
  modalTitle: string | null
  inModal: boolean
  isSubmitAction: boolean
  isCombobox: boolean
  alerts: string[]
  listboxOptions: string[]
}

export type InputMode = 'insert' | 'keys'

export interface Target {
  x: number
  y: number
  rect: Box
  label: string
  kind: 'select' | 'file' | 'other'
  coveredBy: string | null
  toggle: ToggleState | null
  /** How `type_text` should enter text into this target (`keys` for spinbuttons & non-editable widgets). */
  inputMode?: InputMode
  /** True when the target is an `<input>` or `<textarea>` (safe to `.select()` before keystrokes). */
  selectBeforeKeys?: boolean
}

export type FocusedTarget =
  | { status: 'none' }
  | { status: 'frame'; frameId: string }
  | {
      status: 'blocked'
      reason:
        'sensitive' | 'hidden' | 'disabled' | 'covered' | 'offscreen' | 'frame' | 'select' | 'file'
      label?: string
      coveredBy?: string
    }
  | {
      status: 'ok'
      x: number
      y: number
      label: string
      inputMode: InputMode
      selectBeforeKeys: boolean
      targetToken: number
      isSpinbutton?: boolean
    }

/** What a sign-in page asks for right now. */
export interface LoginView {
  origin: string
  path: string
  username: boolean
  password: boolean
  code: boolean
  /** A visible code input exists, even if disabled or read-only during submit verification. */
  codePending: boolean
  /** Offers to sign in with a password, on a page that starts with something else. */
  usePassword: boolean
  alert: string
}
/** A form that asks for a password the site does not have yet. */
export interface NewPasswordView {
  origin: string
  /** Also asks for the one in use. */
  current: boolean
  /** The longest it takes; null when it does not say. */
  longest: number | null
}
export type LoginField = 'username' | 'password' | 'code'
/** What a code field takes: how many boxes, the longest value (-1: any), digits alone. */
export interface CodeShape {
  boxes: number
  longest: number
  digits: boolean
}
/** `forbidden`: a field for a password or a card. */
export type NotACodeField = 'forbidden' | 'not-a-code-field'
export type CodeFill = 'filled' | 'wrong-length' | 'not-taken' | NotACodeField
export type LoginStep = LoginField | 'use-password'

export interface PageTools extends CursorTools {
  read: (options?: ReadOptions) => string
  readFrame: (options?: FrameReadOptions) => FrameReadResult
  resetFrameIds: () => void
  setFrameId: (element: object, frameId: string) => void
  locate: (ref: number, scroll?: LocateScroll, localOnly?: boolean) => Target | null
  scrollLocalTo: (ref: number) => boolean
  hasFocusOn: (ref: number) => boolean
  spinbuttonHasFocus: () => boolean
  focusElement: (ref: number) => boolean
  focusedTarget: (localOnly?: boolean) => FocusedTarget
  checkFocusedToken: (expectedToken: number, allowSpinbuttonAdvance?: boolean) => number | null
  /** Current modal, alert, combobox and submit context around an optional ref. */
  actionContext: (ref?: number) => ActionContext
  /** Current checked state of a toggleable control, or null when disconnected or not a toggle. */
  toggleState: (ref: number) => ToggleState | null
  /** Current value of a non-password input or textarea, or null for passwords and other elements. */
  fieldValue: (ref?: number) => string | null
  /** Where the element is now; with `start`, also begins a smooth scroll to it if out of sight. */
  reveal: (ref: number, start: boolean, localOnly?: boolean) => number | null
  selectText: (ref?: number) => boolean
  choose: (ref: number, option: string) => string | null
  viewLogin: () => LoginView
  /** Where the field is inside its frame, to point at it before filling it. */
  loginField: (field: LoginField) => Point | null
  /** Fills a field only if the page is still of that site. */
  fillLogin: (origin: string, field: LoginField, value: string) => boolean
  /** Whether `ref` is a code field, or the first of its boxes. */
  codeField: (ref: number) => CodeShape | NotACodeField
  /** Fills in a code, only where `codeField` says there is a field for it. */
  fillCode: (ref: number, code: string) => CodeFill
  /** Whether a field of the last code filled in is still there and has the focus. */
  codeHasFocus: () => boolean
  /** Whether a field of that step has the focus, so that Enter goes to it. */
  loginHasFocus: (step: LoginStep) => boolean
  /** The button of that step; null while there is none that works. */
  loginButton: (step: LoginStep) => Point | null
  /** The form to create an account or, for a change, to replace its password. */
  viewNewPassword: (isChange: boolean) => NewPasswordView | null
  newPasswordField: (isChange: boolean) => Point | null
  /** Fills in the new password, its confirmation and the current one, if the page is still of that site. */
  fillNewPassword: (
    origin: string,
    isChange: boolean,
    current: string,
    fresh: string,
  ) => boolean | null
  /** Empties every field a secret went into, wherever the page has put it since. */
  clearLogin: () => void
  /** What this frame may be showing: the values of its fields, and its texts. */
  site: () => string
  shownTexts: () => string[] | 'changed' | 'too-much'
  /**
   * Turns those fields, and any text of this frame with one of the secrets, into dots; or back. With
   * `isCovering`, a frame in it that was not tagged as covered too is not shown at all.
   */
  veil: (secrets: string[], expectedOrigin?: string, isHiding?: boolean) => boolean
  unveil: () => void
}

/**
 * Runs inside the page, in a world of its own that the page cannot see or change.
 * It is sent as source text, so it must not use anything from outside its own body.
 */
export function createPageTools(
  cursor: CursorTools,
  isMfaLocation: (location: string) => boolean,
): PageTools {
  /** `ROW_MARK`, which this script cannot see from here. */
  const ROW = '\u0001'
  const SKIPPED = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'SVG'])
  const MAX_SCAN_NODES = 6000
  const MAX_SHADOW_DEPTH = 6
  const MAX_ANCESTOR_HOPS = 64
  const CANCEL_ACTION =
    /\b(cancel|close|dismiss|back|discard|never ?mind|cancelar|fechar|voltar|descartar|cerrar|volver)\b/i
  const SUBMIT_ACTION =
    /\b(save|submit|confirm|apply|add|done|continue|next|send|post|delete|remove|create|update|salvar|enviar|confirmar|continuar|aplicar|adicionar|excluir|remover|guardar)\b/i
  const INTERACTIVE = [
    'a[href]',
    'button',
    'input',
    'select',
    'textarea',
    'summary',
    '[onclick]',
    '[draggable="true"]',
    '[aria-roledescription*="sort" i]',
    '[aria-roledescription*="drag" i]',
    '[aria-roledescription*="reorder" i]',
    '[aria-roledescription*="move" i]',
    '[contenteditable=""]',
    '[contenteditable="true"]',
    '[contenteditable="plaintext-only"]',
    '[tabindex]:not([tabindex="-1"])',
    ...'button link checkbox radio switch tab menuitem option combobox textbox searchbox slider spinbutton'
      .split(' ')
      .map((role) => `[role="${role}"]`),
  ].join(',')

  let refs: Element[] = []
  let frameIds = new WeakMap<object, string>()
  let nextTargetToken = 0
  const targetTokens = new WeakMap<Element, number>()
  const filled = new Set<HTMLInputElement>()

  const tokenOf = (element: Element): number => {
    const existing = targetTokens.get(element)
    if (existing !== undefined) return existing
    const fresh = ++nextTargetToken
    targetTokens.set(element, fresh)
    return fresh
  }

  const resetFrameIds = (): void => {
    frameIds = new WeakMap<object, string>()
  }
  const setFrameId = (element: object, frameId: string): void => {
    frameIds.set(element, frameId)
  }

  const clean = (text: string | null | undefined): string =>
    (text ?? '').replace(/\0/g, '').replace(/\s+/g, ' ').trim()
  /** A long text is only marked: `GivenPasswords.hide` cuts it, once it has hidden what it holds. */
  const short = (text: string): string =>
    text.length <= 120
      ? text
      : `\uFDD0${text.slice(0, 20_000).replace(/[\uFDD0\uFDD1]/g, '')}\uFDD1`
  const isElement = (node: Node): node is Element => node.nodeType === Node.ELEMENT_NODE
  const isElementValue = (value: unknown): value is Element =>
    typeof value === 'object' &&
    value !== null &&
    'nodeType' in value &&
    value.nodeType === Node.ELEMENT_NODE
  const isShadowRoot = (node: Node): node is ShadowRoot =>
    node.nodeType === 11 && 'host' in node && node.host !== null
  const isIdRoot = (node: Node): node is Document | ShadowRoot =>
    'getElementById' in node && typeof node.getElementById === 'function'
  const canQueryAll = (root: Document | ShadowRoot | Element): boolean =>
    typeof Reflect.get(root, 'querySelectorAll') === 'function'
  const isQueryRoot = (root: Node): root is Document | ShadowRoot =>
    (root.nodeType === 9 || isShadowRoot(root)) &&
    typeof Reflect.get(root, 'querySelectorAll') === 'function'
  const safeMatches = (element: Element, selector: string): boolean => {
    try {
      return element.matches(selector)
    } catch {
      return false
    }
  }
  const currentHref = (): string => {
    const loc: unknown = Reflect.get(globalThis, 'location')
    if (typeof loc === 'object' && loc !== null) {
      const href: unknown = Reflect.get(loc, 'href')
      if (typeof href === 'string') return href
    }
    return ''
  }
  const parentAcrossShadow = (element: Element): Element | null => {
    if (element.parentElement) return element.parentElement
    const root = element.getRootNode()
    return isShadowRoot(root) ? root.host : null
  }
  const containsAcrossShadow = (container: Element, target: Element): boolean => {
    let current: Element | null = target
    while (current) {
      if (current === container) return true
      current = parentAcrossShadow(current)
    }
    return false
  }
  const isTag = <Tag extends keyof HTMLElementTagNameMap>(
    element: Element,
    tag: Tag,
  ): element is HTMLElementTagNameMap[Tag] => element.localName === tag

  function findElements(
    selector: string,
    root: Document | ShadowRoot | Element = document,
  ): Element[] {
    const results: Element[] = []
    let visited = 0
    const scan = (scope: Document | ShadowRoot | Element, shadowDepth: number): void => {
      if (visited >= MAX_SCAN_NODES) return
      if (canQueryAll(scope)) {
        if (isElement(scope) && safeMatches(scope, selector)) results.push(scope)
        for (const matched of scope.querySelectorAll(selector)) results.push(matched)
        if (shadowDepth >= MAX_SHADOW_DEPTH) return
        if (isElement(scope) && scope.shadowRoot) scan(scope.shadowRoot, shadowDepth + 1)
        for (const element of scope.querySelectorAll('*')) {
          if (++visited > MAX_SCAN_NODES) break
          if (element.shadowRoot) scan(element.shadowRoot, shadowDepth + 1)
        }
        return
      }
      const walkTree = (node: Node): void => {
        if (visited >= MAX_SCAN_NODES) return
        if (isElement(node)) {
          visited++
          if (safeMatches(node, selector)) results.push(node)
          if (node.shadowRoot && shadowDepth < MAX_SHADOW_DEPTH) {
            scan(node.shadowRoot, shadowDepth + 1)
          }
          for (const child of node.childNodes) walkTree(child)
          return
        }
        if ('documentElement' in node) {
          const docEl: unknown = Reflect.get(node, 'documentElement')
          if (isElementValue(docEl)) walkTree(docEl)
          return
        }
        if (isShadowRoot(node)) {
          for (const child of node.childNodes) walkTree(child)
        }
      }
      walkTree(scope)
    }
    scan(root, 0)
    return results
  }

  const inputTypeOf = (element: HTMLInputElement): string =>
    (element.type || element.getAttribute('type') || 'text').toLowerCase()

  const isOverlayStyledInput = (element: Element): boolean => {
    if (!isTag(element, 'input')) return false
    const type = inputTypeOf(element)
    return type === 'radio' || type === 'checkbox' || type === 'file'
  }

  const autocompleteTokens = (element: Element): string[] => {
    const attr = element.getAttribute('autocomplete')
    const prop: unknown = attr === null ? Reflect.get(element, 'autocomplete') : attr
    return (typeof prop === 'string' ? prop : '')
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter((token) => token !== '')
  }

  const hasSensitiveAutocomplete = (element: Element): boolean =>
    autocompleteTokens(element).some(
      (token) =>
        token === 'current-password' ||
        token === 'new-password' ||
        token === 'one-time-code' ||
        token.startsWith('cc-'),
    )

  const EMBEDDED_FRAME_TAGS = new Set(['iframe', 'frame', 'object', 'embed', 'fencedframe'])
  const isEmbeddedFrameElement = (element: Element): boolean =>
    EMBEDDED_FRAME_TAGS.has(element.localName)

  const NON_TEXT_INPUT_TYPES = new Set([
    'checkbox',
    'radio',
    'file',
    'submit',
    'button',
    'reset',
    'image',
    'hidden',
    'range',
    'color',
    'date',
    'time',
    'datetime-local',
    'month',
    'week',
  ])

  const STRONG_CODE =
    /\b(totp|otp|2\s*fa|mfa|authenticator|one[- ]?time|verification\s+code|security\s+code|passcode|c[oó]digo\s+de\s+verifica[cç][aã]o|c[oó]digo\s+de\s+verificaci[oó]n|c[oó]digo\s+de\s+seguran[cç]a|c[oó]digo\s+de\s+seguridad)\b/i
  const SENSITIVE_PASSWORD_NAME = /\b(password|passwd|senha|contrase[nñ]a|passcode|passphrase)\b/i
  const SENSITIVE_MFA_FACTOR = /\b(two\s*factor|second\s*factor|dois\s*fatores|segundo\s*fator)\b/i
  const SENSITIVE_PIN_NAME = /\b(pin|pin\s*code)\b/i
  const CARD_NAME =
    /\b(cvv\s*2?|cvc\s*2?|cvn|csc|ccn|cc\s*(?:cvv|cvc|pin|code|csc|number|num|exp|name)|card\s*(?:number|num|no|code|pin|cvv|cvc|csc|security|expir\w*)|credit\s*card|debit\s*card|payment\s*card|n[uú]mero\s+do\s+cart[aã]o|cart[aã]o\s+de\s+cr[eé]dito|tarjeta\s+de\s+cr[eé]dito|cardholder)\b/i
  const SENSITIVE_PAYMENT_NAME = new RegExp(`${CARD_NAME.source}|\\bsecurity\\s*code\\b`, 'i')
  const NON_SENSITIVE_PIN_CONTEXT = /\b(?:postal|zip|area|country)\b/i

  const normalizeSensitiveCandidate = (raw: string | null | undefined): string =>
    clean((raw ?? '').normalize('NFKC').replace(/[\u200b-\u200d\u00ad\u2060\ufeff]/g, ''))
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .replace(/([a-zA-Z])(\d)/g, '$1 $2')
      .replace(/(\d)([a-zA-Z])/g, '$1 $2')
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()

  const isSensitiveNameText = (raw: string | null | undefined): boolean => {
    const text = normalizeSensitiveCandidate(raw)
    if (text === '') return false
    if (
      SENSITIVE_PASSWORD_NAME.test(text) ||
      SENSITIVE_PAYMENT_NAME.test(text) ||
      STRONG_CODE.test(text) ||
      SENSITIVE_MFA_FACTOR.test(text)
    ) {
      return true
    }
    if (NON_SENSITIVE_PIN_CONTEXT.test(text)) return false
    return SENSITIVE_PIN_NAME.test(text)
  }

  function textOutsideElement(root: Element, excluded: Element): string {
    const parts: string[] = []
    let budget = 256
    const walk = (node: Node): void => {
      if (--budget <= 0 || node === excluded) return
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.nodeValue) parts.push(node.nodeValue)
        return
      }
      if (!isElement(node)) return
      if (SKIPPED.has(node.tagName.toUpperCase())) return
      for (const child of node.childNodes) {
        if (budget <= 0) break
        walk(child)
      }
    }
    walk(root)
    return clean(parts.join(' '))
  }

  function sensitiveLabelTexts(element: Element): string[] {
    const out: string[] = []
    const seen = new Set<Element>()
    for (const label of labelsOf(element)) {
      seen.add(label)
      const text = clean(label.textContent)
      if (text !== '') out.push(text)
    }
    const id = element.id || element.getAttribute('id') || ''
    if (id !== '') {
      const root = element.getRootNode()
      if (isQueryRoot(root)) {
        for (const label of labelsForId(root, id)) {
          if (seen.has(label)) continue
          seen.add(label)
          const text = clean(label.textContent)
          if (text !== '') out.push(text)
        }
      }
    }
    const wrapping = element.closest('label')
    if (wrapping && !seen.has(wrapping)) {
      const text = textOutsideElement(wrapping, element)
      if (text !== '') out.push(text)
    }
    return out
  }

  const hasRoleToken = (element: Element, role: string): boolean => {
    const raw = element.getAttribute('role')
    if (raw === null) return false
    const trimmed = raw.trim().toLowerCase()
    return trimmed === role || trimmed.split(/\s+/).includes(role)
  }

  const MAX_GROUP_ANCESTOR_HOPS = 4

  function sensitiveGroupTexts(element: Element): string[] {
    const out: string[] = []
    let ancestor = parentAcrossShadow(element)
    for (
      let hops = 0;
      ancestor &&
      hops < MAX_GROUP_ANCESTOR_HOPS &&
      ancestor !== element.ownerDocument.body &&
      ancestor.localName !== 'body' &&
      ancestor !== element.ownerDocument.documentElement &&
      ancestor.localName !== 'html';
      hops++
    ) {
      if (isTag(ancestor, 'fieldset')) {
        for (const child of ancestor.childNodes) {
          if (isElement(child) && isTag(child, 'legend')) {
            const text = clean(child.textContent)
            if (text !== '') out.push(text)
          }
        }
        const ariaLabel = ancestor.getAttribute('aria-label')
        if (ariaLabel) out.push(ariaLabel)
        const labelledBy = ariaLabelledByOf(ancestor)
        if (labelledBy !== '') out.push(labelledBy)
      } else if (hasRoleToken(ancestor, 'group') || hasRoleToken(ancestor, 'radiogroup')) {
        const ariaLabel = ancestor.getAttribute('aria-label')
        if (ariaLabel) out.push(ariaLabel)
        const labelledBy = ariaLabelledByOf(ancestor)
        if (labelledBy !== '') out.push(labelledBy)
      }
      ancestor = parentAcrossShadow(ancestor)
    }
    return out
  }

  /** Everything that names a field. */
  function namesOf(element: Element): (string | null | undefined)[] {
    return [
      element.getAttribute('name'),
      element.id || element.getAttribute('id'),
      element.getAttribute('placeholder'),
      element.getAttribute('data-placeholder'),
      element.getAttribute('aria-placeholder'),
      element.getAttribute('title'),
      element.getAttribute('aria-label'),
      ariaLabelledByOf(element),
      ...sensitiveLabelTexts(element),
      ...sensitiveGroupTexts(element),
    ]
  }

  function hasSensitiveName(element: Element): boolean {
    return namesOf(element).some(isSensitiveNameText)
  }

  const isSecretInput = (element: HTMLInputElement): boolean => {
    const type = inputTypeOf(element)
    if (
      type === 'password' ||
      element.getAttribute('type')?.toLowerCase() === 'password' ||
      filled.has(element) ||
      hasTextSecurity(element) ||
      hasSensitiveAutocomplete(element)
    ) {
      return true
    }
    return (
      !['checkbox', 'radio', 'file', 'submit', 'button', 'reset', 'image', 'hidden'].includes(
        type,
      ) && hasSensitiveName(element)
    )
  }

  const isSecretTextarea = (element: HTMLTextAreaElement): boolean =>
    hasTextSecurity(element) || hasSensitiveAutocomplete(element) || hasSensitiveName(element)

  const isSpinbutton = (element: Element): boolean => hasRoleToken(element, 'spinbutton')
  const isSlider = (element: Element): boolean => hasRoleToken(element, 'slider')
  const isRangeWidget = (element: Element): boolean => isSpinbutton(element) || isSlider(element)

  const isNativeTextControl = (element: Element): boolean =>
    isTag(element, 'textarea') ||
    (isTag(element, 'input') && !NON_TEXT_INPUT_TYPES.has(inputTypeOf(element)))

  const isCombobox = (element: Element): boolean => {
    if (isTag(element, 'input') && isSecretInput(element)) return false
    if (element.getAttribute('role') === 'combobox') return true
    if (isTag(element, 'button') && element.getAttribute('aria-haspopup') === 'listbox') return true
    if (!isTag(element, 'input')) return false
    const autocomplete = element.getAttribute('aria-autocomplete')
    return (
      autocomplete === 'list' ||
      autocomplete === 'both' ||
      element.getAttribute('aria-haspopup') === 'listbox' ||
      element.hasAttribute('list')
    )
  }

  const isFormControl = (element: Element): boolean =>
    isTag(element, 'input') ||
    isTag(element, 'select') ||
    isTag(element, 'textarea') ||
    isCombobox(element) ||
    isSpinbutton(element)

  const cssProp = (style: CSSStyleDeclaration, property: string): string => {
    const getProp: unknown = Reflect.get(style, 'getPropertyValue')
    if (typeof getProp === 'function') return style.getPropertyValue(property).trim()
    const raw: unknown = Reflect.get(style, property)
    return typeof raw === 'string' ? raw.trim() : ''
  }

  const isOpacityHidden = (style: CSSStyleDeclaration): boolean => {
    const opacity = Number.parseFloat(style.opacity || '1')
    return Number.isFinite(opacity) && opacity <= 0.05
  }

  const isHardClip = (value: string): boolean => value === 'hidden' || value === 'clip'

  const isClipOverflow = (value: string): boolean =>
    value === 'auto' || value === 'scroll' || isHardClip(value)

  const isScrollOverflow = (value: string): boolean => value === 'auto' || value === 'scroll'

  const overflowAxes = (style: CSSStyleDeclaration): { x: string; y: string } => {
    const raw = (style.overflow || 'visible').trim().split(/\s+/)
    return {
      x: style.overflowX || raw[0] || 'visible',
      y: style.overflowY || raw[1] || raw[0] || 'visible',
    }
  }

  const hasCssEffect = (value: string): boolean => Boolean(value) && value !== 'none'

  const isFixedContainingBlock = (style: CSSStyleDeclaration): boolean =>
    hasCssEffect(style.transform) ||
    hasCssEffect(cssProp(style, 'translate')) ||
    hasCssEffect(cssProp(style, 'rotate')) ||
    hasCssEffect(cssProp(style, 'scale')) ||
    hasCssEffect(style.filter) ||
    hasCssEffect(style.backdropFilter) ||
    hasCssEffect(style.perspective) ||
    /\b(?:transform|translate|rotate|scale|filter|backdrop-filter|perspective|contain)\b/i.test(
      style.willChange || 'auto',
    ) ||
    /\b(?:size|inline-size)\b/i.test(cssProp(style, 'container-type')) ||
    /\b(paint|layout|strict|content)\b/.test(style.contain || 'none') ||
    style.contentVisibility === 'auto' ||
    style.contentVisibility === 'hidden'

  const parsePx = (value: string): number | null => {
    const trimmed = value.trim()
    if (trimmed === '') return null
    if (trimmed === '0') return 0
    const match = /^(-?\d+(?:\.\d+)?)px$/i.exec(trimmed)
    if (match === null) return null
    const parsed = Number.parseFloat(match[1] ?? '')
    return Number.isFinite(parsed) ? parsed : null
  }

  const parseInsetPercent = (token: string): number | null => {
    if (/^[+-]?0(?:\.0+)?(?:px|%|em|rem|vw|vh)?$/i.test(token)) return 0
    const pct = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))%$/.exec(token)
    const raw = pct?.[1]
    if (raw === undefined) return null
    const value = Number.parseFloat(raw)
    return Number.isFinite(value) ? value : null
  }

  const isCssClipHidden = (style: CSSStyleDeclaration): boolean => {
    const pos = style.position || 'static'
    if (pos === 'absolute' || pos === 'fixed') {
      const clip = cssProp(style, 'clip').toLowerCase()
      if (clip !== '' && clip !== 'auto') {
        const m =
          /^rect\(\s*(-?[\d.]+)(?:px)?[\s,]+(-?[\d.]+)(?:px)?[\s,]+(-?[\d.]+)(?:px)?[\s,]+(-?[\d.]+)(?:px)?\s*\)$/.exec(
            clip,
          )
        if (m !== null) {
          const top = Number(m[1])
          const right = Number(m[2])
          const bottom = Number(m[3])
          const left = Number(m[4])
          if (right <= left || bottom <= top || (right - left <= 1 && bottom - top <= 1)) {
            return true
          }
        }
      }
    }
    const rawClipPath = (style.clipPath || cssProp(style, 'clip-path')).trim().toLowerCase()
    if (rawClipPath === '' || rawClipPath === 'none') return false
    const insetMatch = /\binset\(\s*([^()]+)\s*\)/.exec(rawClipPath)
    if (insetMatch !== null) {
      const rawBody = insetMatch[1]
      const beforeRound = rawBody?.split(/\bround\b/)[0]
      const body = beforeRound !== undefined ? beforeRound.trim() : ''
      const tokens = body === '' ? [] : body.split(/\s+/)
      if (tokens.length >= 1 && tokens.length <= 4) {
        const [a = null, b = null, c = null, d = null] = tokens.map(parseInsetPercent)
        if (tokens.length === 1) return a !== null && a >= 50
        if (tokens.length === 2) return (a !== null && a >= 50) || (b !== null && b >= 50)
        if (tokens.length === 3) {
          return (a !== null && c !== null && a + c >= 100) || (b !== null && b >= 50)
        }
        return (
          (a !== null && c !== null && a + c >= 100) || (b !== null && d !== null && b + d >= 100)
        )
      }
      return false
    }
    const compactClipPath = rawClipPath.replace(/\s+/g, '')
    return (
      compactClipPath === 'polygon(0px0px,0px0px,0px0px)' ||
      compactClipPath === 'polygon(00,00,00)' ||
      compactClipPath === 'circle(0px)' ||
      compactClipPath === 'circle(0%)' ||
      compactClipPath === 'circle(0)'
    )
  }

  const scrollOffsetsAbove = (element: Element): { x: number; y: number } => {
    let x = 0
    let y = 0
    const docEl: unknown = Reflect.get(element.ownerDocument, 'documentElement')
    let ancestor = parentAcrossShadow(element)
    for (let hops = 0; ancestor && ancestor !== docEl && hops < MAX_ANCESTOR_HOPS; hops++) {
      const sx: unknown = Reflect.get(ancestor, 'scrollLeft')
      const sy: unknown = Reflect.get(ancestor, 'scrollTop')
      if (typeof sx === 'number' && Number.isFinite(sx)) x += Math.abs(sx)
      if (typeof sy === 'number' && Number.isFinite(sy)) y += Math.abs(sy)
      ancestor = parentAcrossShadow(ancestor)
    }
    return { x, y }
  }

  const hasFixedContainingBlockAncestor = (element: Element): boolean => {
    let ancestor = parentAcrossShadow(element)
    for (let hops = 0; ancestor && hops < MAX_ANCESTOR_HOPS; hops++) {
      const ancestorStyle = styleOf(ancestor)
      if (ancestorStyle.display !== 'contents' && isFixedContainingBlock(ancestorStyle)) {
        return true
      }
      ancestor = parentAcrossShadow(ancestor)
    }
    return false
  }

  const isOffscreenPositioned = (
    element: Element,
    style: CSSStyleDeclaration,
    hasRealLayout: boolean,
  ): boolean => {
    const pos = style.position || 'static'
    if (pos !== 'absolute' && pos !== 'fixed') return false
    if (!hasRealLayout) {
      const cssLeft = parsePx(style.left || cssProp(style, 'left'))
      const cssTop = parsePx(style.top || cssProp(style, 'top'))
      return (cssLeft !== null && cssLeft <= -1000) || (cssTop !== null && cssTop <= -1000)
    }
    const bounds = rectBounds(rectOf(element))
    if (bounds.right > -500 && bounds.bottom > -500) return false
    if (pos === 'fixed' && !hasFixedContainingBlockAncestor(element)) {
      return true
    }
    const view = element.ownerDocument.defaultView
    const rawScrollX: unknown = view ? Reflect.get(view, 'scrollX') : 0
    const rawScrollY: unknown = view ? Reflect.get(view, 'scrollY') : 0
    const winScrollX =
      typeof rawScrollX === 'number' && Number.isFinite(rawScrollX) ? Math.abs(rawScrollX) : 0
    const winScrollY =
      typeof rawScrollY === 'number' && Number.isFinite(rawScrollY) ? Math.abs(rawScrollY) : 0
    const xOffscreen = bounds.right <= -500 && bounds.right + winScrollX <= -500
    const yOffscreen = bounds.bottom <= -500 && bounds.bottom + winScrollY <= -500
    if (!xOffscreen && !yOffscreen) return false
    const ancScroll = scrollOffsetsAbove(element)
    return (
      (xOffscreen && bounds.right + winScrollX + ancScroll.x <= -500) ||
      (yOffscreen && bounds.bottom + winScrollY + ancScroll.y <= -500)
    )
  }

  const isTinyClippedBox = (
    element: Element,
    style: CSSStyleDeclaration,
    hasRealLayout: boolean,
  ): boolean => {
    if (style.display === 'contents' || style.display === 'inline') return false
    const { x: ox, y: oy } = overflowAxes(style)
    if (!isHardClip(ox) || !isHardClip(oy)) return false
    const rect = rectOf(element)
    if (hasRealLayout) {
      return rect.width <= 1 && rect.height <= 1
    }
    const cssWidth = parsePx(style.width || cssProp(style, 'width'))
    const cssHeight = parsePx(style.height || cssProp(style, 'height'))
    if (cssWidth !== null && cssWidth <= 1 && cssHeight !== null && cssHeight <= 1) {
      return true
    }
    return rect.width <= 1 && rect.height <= 1 && (rect.width > 0 || rect.height > 0)
  }

  const hasNonZeroChildRect = (root: Element): boolean => {
    let budget = 32
    const check = (nodes: Iterable<Node>, depth: number): boolean => {
      for (const child of nodes) {
        if (--budget <= 0) return false
        if (!isElement(child)) continue
        const tag = child.tagName.toUpperCase()
        if (
          cursor.isCursor(child) ||
          tag === 'SCRIPT' ||
          tag === 'STYLE' ||
          tag === 'NOSCRIPT' ||
          tag === 'TEMPLATE' ||
          child.hasAttribute('inert')
        ) {
          continue
        }
        const childStyle = styleOf(child)
        if (
          childStyle.display === 'none' ||
          childStyle.contentVisibility === 'hidden' ||
          isOpacityHidden(childStyle)
        ) {
          continue
        }
        const visHidden = childStyle.visibility === 'hidden' || childStyle.visibility === 'collapse'
        if (!visHidden && childStyle.display !== 'contents') {
          const r = rectOf(child)
          if (r.width > 0 && r.height > 0 && (r.width > 1 || r.height > 1)) return true
        }
        if (
          child.shadowRoot &&
          depth < MAX_SHADOW_DEPTH &&
          check(child.shadowRoot.childNodes, depth + 1)
        ) {
          return true
        }
        if (check(child.childNodes, depth)) return true
      }
      return false
    }
    if (root.shadowRoot && check(root.shadowRoot.childNodes, 1)) return true
    return check(root.childNodes, 0)
  }

  const isTinyOrZeroInteractive = (
    element: Element,
    style: CSSStyleDeclaration,
    hasRealLayout: boolean,
  ): boolean => {
    if (style.display === 'contents') return false
    const rect = rectOf(element)
    if (hasRealLayout) {
      if (rect.width <= 0 || rect.height <= 0) {
        return !(style.display === 'inline' && hasNonZeroChildRect(element))
      }
      return rect.width <= 1 && rect.height <= 1
    }
    const cssWidth = parsePx(style.width || cssProp(style, 'width'))
    const cssHeight = parsePx(style.height || cssProp(style, 'height'))
    if (cssWidth !== null && cssWidth <= 1 && cssHeight !== null && cssHeight <= 1) {
      return true
    }
    const { x: ox, y: oy } = overflowAxes(style)
    if ((isHardClip(ox) && cssWidth === 0) || (isHardClip(oy) && cssHeight === 0)) {
      return true
    }
    return rect.width <= 1 && rect.height <= 1 && (rect.width > 0 || rect.height > 0)
  }

  const hasNegativeTabIndex = (element: Element): boolean => {
    const attr = element.getAttribute('tabindex')
    if (attr !== null) {
      const parsed = Number.parseInt(attr.trim(), 10)
      if (Number.isFinite(parsed) && parsed < 0) return true
    }
    if (
      isTag(element, 'input') ||
      isTag(element, 'button') ||
      isTag(element, 'select') ||
      isTag(element, 'textarea') ||
      isTag(element, 'a') ||
      isTag(element, 'summary')
    ) {
      const prop: unknown = Reflect.get(element, 'tabIndex')
      if (typeof prop === 'number' && prop < 0) return true
    }
    return false
  }

  const isAriaHiddenSuppressedInteractive = (element: Element, ariaHidden: boolean): boolean => {
    if (!ariaHidden) return false
    if (hasNegativeTabIndex(element)) return true
    return (isTag(element, 'input') && !isOverlayStyledInput(element)) || isTag(element, 'textarea')
  }

  type ZeroClip = 'none' | 'inflow' | 'positioned' | 'all'

  const resolveZeroClip = (style: CSSStyleDeclaration, inherited: ZeroClip): ZeroClip => {
    if (inherited === 'none' || inherited === 'all') return inherited
    const pos = style.position || 'static'
    if (inherited === 'inflow' && (pos === 'absolute' || pos === 'fixed')) return 'none'
    if (inherited === 'positioned' && pos === 'fixed') return 'none'
    return inherited
  }

  const computeNextZeroClip = (
    element: Element,
    style: CSSStyleDeclaration,
    effectiveZeroClip: ZeroClip,
    hasRealLayout: boolean,
  ): ZeroClip => {
    if (effectiveZeroClip === 'all') return 'all'
    if (effectiveZeroClip === 'inflow') {
      if (isFixedContainingBlock(style)) return 'all'
      const pos = style.position || 'static'
      return pos === 'static' ? 'inflow' : 'positioned'
    }
    if (effectiveZeroClip === 'positioned') {
      return isFixedContainingBlock(style) ? 'all' : 'positioned'
    }
    if (
      style.display === 'contents' ||
      style.display === 'inline' ||
      element.localName === 'html' ||
      element.localName === 'body'
    ) {
      return 'none'
    }
    const { x: ox, y: oy } = overflowAxes(style)
    const hardX = isHardClip(ox)
    const hardY = isHardClip(oy)
    if (!hardX && !hardY) return 'none'
    let zeroClipped: boolean
    if (hasRealLayout) {
      const rect = rectOf(element)
      zeroClipped = (hardX && rect.width <= 0) || (hardY && rect.height <= 0)
    } else {
      const cssWidth = hardX ? parsePx(style.width || cssProp(style, 'width')) : null
      const cssMaxWidth = hardX ? parsePx(style.maxWidth || cssProp(style, 'max-width')) : null
      const cssHeight = hardY ? parsePx(style.height || cssProp(style, 'height')) : null
      const cssMaxHeight = hardY ? parsePx(style.maxHeight || cssProp(style, 'max-height')) : null
      zeroClipped =
        (hardX && (cssWidth === 0 || cssMaxWidth === 0)) ||
        (hardY && (cssHeight === 0 || cssMaxHeight === 0))
    }
    if (!zeroClipped) return 'none'
    if (isFixedContainingBlock(style)) return 'all'
    const pos = style.position || 'static'
    return pos === 'static' ? 'inflow' : 'positioned'
  }

  let styleCache: WeakMap<Element, CSSStyleDeclaration> | null = null
  let rectCache: WeakMap<Element, DOMRect> | null = null
  let labelForCache: WeakMap<Document | ShadowRoot, Map<string, HTMLElement[]>> | null = null
  let visibleCache: WeakMap<Element, boolean> | null = null
  let ancestorHiddenCache: WeakMap<Element, boolean> | null = null

  function withPassCache<T>(fn: () => T): T {
    if (styleCache !== null) return fn()
    styleCache = new WeakMap<Element, CSSStyleDeclaration>()
    rectCache = new WeakMap<Element, DOMRect>()
    labelForCache = new WeakMap<Document | ShadowRoot, Map<string, HTMLElement[]>>()
    visibleCache = new WeakMap<Element, boolean>()
    ancestorHiddenCache = new WeakMap<Element, boolean>()
    try {
      return fn()
    } finally {
      styleCache = null
      rectCache = null
      labelForCache = null
      visibleCache = null
      ancestorHiddenCache = null
    }
  }

  function styleOf(element: Element): CSSStyleDeclaration {
    if (styleCache !== null) {
      const cached = styleCache.get(element)
      if (cached !== undefined) return cached
      const computed = getComputedStyle(element)
      styleCache.set(element, computed)
      return computed
    }
    return getComputedStyle(element)
  }

  function rectOf(element: Element): DOMRect {
    if (rectCache !== null) {
      const cached = rectCache.get(element)
      if (cached !== undefined) return cached
      const rect = element.getBoundingClientRect()
      rectCache.set(element, rect)
      return rect
    }
    return element.getBoundingClientRect()
  }

  function labelsForId(root: Document | ShadowRoot, id: string): readonly HTMLElement[] {
    if (id === '') return []
    if (labelForCache !== null) {
      let byFor = labelForCache.get(root)
      if (byFor === undefined) {
        byFor = new Map<string, HTMLElement[]>()
        for (const label of root.querySelectorAll('label')) {
          const forId = label.getAttribute('for')
          if (forId !== null && forId !== '') {
            const list = byFor.get(forId)
            if (list !== undefined) list.push(label)
            else byFor.set(forId, [label])
          }
        }
        labelForCache.set(root, byFor)
      }
      return byFor.get(id) ?? []
    }
    const found: HTMLElement[] = []
    for (const label of root.querySelectorAll('label')) {
      if (label.getAttribute('for') === id) found.push(label)
    }
    return found
  }

  function hasTextSecurity(element: Element): boolean {
    const security = cssProp(styleOf(element), '-webkit-text-security').toLowerCase()
    return security !== '' && security !== 'none'
  }

  const rectBounds = (
    rect: DOMRect,
  ): {
    left: number
    top: number
    right: number
    bottom: number
    width: number
    height: number
  } => {
    const left = Number.isFinite(rect.left) ? rect.left : rect.x
    const top = Number.isFinite(rect.top) ? rect.top : rect.y
    const right = Number.isFinite(rect.right) ? rect.right : left + rect.width
    const bottom = Number.isFinite(rect.bottom) ? rect.bottom : top + rect.height
    return { left, top, right, bottom, width: rect.width, height: rect.height }
  }

  const isSelfStyleHidden = (element: Element, style: CSSStyleDeclaration): boolean =>
    cursor.isCursor(element) ||
    element.getAttribute('aria-hidden') === 'true' ||
    element.hasAttribute('inert') ||
    style.display === 'none' ||
    style.visibility === 'hidden' ||
    style.visibility === 'collapse' ||
    isOpacityHidden(style)

  const isChainHidden = (element: Element, selfStyle: CSSStyleDeclaration): boolean => {
    const trail: Element[] = []
    let current: Element | null = element
    let hidden = false
    let truncated = false
    for (let hops = 0; current && hops <= MAX_ANCESTOR_HOPS; hops++) {
      if (ancestorHiddenCache !== null) {
        const cached = ancestorHiddenCache.get(current)
        if (cached !== undefined) {
          hidden = cached
          current = null
          break
        }
      }
      trail.push(current)
      const currentStyle = hops === 0 ? selfStyle : styleOf(current)
      if (isSelfStyleHidden(current, currentStyle)) {
        hidden = true
        current = null
        break
      }
      current = parentAcrossShadow(current)
    }
    if (current !== null) truncated = true
    if (ancestorHiddenCache !== null && (hidden || !truncated)) {
      for (const node of trail) ancestorHiddenCache.set(node, hidden)
    }
    return hidden
  }

  const isRenderedVisible = (element: Element): boolean => {
    if (visibleCache !== null) {
      const cached = visibleCache.get(element)
      if (cached !== undefined) return cached
    }
    const selfStyle = styleOf(element)
    let visible = !isChainHidden(element, selfStyle)
    if (visible && selfStyle.display !== 'contents') {
      const rect = rectOf(element)
      visible = rect.width > 0 && rect.height > 0
    }
    visibleCache?.set(element, visible)
    return visible
  }

  const isInvalidControl = (element: Element): boolean => {
    if (!isFormControl(element)) return false
    if (element.getAttribute('aria-invalid') === 'true') return true
    if (
      'validity' in element &&
      typeof element.validity === 'object' &&
      element.validity !== null &&
      'valid' in element.validity &&
      element.validity.valid === false &&
      safeMatches(element, ':user-invalid')
    ) {
      return true
    }
    return false
  }

  function errorMessageOf(element: Element): string {
    const root = element.getRootNode()
    if (isIdRoot(root)) {
      const ids = (element.getAttribute('aria-errormessage') ?? '')
        .split(/\s+/)
        .filter((id) => id !== '')
      const parts: string[] = []
      for (const id of ids) {
        const described = root.getElementById(id)
        if (!described || !isRenderedVisible(described)) continue
        const text = clean(described.textContent)
        if (text !== '') parts.push(text)
      }
      if (parts.length > 0) return parts.join(' ')
    }
    if ('validationMessage' in element && typeof element.validationMessage === 'string') {
      return clean(element.validationMessage)
    }
    return ''
  }

  const TRACKING_PARAMS = new Set(['fbclid', 'gclid', 'lipi', 'trackingid', 'trk', 'refid'])
  const isTrackingParam = (key: string): boolean => {
    const lower = key.toLowerCase()
    return lower.startsWith('utm_') || TRACKING_PARAMS.has(lower)
  }

  function compactHref(element: HTMLAnchorElement): string | null {
    const raw = (element.getAttribute('href') ?? '').trim()
    if (raw === '' || raw.startsWith('#')) return null
    const base = currentHref()
    try {
      const parsed = base !== '' ? new URL(raw, base) : new URL(raw)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
      for (const key of [...parsed.searchParams.keys()]) {
        if (isTrackingParam(key)) parsed.searchParams.delete(key)
      }
      if (base !== '') {
        const baseUrl = new URL(base)
        if (
          (baseUrl.protocol === 'http:' || baseUrl.protocol === 'https:') &&
          baseUrl.origin !== 'null' &&
          parsed.origin === baseUrl.origin
        ) {
          const relative = clean(`${parsed.pathname}${parsed.search}${parsed.hash}`)
          return relative !== '' ? short(relative) : null
        }
      }
      const full = clean(parsed.href)
      return full !== '' ? short(full) : null
    } catch {
      return null
    }
  }

  function hasModalContent(modal: Element): boolean {
    if (!isRenderedVisible(modal)) return false
    let nodes = 0
    const check = (node: Node, inheritedHidden: boolean): boolean => {
      if (++nodes > MAX_SCAN_NODES) return false
      if (node.nodeType === Node.TEXT_NODE) {
        return !inheritedHidden && clean(node.nodeValue) !== ''
      }
      if (!isElement(node)) return false
      if (cursor.isCursor(node) || SKIPPED.has(node.tagName.toUpperCase())) return false
      if (node.getAttribute('aria-hidden') === 'true' || node.hasAttribute('inert')) return false
      const style = styleOf(node)
      if (style.display === 'none' || isOpacityHidden(style)) return false
      const hidden =
        inheritedHidden || style.visibility === 'hidden' || style.visibility === 'collapse'
      if (node !== modal && !hidden && safeMatches(node, INTERACTIVE)) return true
      const children = node.shadowRoot
        ? node.shadowRoot.childNodes
        : isTag(node, 'slot') && node.assignedNodes().length > 0
          ? node.assignedNodes()
          : node.childNodes
      if (children.length === 0) {
        return !hidden && clean(node.textContent) !== ''
      }
      for (const child of children) {
        if (check(child, hidden)) return true
      }
      return false
    }
    return check(modal, false)
  }

  function modalZIndex(element: Element): number {
    let best = 0
    let found = false
    let current: Element | null = element
    while (current && current !== document.documentElement && current !== document.body) {
      const raw = styleOf(current).zIndex
      if (raw && raw !== 'auto') {
        const parsed = Number.parseInt(raw, 10)
        if (Number.isFinite(parsed) && (!found || parsed > best)) {
          best = parsed
          found = true
        }
      }
      current = parentAcrossShadow(current)
    }
    return best
  }

  function isCenteredBlockingDialog(element: Element, rect: DOMRect): boolean {
    const view = element.ownerDocument.defaultView
    if (!view || view.innerWidth <= 0 || view.innerHeight <= 0) return false
    const vw = view.innerWidth
    const vh = view.innerHeight
    const bounds = rectBounds(rect)
    const cx = vw / 2
    const cy = vh / 2
    const coversCenter =
      bounds.left <= cx && bounds.right >= cx && bounds.top <= cy && bounds.bottom >= cy
    const isLargeEnough = bounds.width >= 260 && bounds.height >= 160
    const isCookieBar = bounds.height < 180 && bounds.width > vw * 0.8
    const isDockedBottomRight =
      bounds.right >= vw - 24 && bounds.bottom >= vh - 24 && bounds.left > vw * 0.25
    return coversCenter && isLargeEnough && !isCookieBar && !isDockedBottomRight
  }

  function findActiveModal(): Element | null {
    const candidates = findElements('dialog,[role="dialog"],[role="alertdialog"]')
    let best: { element: Element; priority: number; zIndex: number; domIndex: number } | null = null
    for (let domIndex = 0; domIndex < candidates.length; domIndex++) {
      const element = candidates[domIndex]
      if (!element || !isRenderedVisible(element)) continue

      let inChrome = false
      let ancestor = parentAcrossShadow(element)
      for (let hops = 0; ancestor && hops < MAX_ANCESTOR_HOPS; hops++) {
        if (
          ancestor.localName === 'nav' ||
          ancestor.localName === 'header' ||
          ancestor.localName === 'footer'
        ) {
          inChrome = true
          break
        }
        ancestor = parentAcrossShadow(ancestor)
      }

      const rect = rectOf(element)
      const role = element.getAttribute('role')
      const isDialogRole = role === 'dialog' || role === 'alertdialog'
      let priority = 0
      if (isTag(element, 'dialog') && safeMatches(element, ':modal')) {
        priority = 3
      } else if (
        element.getAttribute('aria-modal') === 'true' &&
        (isDialogRole || (isTag(element, 'dialog') && element.hasAttribute('open')))
      ) {
        priority = 2
      } else if (!inChrome && isDialogRole && isCenteredBlockingDialog(element, rect)) {
        priority = 1
      }
      if (priority === 0 || !hasModalContent(element)) continue

      const zIndex = modalZIndex(element)
      if (
        best === null ||
        priority > best.priority ||
        (priority === best.priority && zIndex > best.zIndex) ||
        (priority === best.priority && zIndex === best.zIndex && domIndex > best.domIndex)
      ) {
        best = { element, priority, zIndex, domIndex }
      }
    }
    return best?.element ?? null
  }

  function modalTitleOf(modal: Element): string {
    const ariaLabel = clean(modal.getAttribute('aria-label'))
    if (ariaLabel !== '') return short(ariaLabel)
    const root = modal.getRootNode()
    if (isIdRoot(root)) {
      const labelledBy = clean(
        (modal.getAttribute('aria-labelledby') ?? '')
          .split(/\s+/)
          .map((id) => (id ? (root.getElementById(id)?.textContent ?? '') : ''))
          .join(' '),
      )
      if (labelledBy !== '') return short(labelledBy)
    }
    const heading = findElements('h1,h2,h3,[role="heading"]', modal).find((element) => {
      if (element === modal || cursor.isCursor(element)) return false
      const style = styleOf(element)
      return (
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        clean(element.textContent) !== ''
      )
    })
    const text = clean(heading?.textContent)
    return text !== '' ? short(text) : 'Dialog'
  }

  function ariaLabelledByOf(element: Element): string {
    const root = element.getRootNode()
    if (!isIdRoot(root)) return ''
    return clean(
      (element.getAttribute('aria-labelledby') ?? '')
        .split(/\s+/)
        .map((id) => (id ? (root.getElementById(id)?.textContent ?? '') : ''))
        .join(' '),
    )
  }

  const isContentEditable = (element: Element): boolean => {
    const attr = element.getAttribute('contenteditable')
    if (attr !== null) {
      const normalized = attr.toLowerCase()
      return normalized === '' || normalized === 'true' || normalized === 'plaintext-only'
    }
    const prop: unknown = Reflect.get(element, 'isContentEditable')
    if (typeof prop === 'boolean') return prop
    let ancestor = parentAcrossShadow(element)
    for (let hops = 0; ancestor && hops < MAX_ANCESTOR_HOPS; hops++) {
      const ancestorAttr = ancestor.getAttribute('contenteditable')
      if (ancestorAttr !== null) {
        const normalized = ancestorAttr.toLowerCase()
        return normalized === '' || normalized === 'true' || normalized === 'plaintext-only'
      }
      const ancestorProp: unknown = Reflect.get(ancestor, 'isContentEditable')
      if (typeof ancestorProp === 'boolean') return ancestorProp
      ancestor = parentAcrossShadow(ancestor)
    }
    return false
  }

  const isBlockedFocusRoot = (element: Element): boolean => {
    const isBody = element === element.ownerDocument.body || element.localName === 'body'
    if (isBody) return !isContentEditable(element)
    return element === element.ownerDocument.documentElement || element.localName === 'html'
  }

  const editingHostOf = (element: Element): Element => {
    let host = element
    let parent = parentAcrossShadow(host)
    for (
      let hops = 0;
      parent &&
      !isBlockedFocusRoot(parent) &&
      isContentEditable(parent) &&
      hops < MAX_ANCESTOR_HOPS;
      hops++
    ) {
      host = parent
      parent = parentAcrossShadow(host)
    }
    return host
  }

  const isCustomTextbox = (element: Element): boolean =>
    !isTag(element, 'input') &&
    !isTag(element, 'textarea') &&
    !isTag(element, 'select') &&
    (isContentEditable(element) || element.getAttribute('role') === 'textbox')

  function labelsOf(element: Element): Element[] {
    const out: Element[] = []
    const rawLabels: unknown = Reflect.get(element, 'labels')
    if (typeof rawLabels === 'object' && rawLabels !== null) {
      const length: unknown = Reflect.get(rawLabels, 'length')
      if (typeof length === 'number') {
        for (let index = 0; index < length; index++) {
          const item: unknown = Reflect.get(rawLabels, index)
          if (isElementValue(item)) out.push(item)
        }
      }
    }
    return out
  }

  const isFirstDirectSummary = (details: Element, child: Element): boolean => {
    if (!isTag(child, 'summary')) return false
    for (const node of details.childNodes) {
      if (isElement(node) && isTag(node, 'summary')) {
        return node === child
      }
    }
    return false
  }

  function hasVisibleLabel(element: Element, hasRealLayout: boolean): boolean {
    const candidates = labelsOf(element)
    if (candidates.length === 0) {
      const wrapping = element.closest('label')
      if (wrapping) candidates.push(wrapping)
      const id = element.id || element.getAttribute('id') || ''
      if (id !== '') {
        const root = element.getRootNode()
        if (isQueryRoot(root)) {
          for (const label of labelsForId(root, id)) {
            if (label !== wrapping) candidates.push(label)
          }
        }
      }
    }
    return candidates.some((label) => {
      let current: Element | null = label
      let effectiveOpacity = 1
      let childPos = styleOf(label).position || 'static'
      for (let hops = 0; current && hops <= MAX_ANCESTOR_HOPS; hops++) {
        const currentStyle = styleOf(current)
        if (
          isSelfStyleHidden(current, currentStyle) ||
          currentStyle.contentVisibility === 'hidden' ||
          isCssClipHidden(currentStyle) ||
          isOffscreenPositioned(current, currentStyle, hasRealLayout) ||
          isTinyClippedBox(current, currentStyle, hasRealLayout)
        ) {
          return false
        }
        const rawOpacity = Number.parseFloat(currentStyle.opacity || '1')
        if (Number.isFinite(rawOpacity)) {
          effectiveOpacity *= Math.max(0, Math.min(1, rawOpacity))
          if (effectiveOpacity <= 0.05) return false
        }
        if (hops > 0) {
          const clipped = computeNextZeroClip(current, currentStyle, 'none', hasRealLayout)
          if (
            clipped === 'all' ||
            (clipped === 'positioned' && childPos !== 'fixed') ||
            (clipped === 'inflow' && childPos !== 'absolute' && childPos !== 'fixed')
          ) {
            return false
          }
          const currentPos = currentStyle.position || 'static'
          if (childPos === 'fixed' && isFixedContainingBlock(currentStyle)) childPos = currentPos
          else if (
            childPos === 'absolute' &&
            (currentPos !== 'static' || isFixedContainingBlock(currentStyle))
          ) {
            childPos = currentPos
          } else if (childPos !== 'fixed' && childPos !== 'absolute') {
            childPos = currentPos
          }
        }
        const parent = parentAcrossShadow(current)
        if (
          parent &&
          isTag(parent, 'details') &&
          !parent.hasAttribute('open') &&
          !isFirstDirectSummary(parent, current)
        ) {
          return false
        }
        current = parent
      }
      if (current !== null) return false
      const labelStyle = styleOf(label)
      if (hasRealLayout && labelStyle.display !== 'contents') {
        const rect = rectOf(label)
        if (rect.width <= 1 || rect.height <= 1) return false
      }
      return true
    })
  }

  function associatedLabelText(element: Element): string {
    for (const label of labelsOf(element)) {
      const text = clean(label.textContent)
      if (text !== '') return text
    }
    if (!isCustomTextbox(element) && !isRangeWidget(element)) return ''
    const id = element.id || element.getAttribute('id') || ''
    if (id !== '') {
      const root = element.getRootNode()
      if (isQueryRoot(root)) {
        for (const label of labelsForId(root, id)) {
          const text = clean(label.textContent)
          if (text !== '') return text
        }
      }
    }
    const wrapping = element.closest('label')
    if (wrapping) {
      const text = textOutsideElement(wrapping, element)
      if (text !== '') return text
    }
    return ''
  }

  function endsWithSentinelBr(element: Element): boolean {
    let container: Element = element
    for (let depth = 0; depth < 8; depth++) {
      let found: Element | null = null
      for (let index = container.childNodes.length - 1; index >= 0; index--) {
        const child = container.childNodes[index]
        if (!child) continue
        if (child.nodeType === Node.TEXT_NODE) {
          if ((child.nodeValue ?? '') !== '') return false
          continue
        }
        if (isElement(child)) {
          found = child
          break
        }
        return false
      }
      if (!found) return false
      if (found.localName === 'br') return true
      container = found
    }
    return false
  }

  function customTextboxText(element: Element): string {
    const rawInner: unknown = Reflect.get(element, 'innerText')
    const raw = typeof rawInner === 'string' ? rawInner : element.textContent
    const normalized = raw.replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n')
    if (normalized.trim() === '') return ''
    if (normalized.endsWith('\n') && endsWithSentinelBr(element)) {
      return normalized.slice(0, -1)
    }
    return normalized
  }

  function isSecretCustomTextbox(element: Element): boolean {
    return (
      hasTextSecurity(element) || hasSensitiveAutocomplete(element) || hasSensitiveName(element)
    )
  }

  function isSecretRangeWidget(element: Element): boolean {
    if (isTag(element, 'input')) return isSecretInput(element) || hasSensitiveName(element)
    if (isTag(element, 'textarea')) return isSecretTextarea(element)
    return isSecretCustomTextbox(element)
  }

  function rangeWidgetValue(element: Element): string {
    const valueText = clean(element.getAttribute('aria-valuetext'))
    if (valueText !== '') return valueText
    const valueNow = clean(element.getAttribute('aria-valuenow'))
    if (valueNow !== '') return valueNow
    if (isTag(element, 'input') || isTag(element, 'textarea')) {
      const inputVal = clean(element.value)
      if (inputVal !== '') return inputVal
    }
    const visible = clean(customTextboxText(element))
    if (visible !== '') return visible
    const rawValue: unknown = Reflect.get(element, 'value')
    return typeof rawValue === 'string' ? clean(rawValue) : ''
  }

  function isOwnSensitiveField(element: Element): boolean {
    if (hasSensitiveAutocomplete(element) || hasTextSecurity(element)) return true
    if (isTag(element, 'input')) return isSecretInput(element) || hasSensitiveName(element)
    if (isTag(element, 'textarea')) return isSecretTextarea(element)
    if (isCustomTextbox(element)) return isSecretCustomTextbox(element)
    if (isRangeWidget(element)) return isSecretRangeWidget(element)
    return hasSensitiveName(element)
  }

  function isSensitiveField(element: Element): boolean {
    if (isOwnSensitiveField(element)) return true
    if (isContentEditable(element)) {
      let current = parentAcrossShadow(element)
      for (
        let hops = 0;
        current &&
        !isBlockedFocusRoot(current) &&
        isContentEditable(current) &&
        hops < MAX_ANCESTOR_HOPS;
        hops++
      ) {
        if (isOwnSensitiveField(current)) return true
        current = parentAcrossShadow(current)
      }
      if (current && !isBlockedFocusRoot(current) && isContentEditable(current)) return true
    }
    return false
  }

  function targetInputMode(element: Element): { inputMode: InputMode; selectBeforeKeys: boolean } {
    if (isSpinbutton(element)) {
      return { inputMode: 'keys', selectBeforeKeys: isNativeTextControl(element) }
    }
    if (isNativeTextControl(element) || isContentEditable(element)) {
      return { inputMode: 'insert', selectBeforeKeys: false }
    }
    return { inputMode: 'keys', selectBeforeKeys: false }
  }

  function hasDocumentLayout(): boolean {
    const rootEl: unknown = Reflect.get(document, 'documentElement')
    if (isElementValue(rootEl)) {
      const r = rectOf(rootEl)
      if (r.width > 0 || r.height > 0) return true
    }
    const bodyEl: unknown = Reflect.get(document, 'body')
    if (isElementValue(bodyEl)) {
      const r = rectOf(bodyEl)
      if (r.width > 0 || r.height > 0) return true
    }
    return false
  }

  function containerNameOf(element: Element): string {
    const candidates = [
      element.getAttribute('aria-label'),
      ariaLabelledByOf(element),
      element.getAttribute('title'),
    ]
    return short(candidates.map(clean).find((text) => text !== '') ?? '')
  }

  function nameOf(element: Element): string {
    const labelledBy = ariaLabelledByOf(element)
    const labelText = associatedLabelText(element)
    const button =
      isTag(element, 'input') && ['submit', 'button', 'reset'].includes(element.type)
        ? element.value
        : ''
    const customBox = isCustomTextbox(element)
    const rangeWidget = isRangeWidget(element)
    const own = isTag(element, 'select') || customBox || rangeWidget ? '' : element.textContent
    const candidates = [
      element.getAttribute('aria-label'),
      labelledBy,
      labelText,
      button,
      own,
      element.getAttribute('placeholder'),
      element.getAttribute('data-placeholder'),
      element.getAttribute('aria-placeholder'),
      element.getAttribute('title'),
      element.querySelector('img[alt]')?.getAttribute('alt'),
      element.getAttribute('name'),
    ]
    return short(candidates.map(clean).find((text) => text !== '') ?? '')
  }

  function describe(element: Element, includeUrls = false, isContainer = false): string {
    const facts: string[] = []
    const customBox = isCustomTextbox(element)
    const rangeWidget = isRangeWidget(element)
    const label =
      isContainer && !customBox && !rangeWidget ? containerNameOf(element) : nameOf(element)
    const combo = isCombobox(element)
    let role = element.getAttribute('role') ?? element.localName
    if (isTag(element, 'a')) role = 'link'
    let describedValue = false
    if (isTag(element, 'input')) {
      const type = inputTypeOf(element)
      const secret = isSecretInput(element)
      if (combo) {
        role = 'combobox'
        facts.push('pick from list')
      } else if (
        rangeWidget &&
        !secret &&
        !['checkbox', 'radio', 'file', 'submit', 'button', 'reset', 'image', 'hidden'].includes(
          type,
        )
      ) {
        role = isSpinbutton(element) ? 'spinbutton' : 'slider'
      } else {
        role = `input:${type}`
      }
      if (type === 'checkbox' || type === 'radio') {
        if (element.checked) facts.push('checked')
        describedValue = true
      } else if (secret) {
        // A password is never read back, only whether there is one.
        if (element.value || (rangeWidget && rangeWidgetValue(element) !== '')) {
          facts.push(type === 'password' ? 'filled' : 'value "[hidden password]"')
        }
        describedValue = true
      } else if (['submit', 'button', 'reset', 'file', 'image', 'hidden'].includes(type)) {
        describedValue = true
      } else if (!rangeWidget && element.value) {
        facts.push(`value "${short(element.value)}"`)
        describedValue = true
      }
    } else if (combo) {
      role = 'combobox'
      facts.push('pick from list')
    }
    if (!describedValue && rangeWidget) {
      const secret = isSecretRangeWidget(element)
      const val = rangeWidgetValue(element)
      if (val !== '') {
        facts.push(secret ? 'filled' : `value "${short(val)}"`)
      }
      if (!secret) {
        const parseFiniteBound = (raw: string | null): string => {
          if (raw === null) return ''
          const trimmed = raw.trim()
          if (
            trimmed === '' ||
            trimmed.length > 32 ||
            !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed)
          ) {
            return ''
          }
          return Number.isFinite(Number(trimmed)) ? trimmed : ''
        }
        const min = parseFiniteBound(element.getAttribute('aria-valuemin'))
        const max = parseFiniteBound(element.getAttribute('aria-valuemax'))
        if (min !== '' && max !== '') facts.push(`range ${min}..${max}`)
        else if (min !== '') facts.push(`min ${min}`)
        else if (max !== '') facts.push(`max ${max}`)
      }
      describedValue = true
    }
    if (!describedValue && isTag(element, 'textarea') && element.value) {
      facts.push(isSecretTextarea(element) ? 'filled' : `value "${short(element.value)}"`)
      describedValue = true
    }
    if (!describedValue && customBox) {
      const text = clean(customTextboxText(element))
      if (text !== '') {
        facts.push(isSecretCustomTextbox(element) ? 'filled' : `value "${short(text)}"`)
      }
    }
    if (isTag(element, 'select')) {
      facts.push(`selected "${clean(element.selectedOptions[0]?.textContent)}"`)
      const allOptions = [...element.options]
      const options = allOptions.slice(0, 30).map((option) => clean(option.textContent))
      const extra = allOptions.length > 30 ? ` (+${allOptions.length - 30} more)` : ''
      facts.push(`options ${options.join(' | ')}${extra}`)
    }
    for (const state of ['checked', 'selected', 'expanded', 'pressed']) {
      const value = element.getAttribute(`aria-${state}`)
      if (value === 'true' || (state === 'expanded' && value === 'false')) {
        facts.push(value === 'true' ? state : 'collapsed')
      }
    }
    if (isInvalidControl(element)) {
      facts.push('invalid')
      const message = errorMessageOf(element)
      if (message !== '') facts.push(`error "${short(message)}"`)
    }
    if (element.getAttribute('draggable') === 'true') facts.push('draggable')
    if (safeMatches(element, ':disabled,[aria-disabled="true"]')) facts.push('disabled')
    const href = includeUrls && isTag(element, 'a') ? compactHref(element) : null
    const suffix = href !== null ? ` -> ${href}` : ''
    const head =
      isContainer && !customBox && !rangeWidget && label === '' ? role : `${role} "${label}"`
    return `${head}${facts.length > 0 ? ` (${facts.join(', ')})` : ''}${suffix}`
  }

  function readFrame(options?: FrameReadOptions): FrameReadResult {
    return withPassCache(() => {
      const scope: ReadScope = options?.scope ?? 'auto'
      const includeUrls = options?.includeUrls ?? false
      const startRef = options?.startRef ?? 1
      const deferFrames = options?.deferFrames === true
      const frameNonce = options?.frameNonce ?? ''
      const maxNodes = options?.maxNodes ?? MAX_SCAN_NODES
      const plain = options?.plain === true
      let rows = 0
      const nextRefs: Element[] | null = options?.preserveRefs === true ? null : []
      if (nextRefs !== null) refs = nextRefs
      let refCount = 0
      let visited = 0
      const lines: FrameReadLine[] = []
      const frames: string[] = []
      let line = ''
      let dedupFloor = 0
      let partial = false
      const pushLine = (text: string, lineRefs: number[] = [], dedup = false): void => {
        const safe = text.replace(/\0/g, '')
        if (
          dedup &&
          lineRefs.length === 0 &&
          lines.length > dedupFloor &&
          lines[lines.length - 1]?.refs.length === 0 &&
          lines[lines.length - 1]?.text === safe
        ) {
          return
        }
        lines.push({ text: safe, refs: lineRefs })
      }
      const flush = (): void => {
        const cleaned = clean(line)
        // Equal lines of a code written one character in each cell are all kept.
        if (cleaned) pushLine(rows > 0 ? `${ROW}${cleaned}` : cleaned, [], !plain)
        line = ''
      }
      const activeModal = scope === 'page' ? null : findActiveModal()
      const hasRealLayout = hasDocumentLayout()

      const canWrapOverlayInputs = (element: Element): boolean =>
        !isTag(element, 'input') &&
        !isTag(element, 'textarea') &&
        !isTag(element, 'select') &&
        !isTag(element, 'button')

      const collectVisibleOverlayInputs = (
        container: Element,
        rootAriaHidden: boolean,
        chargeVisited: boolean,
      ): Element[] => {
        const found: Element[] = []
        let budget = 64
        const scan = (nodes: Iterable<Node>, ariaHidden: boolean, depth: number): void => {
          for (const child of nodes) {
            if (--budget <= 0 || (chargeVisited && visited >= maxNodes)) return
            if (!isElement(child)) continue
            if (chargeVisited && ++visited > maxNodes) return
            if (cursor.isCursor(child) || SKIPPED.has(child.tagName.toUpperCase())) continue
            if (child.hasAttribute('inert')) continue
            const style = styleOf(child)
            if (style.display === 'none' || style.contentVisibility === 'hidden') continue
            const childAriaHidden = ariaHidden || child.getAttribute('aria-hidden') === 'true'
            if (isOverlayStyledInput(child)) {
              if (
                style.visibility !== 'hidden' &&
                style.visibility !== 'collapse' &&
                !isAriaHiddenSuppressedInteractive(child, childAriaHidden) &&
                hasVisibleLabel(child, hasRealLayout)
              ) {
                found.push(child)
              }
              continue
            }
            if (isTag(child, 'details') && !child.hasAttribute('open')) continue
            if (child.shadowRoot && depth < MAX_SHADOW_DEPTH) {
              scan(child.shadowRoot.childNodes, childAriaHidden, depth + 1)
            }
            const nextNodes =
              isTag(child, 'slot') && child.assignedNodes().length > 0
                ? child.assignedNodes()
                : child.childNodes
            scan(nextNodes, childAriaHidden, depth)
          }
        }
        if (container.shadowRoot) {
          scan(container.shadowRoot.childNodes, rootAriaHidden, 1)
        }
        const rootChildren =
          isTag(container, 'slot') && container.assignedNodes().length > 0
            ? container.assignedNodes()
            : container.childNodes
        scan(rootChildren, rootAriaHidden, 0)
        return found
      }

      const emitVisibleOverlayInputs = (container: Element, ariaHidden: boolean): void => {
        // A `plain` read is the text of a message: it has no fields and no words of the browser.
        if (plain) return
        for (const overlay of collectVisibleOverlayInputs(container, ariaHidden, true)) {
          flush()
          refCount++
          const globalRef = startRef + refCount - 1
          nextRefs?.push(overlay)
          pushLine(`[${globalRef}] ${describe(overlay, includeUrls, false)}`, [globalRef])
        }
      }

      const hasInteractiveOrFrameDescendant = (
        root: Element,
        rootAriaHidden: boolean,
        rootOpacity: number,
        rootZeroClip: ZeroClip,
      ): boolean => {
        let budget = 256
        const checkChildren = (
          nodes: Iterable<Node>,
          ariaHidden: boolean,
          parentOpacity: number,
          zeroClip: ZeroClip,
          depth: number,
        ): boolean => {
          for (const child of nodes) {
            if (--budget <= 0) return true
            if (!isElement(child)) continue
            if (cursor.isCursor(child) || SKIPPED.has(child.tagName.toUpperCase())) continue
            if (child.hasAttribute('inert')) continue
            if (isTag(child, 'input') && inputTypeOf(child) === 'hidden') continue
            const style = styleOf(child)
            if (style.display === 'none' || style.contentVisibility === 'hidden') continue
            const overlayInput = isOverlayStyledInput(child)
            const rawOpacity = Number.parseFloat(style.opacity || '1')
            const selfOpacity = Number.isFinite(rawOpacity)
              ? Math.max(0, Math.min(1, rawOpacity))
              : 1
            const effectiveOpacity = parentOpacity * selfOpacity
            const childAriaHidden = ariaHidden || child.getAttribute('aria-hidden') === 'true'
            if (effectiveOpacity <= 0.05 && (parentOpacity <= 0.05 || !overlayInput)) {
              if (
                canWrapOverlayInputs(child) &&
                collectVisibleOverlayInputs(child, childAriaHidden, false).length > 0
              ) {
                return true
              }
              continue
            }

            const effectiveZeroClip = resolveZeroClip(style, zeroClip)
            const cssClipHidden = isCssClipHidden(style)
            const offscreenHidden = isOffscreenPositioned(child, style, hasRealLayout)
            const tinyClipped = isTinyClippedBox(child, style, hasRealLayout)
            let overlayLabelChecked: boolean | undefined
            const hasOverlayLabel = (): boolean => {
              overlayLabelChecked ??= overlayInput && hasVisibleLabel(child, hasRealLayout)
              return overlayLabelChecked
            }

            if (overlayInput) {
              if ((cssClipHidden || offscreenHidden || tinyClipped) && !hasOverlayLabel()) continue
            } else if (cssClipHidden || offscreenHidden || tinyClipped) {
              if (
                canWrapOverlayInputs(child) &&
                collectVisibleOverlayInputs(child, childAriaHidden, false).length > 0
              ) {
                return true
              }
              continue
            }

            const selfVisHidden = style.visibility === 'hidden' || style.visibility === 'collapse'
            const selfHidden = selfVisHidden || (effectiveZeroClip !== 'none' && !hasOverlayLabel())
            const nextZeroClip = computeNextZeroClip(child, style, effectiveZeroClip, hasRealLayout)

            if (isTag(child, 'details') && !child.hasAttribute('open')) {
              for (const detailsChild of child.childNodes) {
                if (isElement(detailsChild) && isTag(detailsChild, 'summary')) {
                  if (
                    checkChildren(
                      [detailsChild],
                      childAriaHidden,
                      effectiveOpacity,
                      nextZeroClip,
                      depth,
                    )
                  ) {
                    return true
                  }
                  break
                }
              }
              continue
            }

            if (!selfHidden) {
              if (isTag(child, 'iframe')) return true
              if (safeMatches(child, INTERACTIVE)) {
                const suppressed =
                  isAriaHiddenSuppressedInteractive(child, childAriaHidden) ||
                  (isTinyOrZeroInteractive(child, style, hasRealLayout) && !hasOverlayLabel())
                if (!suppressed) return true
              }
            }

            if (nextZeroClip === 'all') {
              if (collectVisibleOverlayInputs(child, childAriaHidden, false).length > 0) {
                return true
              }
              continue
            }
            if (
              child.shadowRoot &&
              depth < MAX_SHADOW_DEPTH &&
              checkChildren(
                child.shadowRoot.childNodes,
                childAriaHidden,
                effectiveOpacity,
                nextZeroClip,
                depth + 1,
              )
            ) {
              return true
            }
            const nextNodes =
              isTag(child, 'slot') && child.assignedNodes().length > 0
                ? child.assignedNodes()
                : child.childNodes
            if (checkChildren(nextNodes, childAriaHidden, effectiveOpacity, nextZeroClip, depth)) {
              return true
            }
          }
          return false
        }

        if (
          root.shadowRoot &&
          checkChildren(root.shadowRoot.childNodes, rootAriaHidden, rootOpacity, rootZeroClip, 1)
        ) {
          return true
        }
        const rootChildren =
          isTag(root, 'slot') && root.assignedNodes().length > 0
            ? root.assignedNodes()
            : root.childNodes
        return checkChildren(rootChildren, rootAriaHidden, rootOpacity, rootZeroClip, 0)
      }

      const walk = (
        node: Node,
        inAlert: boolean,
        inAriaHidden: boolean,
        parentOpacity: number,
        textHidden: boolean,
        zeroClip: ZeroClip,
      ): void => {
        if (visited >= maxNodes) return
        if (node.nodeType === Node.TEXT_NODE) {
          if (!textHidden && zeroClip === 'none') {
            const text = node.nodeValue ?? ''
            line += plain ? text.replaceAll(ROW, '') : text
          }
          return
        }
        if (!isElement(node)) return
        if (++visited > maxNodes) return
        const element = node
        if (cursor.isCursor(element) || SKIPPED.has(element.tagName.toUpperCase())) return
        if (element.hasAttribute('inert')) return
        if (isTag(element, 'input') && inputTypeOf(element) === 'hidden') return
        const style = styleOf(element)
        if (style.display === 'none' || style.contentVisibility === 'hidden') return
        if (plain) {
          if (element.localName === 'br') flush()
          // What a field holds is not text of the message.
          if (['br', 'input', 'textarea', 'select'].includes(element.localName)) return
          if (isCustomTextbox(element) && isSecretCustomTextbox(element)) return
          if (isRangeWidget(element) && isSecretRangeWidget(element)) return
        }

        const overlayInput = isOverlayStyledInput(element)
        const rawOpacity = Number.parseFloat(style.opacity || '1')
        const selfOpacity = Number.isFinite(rawOpacity) ? Math.max(0, Math.min(1, rawOpacity)) : 1
        const effectiveOpacity = parentOpacity * selfOpacity
        const ariaHidden = inAriaHidden || element.getAttribute('aria-hidden') === 'true'
        if (effectiveOpacity <= 0.05 && (parentOpacity <= 0.05 || !overlayInput)) {
          if (canWrapOverlayInputs(element)) {
            emitVisibleOverlayInputs(element, ariaHidden)
          }
          return
        }

        const effectiveZeroClip = resolveZeroClip(style, zeroClip)
        const cssClipHidden = isCssClipHidden(style)
        const offscreenHidden = isOffscreenPositioned(element, style, hasRealLayout)
        const tinyClipped = isTinyClippedBox(element, style, hasRealLayout)
        let overlayLabelChecked: boolean | undefined
        const hasOverlayLabel = (): boolean => {
          overlayLabelChecked ??= overlayInput && hasVisibleLabel(element, hasRealLayout)
          return overlayLabelChecked
        }

        if (overlayInput) {
          if ((cssClipHidden || offscreenHidden || tinyClipped) && !hasOverlayLabel()) return
        } else if (cssClipHidden || offscreenHidden || tinyClipped) {
          if (canWrapOverlayInputs(element)) {
            emitVisibleOverlayInputs(element, ariaHidden)
          }
          return
        }

        const selfVisHidden = style.visibility === 'hidden' || style.visibility === 'collapse'
        const selfHiddenByVisOrClip =
          selfVisHidden || (effectiveZeroClip !== 'none' && !hasOverlayLabel())
        if (selfHiddenByVisOrClip && element.childElementCount === 0 && !element.shadowRoot) {
          return
        }
        const nextZeroClip = computeNextZeroClip(element, style, effectiveZeroClip, hasRealLayout)

        if (isTag(element, 'details') && !element.hasAttribute('open')) {
          const detailsBlock =
            !selfHiddenByVisOrClip &&
            !style.display.startsWith('inline') &&
            style.display !== 'contents'
          if (detailsBlock) flush()
          for (const child of element.childNodes) {
            if (visited >= maxNodes) break
            if (isElement(child) && isTag(child, 'summary')) {
              walk(child, inAlert, ariaHidden, effectiveOpacity, selfVisHidden, nextZeroClip)
              break
            }
          }
          if (detailsBlock && style.display !== 'table-cell') flush()
          return
        }

        if (isTag(element, 'iframe')) {
          if (selfHiddenByVisOrClip) return
          flush()
          if (deferFrames) {
            const frameId = frameIds.get(element)
            if (frameId !== undefined && frameNonce !== '') {
              frames.push(frameId)
              lines.push({ text: `\0FRESTA_FRAME_${frameNonce}:${frameId}\0`, refs: [] })
              dedupFloor = lines.length
            } else {
              partial = true
            }
            return
          }
          const inner = element.contentDocument
          if (inner) walk(inner.documentElement, inAlert, false, 1, false, 'none')
          else pushLine(`[frame from another site: ${short(element.src)}, use a screenshot]`)
          return
        }

        const rawInteractive =
          !selfHiddenByVisOrClip && element !== activeModal && safeMatches(element, INTERACTIVE)
        const suppressedByAriaHidden =
          rawInteractive && isAriaHiddenSuppressedInteractive(element, ariaHidden)
        if (
          suppressedByAriaHidden &&
          (isTag(element, 'input') ||
            isTag(element, 'textarea') ||
            isTag(element, 'select') ||
            isTag(element, 'button') ||
            (element.childElementCount === 0 && !element.shadowRoot))
        ) {
          return
        }
        const suppressedBySize =
          rawInteractive &&
          !suppressedByAriaHidden &&
          isTinyOrZeroInteractive(element, style, hasRealLayout) &&
          !hasOverlayLabel()
        if (
          suppressedBySize &&
          (isTag(element, 'input') ||
            isTag(element, 'textarea') ||
            isTag(element, 'select') ||
            isTag(element, 'button') ||
            (element.childElementCount === 0 && !element.shadowRoot))
        ) {
          return
        }
        const isInteractive =
          !plain && rawInteractive && !suppressedByAriaHidden && !suppressedBySize

        if (
          element.getAttribute('aria-hidden') === 'true' &&
          !isInteractive &&
          !hasInteractiveOrFrameDescendant(element, true, effectiveOpacity, nextZeroClip)
        ) {
          return
        }

        const enteringAlert =
          !plain &&
          !inAlert &&
          !selfHiddenByVisOrClip &&
          (element.getAttribute('role') === 'alert' ||
            element.getAttribute('aria-live') === 'assertive') &&
          isRenderedVisible(element) &&
          clean(element.textContent) !== ''
        let alertStart = -1
        if (enteringAlert) {
          flush()
          alertStart = lines.length
          dedupFloor = alertStart
        }

        const block =
          !selfHiddenByVisOrClip &&
          !style.display.startsWith('inline') &&
          style.display !== 'contents'
        // shortcut: rows of a list are known by these; add what another webmail uses.
        const isRow = plain && safeMatches(element, '[role="row"],[role="option"],li a[href]')
        if (isRow) {
          flush()
          rows++
        }
        // "483920" and a button "Copy", or an inline box, beside it are two words, not one.
        const gap = plain && (rawInteractive || style.display.startsWith('inline-')) ? ' ' : ''
        line += gap
        let shouldWalkChildren = true
        if (isInteractive) {
          flush()
          refCount++
          const globalRef = startRef + refCount - 1
          nextRefs?.push(element)
          // Secret textboxes never descend into child spans/buttons; plain controls are already described.
          if (
            isTag(element, 'input') ||
            isTag(element, 'textarea') ||
            (isCustomTextbox(element) && isSecretCustomTextbox(element)) ||
            (isRangeWidget(element) && isSecretRangeWidget(element)) ||
            (!element.shadowRoot &&
              !hasInteractiveOrFrameDescendant(element, ariaHidden, effectiveOpacity, nextZeroClip))
          ) {
            shouldWalkChildren = false
          }
          pushLine(`[${globalRef}] ${describe(element, includeUrls, shouldWalkChildren)}`, [
            globalRef,
          ])
        } else if (block) {
          flush()
        }

        if (shouldWalkChildren) {
          if (nextZeroClip === 'all') {
            emitVisibleOverlayInputs(element, ariaHidden)
          } else {
            if (plain) {
              if (style.display === 'table-cell') line += ' '
            } else if (!selfHiddenByVisOrClip) {
              if (/^H[1-6]$/.test(element.tagName)) {
                line += `${'#'.repeat(Number(element.tagName[1]))} `
              }
              if (element.localName === 'li') line += '- '
              if (element.localName === 'td' || element.localName === 'th') line += ' | '
              if (isTag(element, 'img') && element.alt) line += ` [image: ${short(element.alt)}] `
            }

            const children = element.shadowRoot
              ? element.shadowRoot.childNodes
              : isTag(element, 'slot') && element.assignedNodes().length > 0
                ? element.assignedNodes()
                : element.childNodes
            for (const child of children) {
              if (visited >= maxNodes) break
              walk(
                child,
                inAlert || enteringAlert,
                ariaHidden,
                effectiveOpacity,
                selfVisHidden,
                nextZeroClip,
              )
            }
          }
          if (block && style.display !== 'table-cell') flush()
        }
        line += gap
        if (isRow) {
          flush()
          rows--
        }

        if (enteringAlert) {
          flush()
          if (lines.length > alertStart) {
            let targetIndex = -1
            for (let index = alertStart; index < lines.length; index++) {
              const candidate = lines[index]
              if (candidate !== undefined && !candidate.text.startsWith('[')) {
                targetIndex = index
                break
              }
            }
            const index = targetIndex === -1 ? alertStart : targetIndex
            const existing = lines[index]
            if (existing !== undefined && !existing.text.startsWith('[ALERT] ')) {
              lines[index] = { text: `[ALERT] ${existing.text}`, refs: existing.refs }
            }
          }
        }
      }

      if (activeModal) {
        pushLine(`[MODAL OPEN: "${modalTitleOf(activeModal)}"]`)
        walk(activeModal, false, false, 1, false, 'none')
        flush()
        pushLine(
          '(Background page hidden while modal is open — close or submit it first, or call read_page with scope: "page".)',
        )
        return { text: lines.map((entry) => entry.text).join('\n'), lines, refCount, frames }
      }
      if (scope === 'modal') {
        pushLine('(No modal open — showing full page.)')
      }
      walk(document.documentElement, false, false, 1, false, 'none')
      flush()
      const text = lines.map((entry) => entry.text).join('\n')
      if (plain) partial ||= visited >= maxNodes
      return { text, lines, refCount, frames, ...(partial ? { partial } : {}) }
    })
  }

  function read(options?: ReadOptions): string {
    return readFrame(options).text
  }

  interface PointRoot {
    elementFromPoint: (x: number, y: number) => Element | null
  }
  interface AimResult extends Point {
    hit: Element | null
    reached: boolean
    scrollTo: Element
  }

  const isPointRoot = (node: Node): node is Node & PointRoot =>
    'elementFromPoint' in node && typeof node.elementFromPoint === 'function'

  const isToggleInput = (element: Element): element is HTMLInputElement =>
    isTag(element, 'input') && (element.type === 'radio' || element.type === 'checkbox')

  function toggleStateOf(element: Element): ToggleState | null {
    if (isToggleInput(element)) {
      const kind: ToggleKind =
        element.type === 'checkbox' && element.getAttribute('role') === 'switch'
          ? 'switch'
          : element.type === 'radio'
            ? 'radio'
            : 'checkbox'
      return { kind, checked: element.checked }
    }
    const role = element.getAttribute('role')
    if (role === 'radio' || role === 'checkbox' || role === 'switch') {
      const ariaChecked = element.getAttribute('aria-checked')
      if (ariaChecked === 'true' || ariaChecked === 'false') {
        return { kind: role, checked: ariaChecked === 'true' }
      }
    }
    return null
  }

  function toggleState(ref: number): ToggleState | null {
    const element = refs[ref - 1]
    if (!element?.isConnected || element.ownerDocument.defaultView === null) return null
    return toggleStateOf(element)
  }

  /** Deepest focused control strictly inside this document (open shadow roots only, never piercing frames). */
  function localActiveControl(): Element | null {
    const hasDocFocus = typeof document.hasFocus === 'function' ? document.hasFocus() : true
    if (!hasDocFocus) return null
    let active = document.activeElement
    while (active) {
      if (isEmbeddedFrameElement(active)) return null
      const deeper = active.shadowRoot?.activeElement
      if (!deeper || deeper === active) break
      active = deeper
    }
    if (!active?.isConnected || isBlockedFocusRoot(active)) return null
    return active
  }

  function fieldValue(ref?: number): string | null {
    const element =
      typeof ref === 'number'
        ? ref > 0
          ? refs[ref - 1]
          : undefined
        : (localActiveControl() ?? undefined)
    if (!element?.isConnected || isSensitiveField(element)) return null
    if (isRangeWidget(element)) {
      return isSecretRangeWidget(element) ? null : rangeWidgetValue(element)
    }
    if (isTag(element, 'textarea')) return isSecretTextarea(element) ? null : element.value
    if (isTag(element, 'input')) {
      if (isSecretInput(element)) return null
      const type = inputTypeOf(element)
      if (
        ['checkbox', 'radio', 'file', 'submit', 'button', 'reset', 'image', 'hidden'].includes(type)
      ) {
        return null
      }
      return element.value
    }
    if (isCustomTextbox(element)) {
      if (isSecretCustomTextbox(element)) return null
      return customTextboxText(element)
    }
    return null
  }

  const isDirectlyHittable = (input: HTMLInputElement, box: DOMRect): boolean => {
    if (box.width <= 2 || box.height <= 2) return false
    const style = getComputedStyle(input)
    return (
      style.display !== 'none' && style.visibility !== 'hidden' && style.pointerEvents !== 'none'
    )
  }

  const associatedLabels = (input: HTMLInputElement): HTMLLabelElement[] => {
    const candidates: HTMLLabelElement[] = []
    if (input.labels) {
      for (const label of input.labels) candidates.push(label)
    }
    if (candidates.length === 0) {
      const wrapping = input.closest('label')
      if (wrapping && (wrapping.control === null || wrapping.control === input)) {
        candidates.push(wrapping)
      }
    }
    return candidates.filter((label) => {
      const box = label.getBoundingClientRect()
      if (box.width <= 2 || box.height <= 2) return false
      const style = getComputedStyle(label)
      return (
        style.display !== 'none' && style.visibility !== 'hidden' && style.pointerEvents !== 'none'
      )
    })
  }

  const isInteractiveOther = (hit: Element, control: Element): boolean => {
    const inner = hit.closest(
      'a[href],button,select,textarea,input,[role="button"],[role="link"],[role="spinbutton"],summary,[contenteditable]:not([contenteditable="false"])',
    )
    return inner !== null && inner !== control
  }

  const isTopLayer = (element: Element): boolean =>
    safeMatches(element, ':modal') || safeMatches(element, ':popover-open')

  const isDialogElement = (element: Element): boolean => {
    if (element.localName === 'dialog' || element.getAttribute('aria-modal') === 'true') return true
    const role = element.getAttribute('role')
    return role === 'dialog' || role === 'alertdialog'
  }

  function clippingAxes(
    ancestor: Element,
    ownerDoc: Document,
    style = getComputedStyle(ancestor),
  ): { x: boolean; y: boolean } {
    if (style.display === 'contents') return { x: false, y: false }
    const { x: ox, y: oy } = overflowAxes(style)
    const hasPaintContain =
      /\b(paint|strict|content)\b/.test(style.contain || 'none') ||
      style.contentVisibility === 'auto' ||
      style.contentVisibility === 'hidden'
    let x = isClipOverflow(ox) || hasPaintContain
    let y = isClipOverflow(oy) || hasPaintContain
    const isDocBody =
      ancestor === ownerDoc.body ||
      (ancestor.localName === 'body' && parentAcrossShadow(ancestor) === ownerDoc.documentElement)
    if (isDocBody && !hasPaintContain) {
      const docEl: unknown = Reflect.get(ownerDoc, 'documentElement')
      if (isElementValue(docEl)) {
        const docOverflow = overflowAxes(getComputedStyle(docEl))
        if (docOverflow.x === 'visible' && docOverflow.y === 'visible') {
          x = false
          y = false
        }
      }
    }
    return { x, y }
  }

  const inTopViewport = (element: Element, x: number, y: number, localOnly = false): Point => {
    if (localOnly) return { x, y }
    let px = x
    let py = y
    const ownView: unknown = Reflect.get(globalThis, 'window')
    for (
      let view: Window | null = element.ownerDocument.defaultView;
      view && view !== ownView && view.frameElement;
      view = view.parent
    ) {
      const frame = view.frameElement.getBoundingClientRect()
      px += frame.x
      py += frame.y
    }
    return { x: px, y: py }
  }

  const isInViewport = (element: Element, x: number, y: number): boolean => {
    const view = element.ownerDocument.defaultView
    if (!view) return false
    return x >= 0 && y >= 0 && x <= view.innerWidth && y <= view.innerHeight
  }

  function isPointInsideClipAncestors(element: Element, x: number, y: number): boolean {
    if (!isInViewport(element, x, y)) return false
    if (isTopLayer(element)) return true

    const ownerDoc = element.ownerDocument
    const docEl = ownerDoc.documentElement
    const selfPos = getComputedStyle(element).position || 'static'
    let containingMode: 'normal' | 'positioned' | 'fixed' =
      selfPos === 'fixed' ? 'fixed' : selfPos === 'absolute' ? 'positioned' : 'normal'

    let ancestor = parentAcrossShadow(element)
    for (let hops = 0; ancestor && ancestor !== docEl && hops < MAX_ANCESTOR_HOPS; hops++) {
      const style = getComputedStyle(ancestor)
      if (style.display === 'contents') {
        ancestor = parentAcrossShadow(ancestor)
        continue
      }
      const pos = style.position || 'static'
      const fixedCb = isFixedContainingBlock(style)

      if (containingMode === 'fixed' && !fixedCb) {
        if (isTopLayer(ancestor)) return true
        ancestor = parentAcrossShadow(ancestor)
        continue
      }
      if (containingMode === 'positioned' && pos === 'static' && !fixedCb) {
        if (isTopLayer(ancestor)) return true
        ancestor = parentAcrossShadow(ancestor)
        continue
      }

      const clips = clippingAxes(ancestor, ownerDoc, style)
      if (clips.x || clips.y) {
        const r = rectBounds(ancestor.getBoundingClientRect())
        if (clips.x && (r.width <= 0 || x < r.left || x > r.right)) return false
        if (clips.y && (r.height <= 0 || y < r.top || y > r.bottom)) return false
      }

      if (isTopLayer(ancestor)) return true
      containingMode = pos === 'fixed' ? 'fixed' : pos === 'absolute' ? 'positioned' : 'normal'
      ancestor = parentAcrossShadow(ancestor)
    }
    return true
  }

  function isAllowedAncestorHit(hit: Element, element: Element): boolean {
    const ownerDoc = element.ownerDocument
    if (
      hit === ownerDoc.body ||
      hit === ownerDoc.documentElement ||
      hit.localName === 'body' ||
      hit.localName === 'html' ||
      isDialogElement(hit) ||
      isDialogElement(element) ||
      (isTag(hit, 'label') && Boolean(hit.control) && hit.control !== element)
    ) {
      return false
    }
    const hitOverflow = overflowAxes(getComputedStyle(hit))
    if (isScrollOverflow(hitOverflow.x) || isScrollOverflow(hitOverflow.y)) {
      return false
    }
    let current = parentAcrossShadow(element)
    for (let hops = 0; current && current !== hit && hops < MAX_ANCESTOR_HOPS; hops++) {
      if (isDialogElement(current)) return false
      const clips = clippingAxes(current, ownerDoc)
      if (clips.x || clips.y) return false
      current = parentAcrossShadow(current)
    }
    return current === hit
  }

  const directReach = (
    element: HTMLInputElement,
    hit: Element | null,
    x: number,
    y: number,
  ): boolean => {
    if (hit === null) return false
    if (element.contains(hit)) return isPointInsideClipAncestors(element, x, y)
    const hitLabel = hit.closest('label')
    return (
      hitLabel?.control === element &&
      !isInteractiveOther(hit, element) &&
      isPointInsideClipAncestors(hitLabel, x, y)
    )
  }

  const isBoxInViewport = (element: Element, box: DOMRect): boolean => {
    const view = element.ownerDocument.defaultView
    if (!view) return false
    const bounds = rectBounds(box)
    return (
      bounds.top >= 8 &&
      bounds.bottom <= view.innerHeight - 8 &&
      bounds.left >= 8 &&
      bounds.right <= view.innerWidth - 8
    )
  }

  function aimLabel(
    label: HTMLLabelElement,
    control: HTMLInputElement,
    localOnly = false,
  ): AimResult {
    const box = label.getBoundingClientRect()
    const root = label.getRootNode()
    const inset = Math.min(20, box.width / 4)
    const centerY = box.y + box.height / 2
    const candidates: Point[] = [
      { x: box.x + box.width / 2, y: centerY },
      { x: box.x + inset, y: centerY },
      { x: box.x + box.width - inset, y: centerY },
    ]
    const firstRect = [...label.getClientRects()].find((rect) => rect.width > 2 && rect.height > 2)
    if (firstRect) {
      candidates.push({
        x: firstRect.x + firstRect.width / 2,
        y: firstRect.y + firstRect.height / 2,
      })
    }
    let fallbackHit: Element | null = null
    if (isPointRoot(root)) {
      for (let index = 0; index < candidates.length; index++) {
        const point = candidates[index]
        if (!point) continue
        const hit = root.elementFromPoint(point.x, point.y)
        if (index === 0) fallbackHit = hit
        if (
          hit !== null &&
          (hit === control || label.contains(hit)) &&
          !isInteractiveOther(hit, control) &&
          isPointInsideClipAncestors(hit === control ? control : label, point.x, point.y)
        ) {
          return {
            ...inTopViewport(label, point.x, point.y, localOnly),
            hit,
            reached: true,
            scrollTo: label,
          }
        }
      }
    }
    return {
      ...inTopViewport(label, box.x + box.width / 2, centerY, localOnly),
      hit: fallbackHit,
      reached: false,
      scrollTo: label,
    }
  }

  function aimAssociatedLabels(
    labels: HTMLLabelElement[],
    control: HTMLInputElement,
    localOnly = false,
  ): AimResult | null {
    let firstAttempt: AimResult | null = null
    for (const label of labels) {
      const attempt = aimLabel(label, control, localOnly)
      if (attempt.reached) return attempt
      firstAttempt ??= attempt
    }
    return firstAttempt
  }

  /** The middle of an element on the screen, and what a click there would reach. */
  function aim(element: Element, afterScroll = false, localOnly = false): AimResult {
    const root = element.getRootNode()
    const hitAt = (x: number, y: number): Element | null =>
      isPointRoot(root) ? root.elementFromPoint(x, y) : null

    if (isToggleInput(element)) {
      const box = element.getBoundingClientRect()
      const cx = box.x + box.width / 2
      const cy = box.y + box.height / 2
      const hittable = isDirectlyHittable(element, box)
      const unclipped = isPointInsideClipAncestors(element, cx, cy)
      const hit = hittable ? hitAt(cx, cy) : null

      if (hittable && unclipped && directReach(element, hit, cx, cy)) {
        return {
          ...inTopViewport(element, cx, cy, localOnly),
          hit,
          reached: true,
          scrollTo: element,
        }
      }

      const labels = associatedLabels(element)
      const aimedLabel = aimAssociatedLabels(labels, element, localOnly)
      if (aimedLabel?.reached) return aimedLabel

      if (hittable && !afterScroll && !unclipped) {
        return {
          ...inTopViewport(element, cx, cy, localOnly),
          hit,
          reached: false,
          scrollTo: element,
        }
      }

      if (aimedLabel) return aimedLabel

      if (hittable) {
        return {
          ...inTopViewport(element, cx, cy, localOnly),
          hit,
          reached: false,
          scrollTo: element,
        }
      }
      const fallbackHit = hitAt(cx, cy)
      return {
        ...inTopViewport(element, cx, cy, localOnly),
        hit: fallbackHit,
        reached: unclipped && directReach(element, fallbackHit, cx, cy),
        scrollTo: element,
      }
    }

    const box = element.getBoundingClientRect()
    const cx = box.x + box.width / 2
    const cy = box.y + box.height / 2
    const hit = hitAt(cx, cy)
    const unclipped = isPointInsideClipAncestors(element, cx, cy)
    const label = hit?.closest('label') ?? null
    const reached =
      unclipped &&
      hit !== null &&
      (hit === element ||
        element.contains(hit) ||
        isAllowedAncestorHit(hit, element) ||
        (label !== null &&
          label.control === element &&
          isPointInsideClipAncestors(label, cx, cy) &&
          !isInteractiveOther(hit, element)))
    return { ...inTopViewport(element, cx, cy, localOnly), hit, reached, scrollTo: element }
  }

  /**
   * Scrolls ONLY local overflow ancestors + this frame's own window — NEVER `scrollIntoView()`,
   * which triggers async cross-process ancestor scrolling in Chromium OOPIFs.
   */
  function scrollElementLocally(target: Element): void {
    const ownerDoc = target.ownerDocument
    const docEl = ownerDoc.documentElement
    const selfPos = getComputedStyle(target).position || 'static'
    let inFixed = selfPos === 'fixed'
    if (!inFixed) {
      let ancestor = parentAcrossShadow(target)
      for (let hops = 0; ancestor && ancestor !== docEl && hops < MAX_ANCESTOR_HOPS; hops++) {
        const style = getComputedStyle(ancestor)
        const { x: ox, y: oy } = overflowAxes(style)
        const scrollX = isScrollOverflow(ox)
        const scrollY = isScrollOverflow(oy)
        if (scrollX || scrollY) {
          const ar = rectBounds(ancestor.getBoundingClientRect())
          const tr = rectBounds(target.getBoundingClientRect())
          let dx = 0
          let dy = 0
          if (scrollY && ar.height > 0 && typeof ancestor.scrollTop === 'number') {
            const cy = tr.top + tr.height / 2
            const my = Math.min(40, ar.height / 4)
            if (cy < ar.top + my || cy > ar.bottom - my) {
              dy = cy - (ar.top + ar.height / 2)
            }
          }
          if (scrollX && ar.width > 0 && typeof ancestor.scrollLeft === 'number') {
            const cx = tr.left + tr.width / 2
            const mx = Math.min(40, ar.width / 4)
            if (cx < ar.left + mx || cx > ar.right - mx) {
              dx = cx - (ar.left + ar.width / 2)
            }
          }
          if (dx !== 0 || dy !== 0) {
            const scrollByFn: unknown = Reflect.get(ancestor, 'scrollBy')
            if (typeof scrollByFn === 'function') {
              Reflect.apply(scrollByFn, ancestor, [{ left: dx, top: dy, behavior: 'instant' }])
            } else {
              ancestor.scrollLeft += dx
              ancestor.scrollTop += dy
            }
          }
        }
        if (style.position === 'fixed') {
          inFixed = true
          break
        }
        ancestor = parentAcrossShadow(ancestor)
      }
    }
    if (inFixed) return
    const view = ownerDoc.defaultView
    if (!view || typeof view.scrollBy !== 'function') return
    const tr = rectBounds(target.getBoundingClientRect())
    const cx = tr.left + tr.width / 2
    const cy = tr.top + tr.height / 2
    const mx = Math.min(80, view.innerWidth / 4)
    const my = Math.min(80, view.innerHeight / 4)
    const dx = cx < mx || cx > view.innerWidth - mx ? cx - view.innerWidth / 2 : 0
    const dy = cy < my || cy > view.innerHeight - my ? cy - view.innerHeight / 2 : 0
    if (dx !== 0 || dy !== 0) {
      view.scrollBy({ left: dx, top: dy, behavior: 'instant' })
    }
  }

  function scrollLocalTo(ref: number): boolean {
    const element = ref > 0 ? refs[ref - 1] : undefined
    if (!element?.isConnected) return false
    const aimed = aim(element, false, true)
    scrollElementLocally(aimed.scrollTo)
    return true
  }

  function hasFocusOn(ref: number): boolean {
    const element = ref > 0 ? refs[ref - 1] : undefined
    if (!element?.isConnected || isEmbeddedFrameElement(element)) return false
    const hasDocFocus = typeof document.hasFocus === 'function' ? document.hasFocus() : true
    if (!hasDocFocus) return false
    let active = document.activeElement
    while (active) {
      if (isEmbeddedFrameElement(active)) return false
      const deeper = active.shadowRoot?.activeElement
      if (!deeper || deeper === active) break
      active = deeper
    }
    return Boolean(
      active?.isConnected && (active === element || containsAcrossShadow(element, active)),
    )
  }

  /** Whether the focus is on a part of a value typed by keys, whatever it holds. */
  function spinbuttonHasFocus(): boolean {
    if (!document.hasFocus()) return false
    let active = document.activeElement
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement
    return active !== null && isSpinbutton(active)
  }

  function focusElement(ref: number): boolean {
    const element = ref > 0 ? refs[ref - 1] : undefined
    if (!element?.isConnected || isEmbeddedFrameElement(element)) return false
    const focus: unknown = Reflect.get(element, 'focus')
    if (typeof focus === 'function') Reflect.apply(focus, element, [])
    return hasFocusOn(ref)
  }

  const isEffectiveOpacityHidden = (element: Element, selfStyle: CSSStyleDeclaration): boolean => {
    let effectiveOpacity = 1
    let current: Element | null = element
    for (let hops = 0; current && hops <= MAX_ANCESTOR_HOPS; hops++) {
      const style = hops === 0 ? selfStyle : styleOf(current)
      if (style.contentVisibility === 'hidden') return true
      const opacity = Number.parseFloat(style.opacity || '1')
      if (Number.isFinite(opacity)) {
        effectiveOpacity *= Math.max(0, Math.min(1, opacity))
        if (effectiveOpacity <= 0.05) return true
      }
      current = parentAcrossShadow(current)
    }
    return current !== null
  }

  function focusedTarget(localOnly = false): FocusedTarget {
    return withPassCache(() => {
      const hasDocFocus = typeof document.hasFocus === 'function' ? document.hasFocus() : true
      if (!hasDocFocus) return { status: 'none' }
      let active = document.activeElement
      while (active) {
        if (isTag(active, 'iframe')) {
          const frameId = frameIds.get(active)
          return frameId !== undefined
            ? { status: 'frame', frameId }
            : { status: 'blocked', reason: 'frame' }
        }
        if (isEmbeddedFrameElement(active)) {
          return { status: 'blocked', reason: 'frame' }
        }
        const deeper = active.shadowRoot?.activeElement
        if (!deeper || deeper === active) break
        active = deeper
      }
      if (!active || !active.isConnected || isBlockedFocusRoot(active)) return { status: 'none' }

      const label = nameOf(active) || active.getAttribute('role') || active.localName
      if (isTag(active, 'select')) {
        return { status: 'blocked', reason: 'select', label }
      }
      if (isTag(active, 'input') && inputTypeOf(active) === 'file') {
        return { status: 'blocked', reason: 'file', label }
      }
      if (isSensitiveField(active)) {
        return { status: 'blocked', reason: 'sensitive' }
      }
      if (safeMatches(active, ':disabled,[aria-disabled="true"]')) {
        return { status: 'blocked', reason: 'disabled', label }
      }
      const hasRealLayout = hasDocumentLayout()
      const selfStyle = styleOf(active)
      if (
        !isRenderedVisible(active) ||
        isEffectiveOpacityHidden(active, selfStyle) ||
        isCssClipHidden(selfStyle) ||
        isOffscreenPositioned(active, selfStyle, hasRealLayout) ||
        isTinyClippedBox(active, selfStyle, hasRealLayout) ||
        (hasRealLayout && isTinyOrZeroInteractive(active, selfStyle, hasRealLayout))
      ) {
        return { status: 'blocked', reason: 'hidden' }
      }
      const aimed = aim(active, false, localOnly)
      if (!aimed.reached) {
        const box = rectOf(active)
        const cx = box.x + box.width / 2
        const cy = box.y + box.height / 2
        if (!isInViewport(active, cx, cy) || !isPointInsideClipAncestors(active, cx, cy)) {
          return { status: 'blocked', reason: 'offscreen', label }
        }
        return {
          status: 'blocked',
          reason: 'covered',
          label,
          coveredBy: aimed.hit
            ? short(`${aimed.hit.localName} "${clean(aimed.hit.textContent)}"`)
            : 'overlay',
        }
      }
      const targetToken = tokenOf(active)
      const { inputMode, selectBeforeKeys } = targetInputMode(active)
      return {
        status: 'ok',
        x: aimed.x,
        y: aimed.y,
        label,
        inputMode,
        selectBeforeKeys,
        targetToken,
        isSpinbutton: isSpinbutton(active),
      }
    })
  }

  function checkFocusedToken(expectedToken: number, allowSpinbuttonAdvance = false): number | null {
    return withPassCache(() => {
      const active = localActiveControl()
      if (!active) return null
      const token = tokenOf(active)
      if (token !== expectedToken && (!allowSpinbuttonAdvance || !isSpinbutton(active))) {
        return null
      }
      if (
        isTag(active, 'select') ||
        (isTag(active, 'input') && inputTypeOf(active) === 'file') ||
        isSensitiveField(active) ||
        safeMatches(active, ':disabled,[aria-disabled="true"]')
      ) {
        return null
      }
      const hasRealLayout = hasDocumentLayout()
      const selfStyle = styleOf(active)
      if (
        !isRenderedVisible(active) ||
        isEffectiveOpacityHidden(active, selfStyle) ||
        isCssClipHidden(selfStyle) ||
        isOffscreenPositioned(active, selfStyle, hasRealLayout) ||
        isTinyClippedBox(active, selfStyle, hasRealLayout) ||
        (hasRealLayout && isTinyOrZeroInteractive(active, selfStyle, hasRealLayout))
      ) {
        return null
      }
      const box = rectOf(active)
      const cx = box.x + box.width / 2
      const cy = box.y + box.height / 2
      if (!isPointInsideClipAncestors(active, cx, cy)) return null
      return token
    })
  }

  /** The page only moves when it must. Inside a frame there is no telling what the frame hides. */
  const mustScroll = (element: Element): boolean =>
    !aim(element).reached || element.ownerDocument !== document

  function locate(ref: number, scroll: LocateScroll = true, localOnly = false): Target | null {
    const element = refs[ref - 1]
    if (!element?.isConnected) return null
    let aimed = aim(element, false, localOnly)
    const boxBefore = element.getBoundingClientRect()
    const needsScroll =
      scroll === true
        ? !aimed.reached || (!localOnly && element.ownerDocument !== document)
        : scroll === 'offscreen'
          ? !isBoxInViewport(element, boxBefore) ||
            !isPointInsideClipAncestors(
              element,
              boxBefore.x + boxBefore.width / 2,
              boxBefore.y + boxBefore.height / 2,
            ) ||
            (!localOnly && element.ownerDocument !== document)
          : false
    if (needsScroll) {
      const firstScrollTarget = aimed.scrollTo
      if (localOnly) scrollElementLocally(firstScrollTarget)
      else {
        firstScrollTarget.scrollIntoView({
          block: 'center',
          inline: 'nearest',
          behavior: 'instant',
        })
      }
      aimed = aim(element, true, localOnly)
      if (scroll === true && !aimed.reached && aimed.scrollTo !== firstScrollTarget) {
        if (localOnly) scrollElementLocally(aimed.scrollTo)
        else {
          aimed.scrollTo.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
        }
        aimed = aim(element, true, localOnly)
      }
    }
    const { x, y, hit, reached } = aimed
    const box = element.getBoundingClientRect()
    const topLeft = inTopViewport(element, box.x, box.y, localOnly)
    const file = isTag(element, 'input') && element.type === 'file'
    const { inputMode, selectBeforeKeys } = targetInputMode(element)
    return {
      x,
      y,
      rect: { left: topLeft.x, top: topLeft.y, width: box.width, height: box.height },
      label: nameOf(element) || element.getAttribute('role') || element.localName,
      kind: isTag(element, 'select') ? 'select' : file ? 'file' : 'other',
      coveredBy: reached
        ? null
        : hit
          ? short(`${hit.localName} "${clean(hit.textContent)}"`)
          : 'nothing',
      toggle: toggleStateOf(element),
      inputMode,
      selectBeforeKeys,
    }
  }

  function isSubmitElement(element: Element | undefined): boolean {
    if (!element?.isConnected || isCombobox(element)) return false
    const label = nameOf(element)
    if (CANCEL_ACTION.test(label)) return false
    if (isTag(element, 'input') && element.type === 'submit') return true
    if (isTag(element, 'button') && element.getAttribute('type')?.toLowerCase() === 'submit') {
      return true
    }
    const isButtonLike =
      isTag(element, 'button') ||
      element.getAttribute('role') === 'button' ||
      (isTag(element, 'input') && element.type === 'button')
    return isButtonLike && SUBMIT_ACTION.test(label)
  }

  function collectAlerts(scopeRoot: Document | Element): string[] {
    const seen = new Set<string>()
    const alerts: string[] = []
    const push = (raw: string | null | undefined): void => {
      const text = short(clean(raw))
      if (text !== '' && !seen.has(text) && alerts.length < 5) {
        seen.add(text)
        alerts.push(text)
      }
    }
    for (const element of findElements('[role="alert"],[aria-live="assertive"]', scopeRoot)) {
      if (isRenderedVisible(element)) push(element.textContent)
    }
    for (const element of findElements(
      'input,select,textarea,[role="combobox"],[role="spinbutton"],[aria-haspopup="listbox"]',
      scopeRoot,
    )) {
      if (isRenderedVisible(element) && isInvalidControl(element)) {
        const message = errorMessageOf(element)
        if (message !== '') push(message)
      }
    }
    return alerts
  }

  function collectListboxOptions(
    element: Element | undefined,
    modal: Element | null,
    combo: boolean,
  ): string[] {
    if (!element || !combo) return []
    const expanded = element.getAttribute('aria-expanded') === 'true'

    // Check explicitly linked visible aria-controls / aria-owns listboxes even if aria-expanded is stale.
    const linked: Element[] = []
    const root = element.getRootNode()
    if (isIdRoot(root)) {
      const ids = [
        ...(element.getAttribute('aria-controls') ?? '').split(/\s+/),
        ...(element.getAttribute('aria-owns') ?? '').split(/\s+/),
      ].filter((id) => id !== '')
      for (const id of ids) {
        const target = root.getElementById(id)
        if (target && isRenderedVisible(target)) linked.push(target)
      }
    }

    let optionNodes: Element[] = linked.flatMap((container) =>
      findElements('[role="option"]', container).filter(isRenderedVisible),
    )

    if (optionNodes.length === 0 && expanded) {
      const scopeRoot: Document | Element = modal ?? document.documentElement
      let listboxes = findElements('[role="listbox"]', scopeRoot).filter(isRenderedVisible)
      if (listboxes.length === 0 && modal !== null) {
        listboxes = findElements('[role="listbox"]', document.documentElement).filter(
          isRenderedVisible,
        )
      }
      if (listboxes.length > 0) {
        optionNodes = listboxes.flatMap((container) =>
          findElements('[role="option"]', container).filter(isRenderedVisible),
        )
      }
      if (optionNodes.length === 0) {
        optionNodes = findElements('[role="option"]', scopeRoot).filter(isRenderedVisible)
        if (optionNodes.length === 0 && modal !== null) {
          optionNodes = findElements('[role="option"]', document.documentElement).filter(
            isRenderedVisible,
          )
        }
      }
    }

    const seen = new Set<string>()
    const labels: string[] = []
    let totalUnique = 0
    for (const option of optionNodes) {
      const label = short(nameOf(option) || clean(option.textContent))
      if (label !== '' && !seen.has(label)) {
        seen.add(label)
        totalUnique++
        if (labels.length < 5) labels.push(label)
      }
    }
    if (totalUnique > 5) {
      labels.push(`(+${totalUnique - 5} more)`)
    }
    return labels
  }

  function actionContext(ref?: number): ActionContext {
    return withPassCache(() => {
      const modal = findActiveModal()
      const element =
        typeof ref === 'number'
          ? ref > 0
            ? refs[ref - 1]
            : undefined
          : (localActiveControl() ?? undefined)
      const connected = element?.isConnected ? element : undefined
      const combo = connected !== undefined && !isSensitiveField(connected) && isCombobox(connected)
      return {
        url: currentHref(),
        modalTitle: modal ? modalTitleOf(modal) : null,
        inModal:
          modal !== null && connected !== undefined && containsAcrossShadow(modal, connected),
        isSubmitAction: isSubmitElement(connected),
        isCombobox: combo,
        alerts: collectAlerts(document.documentElement),
        listboxOptions: collectListboxOptions(connected, modal, combo),
      }
    })
  }

  function isInProtoChain(proto: object, target: object): boolean {
    let current: unknown = Object.getPrototypeOf(target)
    while (typeof current === 'object' && current !== null) {
      if (current === proto) return true
      current = Object.getPrototypeOf(current)
    }
    return false
  }

  function setNativeValue(
    element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
    value: string,
  ): void {
    const ctorName = isTag(element, 'select')
      ? 'HTMLSelectElement'
      : isTag(element, 'textarea')
        ? 'HTMLTextAreaElement'
        : 'HTMLInputElement'
    const view: unknown = element.ownerDocument.defaultView
    const ctor: unknown =
      (typeof view === 'object' && view !== null ? Reflect.get(view, ctorName) : undefined) ??
      Reflect.get(globalThis, ctorName)
    const proto: unknown = typeof ctor === 'function' ? Reflect.get(ctor, 'prototype') : undefined
    if (typeof proto === 'object' && proto !== null && isInProtoChain(proto, element)) {
      const desc = Object.getOwnPropertyDescriptor(proto, 'value')
      const setter: unknown = desc !== undefined ? Reflect.get(desc, 'set') : undefined
      if (typeof setter === 'function') {
        Reflect.apply(setter, element, [value])
        return
      }
    }
    const directProto: unknown = Object.getPrototypeOf(element)
    if (typeof directProto === 'object' && directProto !== null) {
      const desc = Object.getOwnPropertyDescriptor(directProto, 'value')
      const protoSetter: unknown = desc !== undefined ? Reflect.get(desc, 'set') : undefined
      if (typeof protoSetter === 'function') {
        Reflect.apply(protoSetter, element, [value])
        return
      }
    }
    element.value = value
  }

  function makeInputEvent(value: string, isSecret: boolean): Event {
    const ctor: unknown = Reflect.get(globalThis, 'InputEvent')
    if (typeof ctor === 'function') {
      try {
        const event: unknown = Reflect.construct(ctor, [
          'input',
          {
            bubbles: true,
            composed: true,
            inputType: value === '' ? 'deleteContentBackward' : 'insertText',
            data: isSecret || value === '' ? null : value,
          },
        ])
        if (event instanceof Event) return event
      } catch {
        // Fall back to plain Event('input') when InputEvent options are unsupported.
      }
    }
    return new Event('input', { bubbles: true, composed: true })
  }

  function selectText(ref?: number): boolean {
    const selectRangeContents = (doc: Document, target: Element): boolean => {
      const selection = doc.getSelection()
      if (!selection) return false
      const createRange: unknown = Reflect.get(doc, 'createRange')
      const removeAllRanges: unknown = Reflect.get(selection, 'removeAllRanges')
      const addRange: unknown = Reflect.get(selection, 'addRange')
      if (
        typeof createRange === 'function' &&
        typeof removeAllRanges === 'function' &&
        typeof addRange === 'function'
      ) {
        const range: unknown = Reflect.apply(createRange, doc, [])
        if (typeof range === 'object' && range !== null) {
          const selectNodeContents: unknown = Reflect.get(range, 'selectNodeContents')
          if (typeof selectNodeContents === 'function') {
            Reflect.apply(selectNodeContents, range, [target])
            Reflect.apply(removeAllRanges, selection, [])
            Reflect.apply(addRange, selection, [range])
            return true
          }
        }
      }
      const selectAllChildren: unknown = Reflect.get(selection, 'selectAllChildren')
      if (typeof selectAllChildren === 'function') {
        Reflect.apply(selectAllChildren, selection, [target])
        return true
      }
      return false
    }

    const selectEditable = (target: Element): boolean => {
      if (isBlockedFocusRoot(target)) return false
      if (isTag(target, 'input') || isTag(target, 'textarea')) {
        target.select()
        return true
      }
      const doc = target.ownerDocument
      if (isContentEditable(target)) {
        const host = editingHostOf(target)
        const execCmd: unknown = Reflect.get(doc, 'execCommand')
        if (typeof execCmd === 'function') {
          try {
            if (Reflect.apply(execCmd, doc, ['selectAll']) === true) return true
          } catch {
            // Fall through to Range.selectNodeContents.
          }
        }
        return selectRangeContents(doc, host)
      }
      return selectRangeContents(doc, target)
    }

    const deepActive = (): Element | null => {
      let active = document.activeElement
      while (active) {
        if (isEmbeddedFrameElement(active)) return null
        const deeper = active.shadowRoot?.activeElement
        if (!deeper || deeper === active) break
        active = deeper
      }
      return active?.isConnected ? active : null
    }
    if (typeof ref === 'number') {
      const element = ref > 0 ? refs[ref - 1] : undefined
      if (
        !element?.isConnected ||
        element.ownerDocument !== document ||
        isEmbeddedFrameElement(element) ||
        isBlockedFocusRoot(element)
      ) {
        return false
      }
      const focus: unknown = Reflect.get(element, 'focus')
      if (typeof focus === 'function') Reflect.apply(focus, element, [])
      const active = deepActive()
      if (!active || (active !== element && !containsAcrossShadow(element, active))) {
        return false
      }
      return selectEditable(active)
    }
    const active = localActiveControl()
    if (
      !active ||
      isBlockedFocusRoot(active) ||
      isSensitiveField(active) ||
      isSensitiveField(editingHostOf(active))
    ) {
      return false
    }
    return selectEditable(active)
  }

  function choose(ref: number, wanted: string): string | null {
    const element = refs[ref - 1]
    if (
      !element?.isConnected ||
      !isTag(element, 'select') ||
      element.disabled ||
      safeMatches(element, ':disabled')
    ) {
      return null
    }
    const candidates = [...element.options].filter(
      (option) => !option.disabled && !safeMatches(option, ':disabled'),
    )
    const target = clean(wanted)
    const lower = target.toLowerCase()
    const option =
      candidates.find((c) => clean(c.textContent) === target || c.value === wanted) ??
      candidates.find(
        (c) => clean(c.textContent).toLowerCase() === lower || c.value.toLowerCase() === lower,
      ) ??
      (lower !== ''
        ? (candidates.find((c) => clean(c.textContent).toLowerCase().startsWith(lower)) ??
          candidates.find((c) => clean(c.textContent).toLowerCase().includes(lower)))
        : undefined)
    if (!option) return null
    setNativeValue(element, option.value)
    element.dispatchEvent(makeInputEvent(option.value, false))
    element.dispatchEvent(new Event('change', { bubbles: true }))
    return nameOf(element) || 'list'
  }

  function reveal(ref: number, start: boolean, localOnly = false): number | null {
    const element = refs[ref - 1]
    if (!element?.isConnected) return null
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
    const aimed = aim(element, false, localOnly)
    if (start && !calm && (!aimed.reached || (!localOnly && element.ownerDocument !== document))) {
      if (localOnly) scrollElementLocally(aimed.scrollTo)
      else aimed.scrollTo.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' })
    }
    return aimed.y
  }

  const USERNAME =
    /\b(user ?name|user|e ?mail|login|account|identifier|handle|correo|conta|cuenta|usu[aá]rio|cpf|cnpj)\b/i
  const SEARCH_HINT = /\b(search\w*|buscar|pesquis\w*|busca)\b/i
  const CODE =
    /\b(otp|totp|2fa|mfa|one ?time|verification|authenticator|passcode|pin|code|c[oó]digo)\b/i
  const NEVER_A_CODE =
    /\b(card|credit|cvv|cvc|cc[- ]?csc|coupon\w*|cupom|voucher\w*|promo\w*|discount\w*|referral\w*|invite\w*|cpf|cnpj|ssn|postal|zip|product\w*|track\w*|source|qty|quantity|amount|price|search|filter)\b/i
  const ORDER_HINT = /\border\w*\b/i
  const SOFT_NOT_A_CODE =
    /\b(phone|tel(?:ephone|efone)?|expir\w*|min(?:ute)?s?|date|year|month|day|hour|country|area)\b/i
  const MFA_CONTEXT_TEXT =
    /\b(2fa|mfa|otp|totp|passcode|authenticator|autenticador|(?:two|2|second|multi)[- ]?factor|dois fatores|segundo fator|one[- ]?time[- ]?(?:pass)?(?:code|password)|(?:verification|security|auth(?:entication|enticator)?|login|sign[- ]?in|confirm(?:ation)?|(?:\d+|six|four|eight)[- ]?digit) (?:code|pin)|c[oó]digo de (?:verifica[cç][aã]o|seguran[cç]a|autentica[cç][aã]o|acesso)|c[oó]digo (?:do autenticador|tempor[aá]rio|de uso [uú]nico))\b/i
  const NOT_MFA_CONTEXT =
    /\b(card|credit|cvv|cvc|promo\w*|coupon\w*|cupom|voucher\w*|discount\w*|postal|zip|order\w*|product\w*|track\w*|source)\b/i
  const ERROR_WORDING =
    /\b(invalid|incorrect|wrong|expired|failed|error|unable|denied|rejected|mismatch|not valid|not accepted|try again|inv[aá]lid\w*|incorret\w*|errad\w*|expirad\w*|falh\w*)\b/i
  const ERROR_TOKEN = /(error|invalid|danger|alert)/i
  const GO =
    /\b(log ?in|sign ?in|log ?on|sign ?on|continue|next|proceed|submit|verify|confirm|send|email me|entrar|acessar|continuar|pr[oó]ximo|avan[cç]ar|prosseguir|enviar|verificar|confirmar|siguiente|iniciar|acceder)\b/i
  const ELSEWHERE =
    /google|facebook|apple|microsoft|github|passkey|\b(show|hide|forgot|reset|recover|recovery|delete|remove|disable|revoke|back|cancel|resend|register|sign ?up|create|different|change|mostrar|esquec\w*|redefinir|alterar|trocar|atualizar|recuperar|excluir|apagar|eliminar|voltar|cancelar|reenviar|cadastr\w*|criar|olvid\w*|restablecer|cambiar)\b/i
  const USE_PASSWORD =
    /\b(use|using|with|enter|via)(?:\s+[^\s,.!?;:]+){0,2}\s+password\b|\bpassword instead\b|\b(usar|com|digitar)(?:\s+[^\s,.!?;:]+){0,2}\s+senha\b|\b(usar|con|ingresar|introducir)(?:\s+[^\s,.!?;:]+){0,2}\s+contrase[nñ]a\b|\b(other ways to sign in|sign in another way|try another method|outras maneiras de entrar)\b|^(password|senha|contrase[nñ]a)$/i

  const currentLocation = (): string =>
    `${window.location.pathname}${window.location.search}${window.location.hash}`

  /** Every matching element, also inside open shadow roots, bounded by `maxNodes`. */
  function all(
    selector: string,
    root: Document | ShadowRoot = document,
    maxNodes = MAX_SCAN_NODES,
    maxDepth = MAX_SHADOW_DEPTH,
  ): Element[] {
    const results: Element[] = []
    let visited = 0
    const scan = (scope: Document | ShadowRoot, shadowDepth: number): void => {
      if (visited >= maxNodes || !canQueryAll(scope)) return
      if (selector === '*') {
        for (const element of scope.querySelectorAll('*')) {
          if (++visited > maxNodes) break
          results.push(element)
          if (element.shadowRoot && shadowDepth < maxDepth) {
            scan(element.shadowRoot, shadowDepth + 1)
          }
        }
        return
      }
      for (const matched of scope.querySelectorAll(selector)) {
        results.push(matched)
      }
      if (shadowDepth >= maxDepth) return
      for (const element of scope.querySelectorAll('*')) {
        if (++visited > maxNodes) break
        if (element.shadowRoot) scan(element.shadowRoot, shadowDepth + 1)
      }
    }
    scan(root, 0)
    return results
  }

  const isVisible = (element: Element): boolean => {
    const { width, height } = element.getBoundingClientRect()
    return width > 2 && height > 2 && getComputedStyle(element).visibility !== 'hidden'
  }
  const isTextLikeInput = (element: Element): element is HTMLInputElement =>
    isTag(element, 'input') && ['text', 'email', 'tel', 'number', 'password'].includes(element.type)
  const normalizeHint = (parts: string[]): string =>
    parts
      .join(' ')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/[_-]+/g, ' ')
  const identityHintOf = (input: HTMLInputElement): string =>
    normalizeHint([input.name, input.id, input.autocomplete])
  const hintOf = (input: HTMLInputElement): string =>
    normalizeHint([input.name, input.id, input.autocomplete, input.placeholder, nameOf(input)])

  const hasAutocomplete = (input: HTMLInputElement, token: string): boolean =>
    input.autocomplete.trim().toLowerCase().split(/\s+/).includes(token)

  function visibleLoginInputs(includeLocked: boolean): HTMLInputElement[] {
    return all('input').filter(
      (input): input is HTMLInputElement =>
        isTextLikeInput(input) &&
        (includeLocked || (!input.matches(':disabled') && !input.readOnly)) &&
        isVisible(input),
    )
  }

  const contextScopeOf = (input: HTMLInputElement): Element | null =>
    input.form ?? input.closest('form,fieldset,dialog,[role="dialog"]')

  const directTextOf = (element: Element): string =>
    clean(
      [...element.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.nodeValue ?? '')
        .join(' '),
    )

  function contextHasCode(scope: Element | null): boolean {
    if (!scope) return false
    const selector = 'label,legend,h1,h2,h3,p,div,span,[role="heading"]'
    return [...scope.querySelectorAll(selector)].some((element) => {
      if (!isVisible(element)) return false
      const isGenericContainer =
        (element.localName === 'div' || element.localName === 'span') &&
        element.getAttribute('role') !== 'heading'
      const text = isGenericContainer
        ? directTextOf(element)
        : element.querySelector('input,form,div,section') === null
          ? clean(element.textContent)
          : directTextOf(element)
      return (
        text.length > 0 &&
        text.length <= 160 &&
        MFA_CONTEXT_TEXT.test(text) &&
        !NOT_MFA_CONTEXT.test(text)
      )
    })
  }

  const isSingleCharInput = (input: HTMLInputElement): boolean =>
    input.maxLength === 1 || input.getAttribute('maxlength')?.trim() === '1'

  const isRootContainer = (element: Element): boolean =>
    element === document.body ||
    element === document.documentElement ||
    element.localName === 'main'

  const wrapperOf = (input: HTMLInputElement, allowRoot: boolean): Node | null => {
    if (input.form !== null) return input.form
    const grouped = input.closest('fieldset,dialog,[role="dialog"],[role="group"]')
    if (grouped) return grouped
    const parent = input.parentElement
    if (!parent) {
      return allowRoot && input.parentNode instanceof ShadowRoot ? input.parentNode : null
    }
    if (parent === document.documentElement || (!allowRoot && isRootContainer(parent))) {
      return null
    }
    const textLikeInParent = [...parent.querySelectorAll('input')].filter(
      (el) => isTextLikeInput(el) && isVisible(el),
    ).length
    if (textLikeInParent === 1) {
      const grand = parent.parentElement
      if (grand && grand !== document.documentElement && (allowRoot || !isRootContainer(grand))) {
        return grand
      }
      if (!grand && allowRoot && parent.parentNode instanceof ShadowRoot) {
        return parent.parentNode
      }
    }
    return parent
  }

  function groupBoxes(
    candidates: HTMLInputElement[],
    allowRoot: boolean,
  ): HTMLInputElement[] | null {
    if (candidates.length < 4) return null
    const rows: { container: Node; top: number; boxes: HTMLInputElement[] }[] = []
    for (const box of candidates) {
      const container = wrapperOf(box, allowRoot)
      if (!container) continue
      const top = box.getBoundingClientRect().top
      const row = rows.find(
        (candidate) => candidate.container === container && Math.abs(candidate.top - top) <= 12,
      )
      if (row) row.boxes.push(box)
      else rows.push({ container, top, boxes: [box] })
    }
    return rows.find((row) => row.boxes.length >= 4 && row.boxes.length <= 8)?.boxes ?? null
  }

  function findCodeInputs(inputs: HTMLInputElement[]): HTMLInputElement[] {
    const onMfaRoute = isMfaLocation(currentLocation())
    const contextCache = new Map<Element, boolean>()
    const hasCodeContextFor = (input: HTMLInputElement): boolean => {
      const scope = contextScopeOf(input)
      if (!scope) return false
      const cached = contextCache.get(scope)
      if (cached !== undefined) return cached
      const result = contextHasCode(scope)
      contextCache.set(scope, result)
      return result
    }
    const isOneTimeCode = (input: HTMLInputElement): boolean =>
      hasAutocomplete(input, 'one-time-code')
    const isStrongCode = (input: HTMLInputElement, hint = hintOf(input)): boolean =>
      isOneTimeCode(input) || STRONG_CODE.test(hint)
    const isExcluded = (input: HTMLInputElement, hint = hintOf(input)): boolean => {
      const oneTime = isOneTimeCode(input)
      return (
        NEVER_A_CODE.test(hint) ||
        (!oneTime && (ORDER_HINT.test(hint) || SOFT_NOT_A_CODE.test(identityHintOf(input)))) ||
        (!isStrongCode(input, hint) && SOFT_NOT_A_CODE.test(hint))
      )
    }

    const digits = inputs.filter(
      (input) =>
        ['text', 'tel', 'number', 'password'].includes(input.type) &&
        isSingleCharInput(input) &&
        !isExcluded(input),
    )
    const digitGroup = groupBoxes(digits, true)
    if (digitGroup) return digitGroup

    const shortBoxes = inputs.filter((input) => {
      if (!['text', 'tel', 'number'].includes(input.type)) return false
      if (isSingleCharInput(input) || isExcluded(input)) return false
      if (input.getBoundingClientRect().width > 80) return false
      if (input.maxLength > 0 && input.maxLength <= 2) {
        return onMfaRoute || hasCodeContextFor(input)
      }
      if (input.maxLength === -1) {
        return (
          onMfaRoute && hasCodeContextFor(input) && (input.type === 'text' || input.type === 'tel')
        )
      }
      return false
    })
    const shortGroup = groupBoxes(shortBoxes, false)
    if (shortGroup) return shortGroup

    const single = inputs.filter((input) => {
      const hint = hintOf(input)
      return !isExcluded(input, hint) && (isStrongCode(input, hint) || CODE.test(hint))
    })
    if (single.length > 0) return single.slice(0, 1)

    const hasPassword = inputs.some((input) => input.type === 'password')
    const plain = inputs.filter((input) => {
      if (!['text', 'tel', 'number'].includes(input.type)) return false
      const hint = hintOf(input)
      return !isExcluded(input, hint) && !USERNAME.test(hint)
    })
    for (const input of plain) {
      const scope = contextScopeOf(input)
      if (!scope) continue
      let wrapper = input.parentElement
      for (let depth = 0; wrapper && depth < 2; depth++) {
        if (wrapper === scope || wrapper === document.body) break
        const textInputs = [...wrapper.querySelectorAll('input')].filter(
          (el) => isTextLikeInput(el) && isVisible(el),
        )
        if (textInputs.length === 1 && contextHasCode(wrapper)) {
          return [input]
        }
        wrapper = wrapper.parentElement
      }
    }

    const [sole] = plain
    if (!hasPassword && onMfaRoute && plain.length === 1 && sole) {
      const scope = contextScopeOf(sole)
      const soleInScope = scope
        ? [...scope.querySelectorAll('input')].filter((el) => isTextLikeInput(el) && isVisible(el))
            .length === 1
        : inputs.length === 1
      if (soleInScope) {
        const isNumeric =
          sole.inputMode === 'numeric' ||
          sole.getAttribute('inputmode')?.toLowerCase() === 'numeric'
        if (hasCodeContextFor(sole) || isNumeric) return [sole]
      }
    }
    return []
  }

  const isSearchInput = (input: HTMLInputElement): boolean => {
    const typeAttr = (input.getAttribute('type') ?? input.type).toLowerCase()
    return (
      typeAttr === 'search' ||
      input.getAttribute('role') === 'searchbox' ||
      input.closest('[role="search"]') !== null ||
      SEARCH_HINT.test(hintOf(input))
    )
  }

  function loginFields(): Record<LoginField, HTMLInputElement[]> {
    const inputs = visibleLoginInputs(false)
    const code = findCodeInputs(inputs)
    const password = inputs.filter(
      (input) =>
        input.type === 'password' &&
        !code.includes(input) &&
        !hasAutocomplete(input, 'new-password'),
    )
    const isStandaloneSearch = (input: HTMLInputElement): boolean =>
      input.form === null && isSearchInput(input)
    const names = inputs.filter(
      (input) =>
        input.type !== 'password' &&
        !code.includes(input) &&
        !input.closest('footer') &&
        !isStandaloneSearch(input) &&
        (input.type === 'email' ||
          input.inputMode === 'email' ||
          input.getAttribute('inputmode')?.toLowerCase() === 'email' ||
          USERNAME.test(hintOf(input))),
    )
    const [first] = password
    // With a password in sight, the username is the field right before it.
    const before = first
      ? inputs
          .slice(0, inputs.indexOf(first))
          .filter(
            (input) =>
              input.type !== 'password' && input.form === first.form && !isStandaloneSearch(input),
          )
      : []
    const username = before.at(-1) ?? names.find((input) => input.form === first?.form) ?? names[0]
    return { username: username ? [username] : [], password: password.slice(0, 1), code }
  }

  const passwordChoice = (): Element | undefined =>
    all('button,a,[role="button"],[role="tab"]').find(
      (control) =>
        isVisible(control) &&
        !control.matches(':disabled') &&
        USE_PASSWORD.test(nameOf(control)) &&
        !ELSEWHERE.test(nameOf(control)),
    )

  const looksLikeError = (element: Element, text: string): boolean => {
    if (
      element.matches(
        '[role="alert"],[aria-live="assertive"],.error,[data-error]:not([data-error="false"]):not([data-error=""])',
      )
    ) {
      return true
    }
    const className = element.getAttribute('class') ?? ''
    return ERROR_TOKEN.test(element.id) || ERROR_TOKEN.test(className) || ERROR_WORDING.test(text)
  }

  function viewLogin(): LoginView {
    const { username, password, code } = loginFields()
    const allCode = code.length > 0 ? code : findCodeInputs(visibleLoginInputs(true))
    const path = currentLocation()
    const liveAlert = all('[role="alert"],[aria-live="assertive"]').find(
      (element) => isVisible(element) && clean(element.textContent) !== '',
    )
    let alertText = clean(liveAlert?.textContent)
    if (alertText === '' && (isMfaLocation(path) || allCode.length > 0)) {
      const scope: Document | Element =
        allCode[0]?.form ??
        allCode[0]?.closest('section,main,article,dialog,[role="dialog"]') ??
        document
      const findIn = (selector: string): Element[] =>
        scope === document ? all(selector) : [...scope.querySelectorAll(selector)]
      const invalidInputs = findIn('[aria-invalid="true"]').filter(isVisible)
      const readLinked = (
        invalid: Element,
        attribute: 'aria-errormessage' | 'aria-describedby',
        requireErrorLook: boolean,
      ): string => {
        const root = invalid.getRootNode()
        if (!(root instanceof Document || root instanceof ShadowRoot)) return ''
        const ids = (invalid.getAttribute(attribute) ?? '').split(/\s+/).filter((id) => id !== '')
        for (const id of ids) {
          const described = root.getElementById(id)
          if (!described || !isVisible(described)) continue
          const text = clean(described.textContent)
          if (
            text !== '' &&
            text.length <= 160 &&
            (!requireErrorLook || looksLikeError(described, text))
          ) {
            return text
          }
        }
        return ''
      }
      for (const invalid of invalidInputs) {
        alertText = readLinked(invalid, 'aria-errormessage', false)
        if (alertText !== '') break
      }
      if (alertText === '') {
        for (const invalid of invalidInputs) {
          alertText = readLinked(invalid, 'aria-describedby', true)
          if (alertText !== '') break
        }
      }
      if (alertText === '') {
        const inlineError = findIn(
          '.error,[data-error]:not([data-error="false"]):not([data-error=""]),[class*="error-message"],[class*="errorMessage"],[class*="form-error"]',
        ).find((element) => {
          if (!isVisible(element) || element.querySelector('input,form') !== null) return false
          const text = clean(element.textContent)
          return text !== '' && text.length <= 160
        })
        alertText = clean(inlineError?.textContent)
      }
    }
    return {
      origin: window.origin,
      path,
      username: username.length > 0,
      password: password.length > 0,
      code: code.length > 0,
      codePending: allCode.length > 0,
      usePassword: passwordChoice() !== undefined,
      alert: short(alertText),
    }
  }

  /** Inside its own frame, which may be of another site than the page around it. */
  function pointOf(element: Element): Point {
    if (mustScroll(element) || window !== window.top) {
      element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    }
    const { x, y, width, height } = element.getBoundingClientRect()
    return { x: x + width / 2, y: y + height / 2 }
  }

  function setValue(input: HTMLInputElement, value: string, isSecret = isSecretInput(input)): void {
    input.focus()
    setNativeValue(input, value)
    input.dispatchEvent(makeInputEvent(value, isSecret))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }

  function loginField(field: LoginField): Point | null {
    const [input] = loginFields()[field]
    return input ? pointOf(input) : null
  }

  function fillLogin(origin: string, field: LoginField, value: string): boolean {
    // Unlike the address, this also tells a frame that was cut off from its site.
    if (window.origin !== origin) return false
    const inputs = loginFields()[field]
    return inputs.length > 0 && fillInputs(inputs, value, field !== 'username')
  }

  /** One value in one field, or one character in each of the boxes. */
  function fillInputs(
    inputs: HTMLInputElement[],
    value: string,
    isSecret: boolean,
    shows: (shown: string, sent: string) => boolean = (shown, sent) => shown === sent,
  ): boolean {
    let allMatched = true
    inputs.forEach((input, index) => {
      if (isSecret) filled.add(input)
      const expected = inputs.length > 1 ? (value[index] ?? '') : value
      setValue(input, expected, isSecret)
      const matched =
        shows(input.value, expected) ||
        (!isSecret && input.type === 'email' && input.value === expected.trim())
      if (!matched) allMatched = false
    })
    return allMatched
  }

  const ONE_TIME =
    /\b(one ?time ?(password|passcode|code|pin)|senha de uso [uú]nico|contrase[nñ]a de un solo uso)\b/gi
  const PASSWORD_WORD = /\b(password|passwd|senha|contrase[nñ]a|passphrase)\b/i
  const CARD_WORD = /\b(card|cart[aã]o|tarjeta)\b/i
  /** What sites call the code of a card, and also a code to sign in. */
  const SECURITY_CODE = /\b(security ?code|c[oó]digo de (seguran[cç]a|seguridad))\b/i
  const SIGNING_IN =
    /\b(sign(ing)?[ -]?in|log(ging)?[ -]?in|two[- ]?(factor|step)|2fa|authenticat\w+|verify (your|it'?s)|(sent|emailed|texted) (you|to|a|the)|check your (e-?mail|inbox|phone)|entrar|iniciar sesi[oó]n|enviamos)\b/i
  /**
   * A page that makes or changes a passcode. "new" counts only right beside it, and not where one
   * is sent or asked for; reset, change and confirm only when what follows them is the passcode, and
   * not where it is the one that was sent.
   */
  const CHOOSING_PASSCODE = ((): RegExp => {
    const SENT = String.raw`(sent|emailed|texted|mailed|enviad[oa]|envi[oó])`
    const ASKED = String.raw`(send|sent|resend|get|got|email|emailed|text|texted|mailed|request|requested|need|want|enviar|envie|enviamos|enviado|reenviar|receber|receba|pedir|pe[cç]a|precisa|solicitar|solicite|env[ií]a|recibir|recibe|pide|solicita|necesitas?)`
    /** The only words that may stand between asking for one and "new". */
    const SMALL = String.raw`(with|by|via|por|para|con|sms|e-?mail|correo|voc[eê]|a|an|the|you|your|me|us|my|another|um|uma|o|seu|sua|meu|minha|un|una|el|la|tu|su|mi|te|le|lhe|outro|outra|otro|otra|de)`
    /** That it was sent, said after it. */
    const OURS = String.raw`(that )?(we|you)(['’]ve| have)? (just )?(${SENT}|received)`
    /** What may stand between the words and "passcode" without changing what is said. */
    const KIND = String.raw`(log-?in|sign-?in|account|app|secure|numeric|acesso|acceso|conta|cuenta|segur[oa]|num[eé]ric[oa]|\d+[- ]digit)`
    const DET = String.raw`(the|a|an|your|my|this|new|o|um|seu|sua|meu|nov[oa]|el|la|un|tu|su|mi|nuev[oa])`
    const make = String.raw`\b(create|choose|set|crie|criar|escolha|escolher|defina|definir|crea|crear|elige|elegir)\b[^.!?]{0,30}\bpasscode\b`
    const change = String.raw`\b(reset|change|update|confirm|redefin(a|ir)|alter(e|ar)|mud(e|ar)|troqu?[ea]r?|atualiz(e|ar)|confirm(e|ar)|restablece(r)?|restablezca|cambi(a|e|ar)|actualiz(a|ar)|actualice|confirma(r)?|confirme)( (${DET}|${KIND})){0,4} passcode\b(?! ${SENT}| ${OURS}| que (te |le |lhe )?(${SENT}|enviamos|recibiste|recebeu))`
    const anew = String.raw`(?<!\b${ASKED}\b( ${SMALL}){0,4} )(\b(new|nov[oa]|nuev[oa]) (${KIND} ){0,2}passcode\b|\bpasscode (nov[oa]|nuev[oa])\b)(?! (has been|have been|was|is|will be|foi|ha sido|fue|se ha|se) ${SENT}| ${OURS})`
    return new RegExp(`${make}|${change}|${anew}`, 'i')
  })()
  const PAYING =
    /\b(card|cart[aã]o|tarjeta|cvv|cvc|visa|mastercard|amex|payment|checkout|billing|pay|pagamento|pagar|place (your )?order|cart|back of)\b/i

  const namedAs = (input: Element): string =>
    namesOf(input).map(normalizeSensitiveCandidate).join(' | ')

  const isCardInput = (input: Element): boolean =>
    isTag(input, 'input') &&
    (autocompleteTokens(input).some((token) => token.startsWith('cc-')) ||
      CARD_NAME.test(namedAs(input)))

  /** The text of the largest short box around the field. */
  function wordsAround(input: Element): string {
    let words = ''
    let element = parentAcrossShadow(input)
    while (element && element !== document.documentElement) {
      const inner: unknown = Reflect.get(element, 'innerText')
      const text = clean(typeof inner === 'string' ? inner : element.textContent)
      if (text.length > 600) break
      words = text
      element = parentAcrossShadow(element)
    }
    return words
  }

  /** Why a field found for a code must not take one from a message; null when it may. */
  function refusalOf(input: HTMLInputElement, boxes: number): NotACodeField | null {
    const names = namedAs(input)
    const isOneTime = hasAutocomplete(input, 'one-time-code')
    if (
      isCardInput(input) ||
      CARD_WORD.test(names) ||
      hasAutocomplete(input, 'current-password') ||
      hasAutocomplete(input, 'new-password') ||
      // A card's security code looks like any other code: the fields around it tell.
      [...(contextScopeOf(input) ?? document).querySelectorAll('input')].some(isCardInput)
    ) {
      return 'forbidden'
    }
    if (PASSWORD_WORD.test(names.replace(ONE_TIME, ' '))) return 'forbidden'
    if (isOneTime) return null
    if (input.type === 'password') {
      const words = wordsAround(input).replace(ONE_TIME, ' code ')
      const isCodeBoxes =
        boxes > 1 &&
        isSingleCharInput(input) &&
        CODE.test(words) &&
        !PASSWORD_WORD.test(words) &&
        !SENSITIVE_PIN_NAME.test(words) &&
        // "Create your passcode" asks for a secret to keep.
        !CHOOSING_PASSCODE.test(words) &&
        (!/\bpasscode\b/i.test(words) || SIGNING_IN.test(words))
      if (!isCodeBoxes) return 'forbidden'
    }
    if (!SECURITY_CODE.test(names)) return null
    const words = wordsAround(input)
    const isSigningIn = SIGNING_IN.test(words)
    // With words of both it is not sure, and it does not call it a card field.
    if (PAYING.test(words)) return isSigningIn ? 'not-a-code-field' : 'forbidden'
    return isSigningIn ? null : 'not-a-code-field'
  }

  /** The field or boxes that start at `element`, wherever the page has them. */
  function codeInputsAt(element: Element | undefined): HTMLInputElement[] | NotACodeField {
    const inputs = visibleLoginInputs(false)
    const own = inputs.find((input) => input === element)
    if (!own) return 'not-a-code-field'
    let found: HTMLInputElement[] = []
    let rest = inputs
    while (!found.includes(own)) {
      found = findCodeInputs(rest)
      if (found.length === 0) break
      rest = rest.filter((input) => !found.includes(input))
    }
    if (!found.includes(own)) {
      const isNamed = hasAutocomplete(own, 'one-time-code') || namedAs(own).search(ONE_TIME) !== -1
      found = isNamed ? [own] : []
    }
    // A password or card field is said to be one, also when nothing else makes it a code field.
    if (found[0] !== own)
      return refusalOf(own, 1) === 'forbidden' ? 'forbidden' : 'not-a-code-field'
    for (const input of found) {
      const refusal = refusalOf(input, found.length)
      if (refusal) return refusal
    }
    return found
  }

  const takesDigitsOnly = (input: HTMLInputElement): boolean =>
    input.type === 'number' ||
    ['numeric', 'decimal'].includes(input.getAttribute('inputmode')?.toLowerCase() ?? '') ||
    /^(\\d|\[0-9\]|[*+]|\{[\d,]+\})+$/.test(input.getAttribute('pattern') ?? '')

  function shapeOf(inputs: HTMLInputElement[]): CodeShape {
    return {
      boxes: inputs.length,
      longest: inputs.length > 1 ? inputs.length : (inputs[0]?.maxLength ?? -1),
      digits: inputs.some(takesDigitsOnly),
    }
  }

  function codeField(ref: number): CodeShape | NotACodeField {
    const inputs = codeInputsAt(refs[ref - 1])
    return typeof inputs === 'string' ? inputs : shapeOf(inputs)
  }

  let codeFilled: HTMLInputElement[] = []

  /** A field that shows "483 920" took "483920". */
  const bare = (code: string): string => code.replace(/[\s-]/g, '').toUpperCase()

  function fillCode(ref: number, code: string): CodeFill {
    const inputs = codeInputsAt(refs[ref - 1])
    if (typeof inputs === 'string') return inputs
    const { boxes, longest, digits } = shapeOf(inputs)
    const fits = boxes > 1 ? code.length === boxes : longest < 0 || code.length <= longest
    if (!fits || (digits && !/^\d+$/.test(code))) return 'wrong-length'
    codeFilled = inputs
    // Kept in `filled`: read_page and screenshot hide what these hold.
    const isTaken = fillInputs(inputs, code, true, (shown, sent) => bare(shown) === bare(sent))
    return isTaken ? 'filled' : 'not-taken'
  }

  function codeHasFocus(): boolean {
    return codeFilled.some(
      (input) => input.isConnected && Reflect.get(input.getRootNode(), 'activeElement') === input,
    )
  }

  function loginHasFocus(step: LoginStep): boolean {
    if (step === 'use-password') return false
    return loginFields()[step].some(
      (input) => Reflect.get(input.getRootNode(), 'activeElement') === input,
    )
  }

  function loginButton(step: LoginStep): Point | null {
    if (step === 'use-password') {
      const choice = passwordChoice()
      return choice ? pointOf(choice) : null
    }
    const [input] = loginFields()[step]
    if (!input) return null
    const SELECTOR = 'button,input[type="submit"],[role="button"]'
    let scope: Element | null = input.form ?? input.parentElement
    while (scope && !input.form && !scope.querySelector(SELECTOR)) scope = scope.parentElement
    const buttons = [...(scope?.querySelectorAll(SELECTOR) ?? [])].filter(
      (button) => isVisible(button) && !ELSEWHERE.test(nameOf(button)),
    )
    const reachedPageRoot =
      scope === null ||
      scope === document.body ||
      scope === document.documentElement ||
      scope.localName === 'body' ||
      scope.localName === 'html'
    const button =
      buttons.find((candidate) => GO.test(nameOf(candidate))) ??
      buttons.find((candidate) => candidate.getAttribute('type') === 'submit') ??
      (reachedPageRoot ? undefined : buttons.at(-1))
    return button && !button.matches(':disabled,[aria-disabled="true"]') ? pointOf(button) : null
  }

  const CURRENT = /\b(current|old|existing|present|atual|antiga|anterior|actual)\b/i
  const AGAIN =
    /\b(confirm\w*|repeat|again|re ?type|re ?enter|verify|repita|repetir|repite|novamente)\b/i
  const SIGN_IN = /\b(log ?in|sign ?in|entrar|acessar|iniciar)\b/i
  const SIGN_UP =
    /\b(sign ?up|register|create|join|get started|continue|next|cadastr\w*|criar|continuar|registr\w*|crear)\b/i

  /** How much a set of password fields looks like one for a new password; below 0 it is not. */
  function newness(form: HTMLFormElement | null, fields: HTMLInputElement[]): number {
    const names = all('button,input[type="submit"],[role="button"]')
      .filter((button) => isVisible(button) && button.closest('form') === form)
      .map(nameOf)
    const isSignIn =
      fields.length === 1 &&
      (fields.some((field) => CURRENT.test(hintOf(field))) ||
        (names.some((name) => SIGN_IN.test(name)) && !names.some((name) => SIGN_UP.test(name))))
    return (
      (fields.some((field) => field.autocomplete === 'new-password') ? 4 : 0) +
      (fields.length > 1 ? 2 : 0) -
      (isSignIn ? 3 : 0)
    )
  }

  function newPasswordFields(
    isChange: boolean,
  ): { current: HTMLInputElement[]; fresh: HTMLInputElement[] } | null {
    const inputs = all('input').filter(
      (input): input is HTMLInputElement =>
        isTag(input, 'input') &&
        // Some show what is typed in it from the start.
        (input.type === 'password' ||
          (input.type === 'text' && hasAutocomplete(input, 'new-password'))) &&
        !hasAutocomplete(input, 'one-time-code') &&
        input.maxLength !== 1 &&
        !input.matches(':disabled') &&
        !input.readOnly &&
        isVisible(input),
    )
    const forms = [...new Set(inputs.map((input) => input.form))]
      .map((form) => {
        const fields = inputs.filter((input) => input.form === form)
        return { fields, newness: newness(form, fields) }
      })
      .filter((form) => form.newness >= 0)
      .sort((one, other) => other.newness - one.newness)
    const fields = forms[0]?.fields
    if (!fields) return null
    if (!isChange) return { current: [], fresh: fields }
    const [first, second] = fields
    const named = fields.find((field) => CURRENT.test(hintOf(field)))
    const isFirst = fields.length > 2 || (second && !AGAIN.test(hintOf(second)))
    const current = named ?? (isFirst ? first : undefined)
    const fresh = fields.filter((field) => field !== current)
    return fresh.length > 0 ? { current: current ? [current] : [], fresh } : null
  }

  function viewNewPassword(isChange: boolean): NewPasswordView | null {
    const fields = newPasswordFields(isChange)
    if (!fields) return null
    const limits = fields.fresh.map(({ maxLength }) => maxLength).filter((limit) => limit > 0)
    return {
      origin: window.origin,
      current: fields.current.length > 0,
      longest: limits.length > 0 ? Math.min(...limits) : null,
    }
  }

  function newPasswordField(isChange: boolean): Point | null {
    const [field] = newPasswordFields(isChange)?.fresh ?? []
    return field ? pointOf(field) : null
  }

  function fillNewPassword(
    origin: string,
    isChange: boolean,
    current: string,
    fresh: string,
  ): boolean | null {
    // Null: nothing was written. False: something was, and not all of it was taken.
    if (window.origin !== origin) return null
    const fields = newPasswordFields(isChange)
    if (!fields) return null
    const fill = (field: HTMLInputElement, value: string): boolean => {
      filled.add(field)
      setValue(field, value)
      return field.value === value
    }
    return [
      ...fields.current.map((field) => fill(field, current)),
      ...fields.fresh.map((field) => fill(field, fresh)),
    ].every(Boolean)
  }

  function clearLogin(): void {
    for (const input of filled) {
      if (input.value === '') continue
      setNativeValue(input, '')
      input.dispatchEvent(makeInputEvent('', true))
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }
    filled.clear()
  }

  /** The styles to put back, and what covers while it is there. */
  let veiled: {
    element: Element
    property: string
    value: string
    before: string
    priority: string
  }[] = []
  /** Whether what cannot be covered must fail the covering. */
  let isStrict = false
  const VEIL_TARGET_SELECTOR =
    'input:not([type="password"]),textarea,[contenteditable],[role="textbox"],[role~="spinbutton" i],[role~="slider" i]'

  /** What a method of the element's style answers; null where there is none. */
  const styled = (element: Element, name: string, ...args: string[]): unknown => {
    const style: unknown = Reflect.get(element, 'style')
    const method: unknown =
      typeof style === 'object' && style !== null ? Reflect.get(style, name) : undefined
    return typeof method === 'function' ? Reflect.apply(method, style, args) : null
  }

  const restyle = (element: Element, property: string, value: string): void => {
    if (veiled.some((one) => one.element === element && one.property === property)) return
    const before = styled(element, 'getPropertyValue', property)
    if (before === null) {
      if (isStrict) throw new Error('An element cannot be covered.')
      return
    }
    const priority = styled(element, 'getPropertyPriority', property)
    veiled.push({
      element,
      property,
      value,
      before: typeof before === 'string' ? before : '',
      priority: typeof priority === 'string' ? priority : '',
    })
    styled(element, 'setProperty', property, value, 'important')
  }

  const veilElement = (element: Element): void => {
    restyle(element, '-webkit-text-security', 'disc')
  }

  /** The text right inside it: React and comments leave it in several pieces. */
  const ownText = (parent: Element | ShadowRoot): string =>
    [...parent.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => {
        const data: unknown = Reflect.get(node, 'data')
        return typeof data === 'string' ? data : (node.nodeValue ?? '')
      })
      .join('')

  const shownBy = (element: Element): string => {
    if (isTag(element, 'input') || isTag(element, 'textarea')) return element.value
    const isNeverDrawn = ['script', 'style', 'noscript', 'template'].includes(element.localName)
    if (isNeverDrawn) return ''
    // A shadow root is no element: what is right inside it is drawn as its host's.
    const shadow = element.shadowRoot
    return ownText(element) + (shadow ? ownText(shadow) : '')
  }

  /** Every element, however deep in shadow roots: a password may be in any. */
  const everything = (selector: string): Element[] =>
    all(selector, document, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY)

  const site = (): string => window.origin

  /** What the page shows that nothing covers, for a picture to be checked against. */
  function shownTexts(): string[] | 'changed' | 'too-much' {
    // The page may have taken a cover off since.
    const isStillCovered = veiled.every(
      ({ element, property, value }) => styled(element, 'getPropertyValue', property) === value,
    )
    if (!isStillCovered) return 'changed'
    const covered = new Set(veiled.map((one) => one.element))
    const texts = new Set<string>()
    let size = 0
    for (const element of everything('*')) {
      // These two draw dots, or nothing.
      const isMasked = isTag(element, 'input') && ['password', 'hidden'].includes(element.type)
      if (covered.has(element) || isMasked) continue
      const text = shownBy(element)
      // No shorter text holds a password that is hidden.
      if (text.length < 6 || texts.has(text)) continue
      size += text.length
      if (size > 5_000_000) return 'too-much'
      texts.add(text)
    }
    return [...texts]
  }

  /** A frame that nothing covered may show anything. True when one that is seen was hidden. */
  const hideOtherFrames = (): boolean => {
    let isSeen = false
    for (const element of everything('iframe,frame,fencedframe,object,embed')) {
      if (frameIds.has(element)) continue
      isSeen ||= isVisible(element)
      // A transition would show it a while longer.
      restyle(element, 'transition-property', 'none')
      restyle(element, 'visibility', 'hidden')
    }
    return isSeen
  }

  /** `secrets` are sources of regular expressions. True when a frame that is seen was blanked. */
  function veil(secrets: string[], expectedOrigin?: string, isHiding = false): boolean {
    // Secrets meant for another origin are not used.
    const isElsewhere =
      secrets.length > 0 && expectedOrigin !== undefined && window.origin !== expectedOrigin
    const forms = (isElsewhere ? [] : secrets).map((source) => new RegExp(source))
    isStrict = isHiding || forms.length > 0
    // The frame of a PDF is its viewer: like an image, it stays in the picture.
    const isBlanked = isHiding && document.contentType !== 'application/pdf' && hideOtherFrames()
    for (const element of filled) {
      if (element.isConnected) veilElement(element)
    }
    if (forms.length === 0) {
      const candidates = all(VEIL_TARGET_SELECTOR, document, MAX_SCAN_NODES)
      for (const element of candidates) {
        if (isTag(element, 'input')) {
          if (isSecretInput(element) || (isRangeWidget(element) && isSecretRangeWidget(element))) {
            veilElement(element)
          }
        } else if (isTag(element, 'textarea')) {
          if (isSecretTextarea(element)) veilElement(element)
        } else if (isCustomTextbox(element) && isSecretCustomTextbox(element)) {
          veilElement(element)
        } else if (isRangeWidget(element) && isSecretRangeWidget(element)) {
          veilElement(element)
        }
      }
      return isBlanked
    }
    const holds = (text: string): boolean => forms.some((form) => form.test(text))
    const found = everything('*').filter((element) => {
      if (isTag(element, 'input')) {
        return (
          holds(element.value) ||
          isSecretInput(element) ||
          (isRangeWidget(element) && isSecretRangeWidget(element))
        )
      }
      if (isTag(element, 'textarea')) return holds(element.value) || isSecretTextarea(element)
      if (isCustomTextbox(element) && isSecretCustomTextbox(element)) return true
      if (isRangeWidget(element) && isSecretRangeWidget(element)) return true
      return holds(shownBy(element))
    })
    for (const element of found) {
      veilElement(element)
      // A closed list draws its chosen option itself.
      const list = element.localName === 'option' ? element.closest('select') : null
      if (list) veilElement(list)
    }
    return isBlanked
  }

  function unveil(): void {
    for (const { element, property, before, priority } of veiled) {
      styled(element, 'setProperty', property, before, priority)
    }
    veiled = []
  }

  return {
    ...cursor,
    read,
    readFrame,
    resetFrameIds,
    setFrameId,
    locate,
    scrollLocalTo,
    hasFocusOn,
    spinbuttonHasFocus,
    focusElement,
    focusedTarget,
    checkFocusedToken,
    actionContext,
    toggleState,
    fieldValue,
    reveal,
    selectText,
    choose,
    viewLogin,
    loginField,
    fillLogin,
    codeField,
    fillCode,
    codeHasFocus,
    loginHasFocus,
    loginButton,
    viewNewPassword,
    newPasswordField,
    fillNewPassword,
    clearLogin,
    site,
    shownTexts,
    veil,
    unveil,
  }
}
