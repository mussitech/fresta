import {
  asksUsername as classifyAsksUsername,
  boundSignal,
  hasAutocompleteToken,
  hasCodeNegativeSignal,
  isCheckoutContext,
  isExcludedField,
  isNewsletterOrNonLoginForm,
  isNonLoginAutocomplete,
  MAX_SIGNAL_LENGTH,
  mayBeUsername as classifyMayBeUsername,
  parseFilterOpacity,
  type FieldSignals,
  type PageLoginSignals,
} from '../shared/login-fields.ts'

/** Finding the fields of a sign-in, for whatever runs beside a page. */

/** Safe native DOM prototype descriptors immune to HTMLFormElement / Document DOM clobbering. */
const formElementsDescriptor = Object.getOwnPropertyDescriptor(
  HTMLFormElement.prototype,
  'elements',
)
const parentElementDescriptor = Object.getOwnPropertyDescriptor(Node.prototype, 'parentElement')
const parentNodeDescriptor = Object.getOwnPropertyDescriptor(Node.prototype, 'parentNode')
const ownerDocumentDescriptor = Object.getOwnPropertyDescriptor(Node.prototype, 'ownerDocument')
const shadowRootDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'shadowRoot')
const shadowHostDescriptor = Object.getOwnPropertyDescriptor(ShadowRoot.prototype, 'host')
const assignedSlotDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'assignedSlot')
const clientLeftDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'clientLeft')
const clientTopDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'clientTop')
const clientWidthDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')
const clientHeightDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')
const offsetWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
const offsetHeightDescriptor = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  'offsetHeight',
)
const documentActiveElementDescriptor = Object.getOwnPropertyDescriptor(
  Document.prototype,
  'activeElement',
)
const shadowActiveElementDescriptor = Object.getOwnPropertyDescriptor(
  ShadowRoot.prototype,
  'activeElement',
)
const documentBodyDescriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'body')
const documentElementDescriptor = Object.getOwnPropertyDescriptor(
  Document.prototype,
  'documentElement',
)
const documentTitleDescriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'title')

export function formElementsOf(form: HTMLFormElement): HTMLFormControlsCollection | null {
  if (!formElementsDescriptor?.get) return null
  const value: unknown = formElementsDescriptor.get.call(form)
  return value instanceof HTMLFormControlsCollection ? value : null
}

function parentElementOf(node: Node): Element | null {
  if (!parentElementDescriptor?.get) return node.parentElement
  const value: unknown = parentElementDescriptor.get.call(node)
  return value instanceof Element ? value : null
}

function parentNodeOf(node: Node): Node | null {
  if (!parentNodeDescriptor?.get) return node.parentNode
  const value: unknown = parentNodeDescriptor.get.call(node)
  return value instanceof Node ? value : null
}

export function ownerDocumentOf(node: Node): Document {
  if (node instanceof Document) return node
  if (!ownerDocumentDescriptor?.get) return document
  const value: unknown = ownerDocumentDescriptor.get.call(node)
  return value instanceof Document ? value : document
}

export function shadowRootOf(element: Element): ShadowRoot | null {
  if (!shadowRootDescriptor?.get) return null
  const value: unknown = shadowRootDescriptor.get.call(element)
  return value instanceof ShadowRoot ? value : null
}

function hostOf(root: ShadowRoot): Element | null {
  if (!shadowHostDescriptor?.get) return null
  const value: unknown = shadowHostDescriptor.get.call(root)
  return value instanceof Element ? value : null
}

function assignedSlotOf(element: Element): HTMLSlotElement | null {
  if (!assignedSlotDescriptor?.get) return null
  const value: unknown = assignedSlotDescriptor.get.call(element)
  return value instanceof HTMLSlotElement ? value : null
}

function numberPropOf(descriptor: PropertyDescriptor | undefined, target: Element): number | null {
  if (!descriptor?.get) return null
  const value: unknown = descriptor.get.call(target)
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function elementsFromPointOf(root: Document | ShadowRoot, x: number, y: number): Element[] | null {
  try {
    const hits =
      root instanceof ShadowRoot
        ? ShadowRoot.prototype.elementsFromPoint.call(root, x, y)
        : Document.prototype.elementsFromPoint.call(root, x, y)
    return Array.isArray(hits) ? hits : null
  } catch {
    return null
  }
}

export function activeElementOf(root: Document | ShadowRoot = document): Element | null {
  const descriptor =
    root instanceof ShadowRoot ? shadowActiveElementDescriptor : documentActiveElementDescriptor
  if (!descriptor?.get) return null
  const value: unknown = descriptor.get.call(root)
  return value instanceof Element ? value : null
}

export function bodyOf(doc: Document = document): HTMLElement | null {
  if (!documentBodyDescriptor?.get) return null
  const value: unknown = documentBodyDescriptor.get.call(doc)
  return value instanceof HTMLElement ? value : null
}

export function documentElementOf(doc: Document = document): Element | null {
  if (!documentElementDescriptor?.get) return null
  const value: unknown = documentElementDescriptor.get.call(doc)
  return value instanceof Element ? value : null
}

export function titleOf(doc: Document = document): string {
  if (!documentTitleDescriptor?.get) return ''
  const value: unknown = documentTitleDescriptor.get.call(doc)
  return typeof value === 'string' ? value : ''
}

export function createTreeWalkerOf(doc: Document, root: Node, whatToShow: number): TreeWalker {
  return Document.prototype.createTreeWalker.call(doc, root, whatToShow)
}

export function getElementByIdOf(root: Document | ShadowRoot, id: string): Element | null {
  return root instanceof ShadowRoot
    ? ShadowRoot.prototype.getElementById.call(root, id)
    : Document.prototype.getElementById.call(root, id)
}

export function hasFocusOf(doc: Document = document): boolean {
  return Document.prototype.hasFocus.call(doc)
}

export function rectOf(element: Element): DOMRect {
  return Element.prototype.getBoundingClientRect.call(element)
}

export function compareDocumentOrder(a: Node, b: Node): number {
  const pos = Node.prototype.compareDocumentPosition.call(a, b)
  if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1
  if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1
  return 0
}

export function rootOf(node: Node): Node {
  return Node.prototype.getRootNode.call(node)
}

export function queryAll(root: ParentNode, selector: string): NodeListOf<Element> {
  if (root instanceof Document) return Document.prototype.querySelectorAll.call(root, selector)
  if (root instanceof ShadowRoot) return ShadowRoot.prototype.querySelectorAll.call(root, selector)
  if (root instanceof DocumentFragment) {
    return DocumentFragment.prototype.querySelectorAll.call(root, selector)
  }
  return Element.prototype.querySelectorAll.call(root, selector)
}

export function queryOne(root: ParentNode, selector: string): Element | null {
  if (root instanceof Document) return Document.prototype.querySelector.call(root, selector)
  if (root instanceof ShadowRoot) return ShadowRoot.prototype.querySelector.call(root, selector)
  if (root instanceof DocumentFragment) {
    return DocumentFragment.prototype.querySelector.call(root, selector)
  }
  return Element.prototype.querySelector.call(root, selector)
}

export function closestOf(element: Element, selector: string): Element | null {
  return Element.prototype.closest.call(element, selector)
}

/** What a site says the field is for, in the words of the HTML standard. */
export const isFor = (
  input: HTMLInputElement,
  use: 'username' | 'new-password' | 'one-time-code',
): boolean => hasAutocompleteToken(input.autocomplete, use)

/** "Show password" turns the field into plain text: it is still the password. */
const passwords = new WeakSet<HTMLInputElement>()

/** Records an input as a password field (used by trusted typing and browser autofill). */
export const markPassword = (input: HTMLInputElement): void => {
  passwords.add(input)
}

export const isInput = (target: unknown): target is HTMLInputElement =>
  target instanceof HTMLInputElement

const MIN_EFFECTIVE_OPACITY = 0.05
const MAX_VISIBILITY_HOPS = 64
const MAX_COLLECTED_INPUTS = 500
const MAX_SHADOW_SCAN_NODES = 4000
const MAX_SHADOW_DEPTH = 8
const MAX_SCAN_ELEMENTS = 20
const MAX_LABELS = 6
const MAX_LABELLED_BY_IDS = 6
const MAX_FORM_CONTROLS = 200
const MAX_FORM_WRAPPER_ELEMENTS = 40
const MAX_OTP_WRAPPER_ELEMENTS = 40
const MAX_OTP_CONTAINER_INPUTS = 40

const CLIPPING_OVERFLOW = new Set(['hidden', 'clip', 'auto', 'scroll'])
const PAINT_CONTAIN = /\b(?:paint|strict|content)\b/i
const FIXED_BLOCK_CONTAIN = /\b(?:paint|layout|strict|content)\b/i
const FIXED_BLOCK_CONTAINER_TYPE = /\b(?:size|inline-size)\b/i
const FIXED_BLOCK_WILL_CHANGE =
  /\b(?:transform|perspective|filter|backdrop-filter|translate|rotate|scale)\b/i

const isActiveCssValue = (value: string): boolean => {
  const trimmed = value.trim()
  return trimmed !== '' && trimmed !== 'none'
}

function hasNonAxisAlignedTransform(style: CSSStyleDeclaration): boolean {
  if (isActiveCssValue(style.rotate)) return true
  if (isActiveCssValue(style.getPropertyValue('scale'))) return true
  if (!isActiveCssValue(style.transform)) return false
  try {
    const matrix = new DOMMatrix(style.transform)
    return (
      !matrix.is2D ||
      Math.abs(matrix.b) > 1e-6 ||
      Math.abs(matrix.c) > 1e-6 ||
      matrix.a < 0 ||
      matrix.d < 0
    )
  } catch {
    return true
  }
}

function createsFixedBlock(style: CSSStyleDeclaration): boolean {
  return (
    isActiveCssValue(style.transform) ||
    isActiveCssValue(style.perspective) ||
    isActiveCssValue(style.filter) ||
    isActiveCssValue(style.getPropertyValue('backdrop-filter')) ||
    isActiveCssValue(style.getPropertyValue('translate')) ||
    isActiveCssValue(style.getPropertyValue('rotate')) ||
    isActiveCssValue(style.getPropertyValue('scale')) ||
    style.contentVisibility === 'auto' ||
    FIXED_BLOCK_CONTAIN.test(style.contain) ||
    FIXED_BLOCK_CONTAINER_TYPE.test(style.getPropertyValue('container-type')) ||
    FIXED_BLOCK_WILL_CHANGE.test(style.willChange)
  )
}

function paddingClipBoxOf(
  node: Element,
  ancestorRect: DOMRect,
  style: CSSStyleDeclaration,
): { left: number; top: number; right: number; bottom: number } {
  const bl = Number.parseFloat(style.borderLeftWidth) || 0
  const bt = Number.parseFloat(style.borderTopWidth) || 0
  const br = Number.parseFloat(style.borderRightWidth) || 0
  const bb = Number.parseFloat(style.borderBottomWidth) || 0

  if (node instanceof HTMLElement) {
    const offsetW = numberPropOf(offsetWidthDescriptor, node)
    const offsetH = numberPropOf(offsetHeightDescriptor, node)
    const clientL = numberPropOf(clientLeftDescriptor, node)
    const clientT = numberPropOf(clientTopDescriptor, node)
    const clientW = numberPropOf(clientWidthDescriptor, node)
    const clientH = numberPropOf(clientHeightDescriptor, node)

    if (
      offsetW !== null &&
      offsetH !== null &&
      clientL !== null &&
      clientT !== null &&
      clientW !== null &&
      clientH !== null
    ) {
      const scaleX = offsetW > 0 ? ancestorRect.width / offsetW : 1
      const scaleY = offsetH > 0 ? ancestorRect.height / offsetH : 1
      const leftInset = clientL === 0 && bl > 0 ? bl : clientL
      const topInset = clientT === 0 && bt > 0 ? bt : clientT
      const innerLeft = ancestorRect.left + leftInset * scaleX
      const innerTop = ancestorRect.top + topInset * scaleY
      const innerRight = Math.min(ancestorRect.right - br * scaleX, innerLeft + clientW * scaleX)
      const innerBottom = Math.min(ancestorRect.bottom - bb * scaleY, innerTop + clientH * scaleY)
      return { left: innerLeft, top: innerTop, right: innerRight, bottom: innerBottom }
    }
  }

  return {
    left: ancestorRect.left + bl,
    top: ancestorRect.top + bt,
    right: ancestorRect.right - br,
    bottom: ancestorRect.bottom - bb,
  }
}

function hitsElementAt(element: Element, x: number, y: number): boolean {
  let target: Element = element
  for (let depth = 0; depth <= MAX_SHADOW_DEPTH; depth++) {
    const root = rootOf(target)
    if (root instanceof Document) {
      const hits = elementsFromPointOf(root, x, y)
      return hits !== null && hits.includes(target)
    }
    if (root instanceof ShadowRoot) {
      const hits = elementsFromPointOf(root, x, y)
      if (!hits || !hits.includes(target)) return false
      const host = hostOf(root)
      if (!host) return false
      target = host
      continue
    }
    return false
  }
  return false
}

function passesClipHitTest(
  element: Element,
  left: number,
  top: number,
  right: number,
  bottom: number,
): boolean {
  const vpLeft = Math.max(left, 0)
  const vpTop = Math.max(top, 0)
  const vpRight = Math.min(right, window.innerWidth)
  const vpBottom = Math.min(bottom, window.innerHeight)
  // Fail closed when offscreen or smaller than an interior 3x3px hit-test box.
  if (vpRight - vpLeft <= 3 || vpBottom - vpTop <= 3) return false
  const cx = (vpLeft + vpRight) / 2
  const cy = (vpTop + vpBottom) / 2
  const half = 1.5
  return (
    hitsElementAt(element, cx, cy) &&
    hitsElementAt(element, cx - half, cy - half) &&
    hitsElementAt(element, cx + half, cy - half) &&
    hitsElementAt(element, cx - half, cy + half) &&
    hitsElementAt(element, cx + half, cy + half)
  )
}

function nextAncestor(node: Element): Element | null {
  const slot = assignedSlotOf(node)
  if (slot) return slot
  const parent = parentElementOf(node)
  if (parent) return parent
  const root = rootOf(node)
  return root instanceof ShadowRoot ? hostOf(root) : null
}

function checkElementVisible(element: Element, requireInViewport: boolean): boolean {
  if (!element.isConnected) return false
  if (Element.prototype.getClientRects.call(element).length === 0) return false
  const rect = rectOf(element)
  if (rect.width <= 2 || rect.height <= 2) return false
  let visLeft = rect.left
  let visTop = rect.top
  let visRight = rect.right
  let visBottom = rect.bottom
  if (requireInViewport) {
    if (
      rect.right <= 0 ||
      rect.left >= window.innerWidth ||
      rect.bottom <= 0 ||
      rect.top >= window.innerHeight
    ) {
      return false
    }
    visLeft = Math.max(visLeft, 0)
    visTop = Math.max(visTop, 0)
    visRight = Math.min(visRight, window.innerWidth)
    visBottom = Math.min(visBottom, window.innerHeight)
    if (visRight - visLeft <= 2 || visBottom - visTop <= 2) return false
  }
  if (
    !Element.prototype.checkVisibility.call(element, {
      checkOpacity: true,
      checkVisibilityCSS: true,
      contentVisibilityAuto: true,
    })
  ) {
    return false
  }
  const doc = ownerDocumentOf(element)
  const body = bodyOf(doc)
  const docEl = documentElementOf(doc)
  let bodyPropagatesOverflow: boolean | null = null
  let effectiveOpacity = 1
  let needsHitTest = requireInViewport
  let hasClippingAncestor = false
  let hasNonAxisAligned = false
  let positioning: 'flow' | 'absolute' | 'fixed' = 'flow'
  let node: Element | null = element
  for (let hops = 0; node !== null && hops < MAX_VISIBILITY_HOPS; hops++) {
    const currentNode = node
    const style = getComputedStyle(currentNode)
    if (style.display === 'none') return false
    if (style.visibility === 'hidden' || style.visibility === 'collapse') return false
    if (style.contentVisibility === 'hidden') return false
    const opacity = Number.parseFloat(style.opacity)
    if (Number.isFinite(opacity)) effectiveOpacity *= opacity
    effectiveOpacity *= parseFilterOpacity(style.filter)
    if (effectiveOpacity <= MIN_EFFECTIVE_OPACITY) return false

    if (!needsHitTest) {
      if (isActiveCssValue(style.clipPath)) {
        needsHitTest = true
      } else {
        const legacyClip = style.getPropertyValue('clip').trim()
        if (
          (style.position === 'absolute' || style.position === 'fixed') &&
          legacyClip !== '' &&
          legacyClip !== 'auto'
        ) {
          needsHitTest = true
        }
      }
    }

    if (currentNode === element) {
      if (!needsHitTest && hasNonAxisAlignedTransform(style)) hasNonAxisAligned = true
      positioning =
        style.position === 'fixed' ? 'fixed' : style.position === 'absolute' ? 'absolute' : 'flow'
    } else if (style.display !== 'contents') {
      const fixedBlock = createsFixedBlock(style)
      const absBlock = style.position !== 'static' || fixedBlock
      const clipsByContainingBlock =
        positioning === 'flow' ||
        (positioning === 'absolute' && absBlock) ||
        (positioning === 'fixed' && fixedBlock)
      if (clipsByContainingBlock) {
        if (!(currentNode instanceof HTMLElement && style.display === 'inline')) {
          if (!needsHitTest && !hasNonAxisAligned && hasNonAxisAlignedTransform(style)) {
            hasNonAxisAligned = true
          }
          const paintClips = PAINT_CONTAIN.test(style.contain) || style.contentVisibility === 'auto'
          let skipOverflow = currentNode === docEl
          if (!skipOverflow && currentNode === body) {
            if (bodyPropagatesOverflow === null) {
              if (docEl) {
                const docElStyle = getComputedStyle(docEl)
                bodyPropagatesOverflow =
                  docElStyle.overflowX === 'visible' &&
                  docElStyle.overflowY === 'visible' &&
                  !FIXED_BLOCK_CONTAIN.test(docElStyle.contain) &&
                  docElStyle.contentVisibility !== 'auto' &&
                  !FIXED_BLOCK_CONTAIN.test(style.contain) &&
                  style.contentVisibility !== 'auto'
              } else {
                bodyPropagatesOverflow = false
              }
            }
            skipOverflow = bodyPropagatesOverflow
          }
          const clipX = paintClips || (!skipOverflow && CLIPPING_OVERFLOW.has(style.overflowX))
          const clipY = paintClips || (!skipOverflow && CLIPPING_OVERFLOW.has(style.overflowY))
          if (clipX || clipY) {
            hasClippingAncestor = true
            if (!(currentNode instanceof HTMLElement)) needsHitTest = true
            const clipBox = paddingClipBoxOf(currentNode, rectOf(currentNode), style)
            if (clipX) {
              visLeft = Math.max(visLeft, clipBox.left)
              visRight = Math.min(visRight, clipBox.right)
            }
            if (clipY) {
              visTop = Math.max(visTop, clipBox.top)
              visBottom = Math.min(visBottom, clipBox.bottom)
            }
            if (visRight - visLeft <= 2 || visBottom - visTop <= 2) return false
          }
          if (hasClippingAncestor && hasNonAxisAligned) needsHitTest = true
        }
        positioning =
          style.position === 'fixed' ? 'fixed' : style.position === 'absolute' ? 'absolute' : 'flow'
      }
    }

    node = nextAncestor(currentNode)
  }
  // Fail closed if the DOM exceeds MAX_VISIBILITY_HOPS without reaching the root.
  if (node !== null) return false
  if (needsHitTest && !passesClipHitTest(element, visLeft, visTop, visRight, visBottom)) {
    return false
  }
  return true
}

/** Whether `element` is genuinely rendered and not hidden or clipped by ancestors (may be scrolled off-viewport). */
export function isRenderedVisible(element: Element): boolean {
  return checkElementVisible(element, false)
}

/** Whether `element` is rendered, unclipped, and visible inside the current viewport. */
export function isVisible(element: Element): boolean {
  return checkElementVisible(element, true)
}

function collectVisibleInputs(
  root: ParentNode,
  out: HTMLInputElement[],
  shadowBudget: { visited: number },
  depth: number,
  seen: Set<HTMLInputElement>,
): void {
  if (depth > MAX_SHADOW_DEPTH || out.length >= MAX_COLLECTED_INPUTS) return
  for (const element of queryAll(root, 'input')) {
    if (out.length >= MAX_COLLECTED_INPUTS) break
    if (isInput(element) && !seen.has(element) && isRenderedVisible(element)) {
      seen.add(element)
      out.push(element)
    }
  }
  if (depth >= MAX_SHADOW_DEPTH || shadowBudget.visited >= MAX_SHADOW_SCAN_NODES) return
  const doc = ownerDocumentOf(root)
  const walker = createTreeWalkerOf(doc, root, NodeFilter.SHOW_ELEMENT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (++shadowBudget.visited > MAX_SHADOW_SCAN_NODES) return
    if (!(node instanceof Element)) continue
    const shadow = shadowRootOf(node)
    if (!shadow) continue
    collectVisibleInputs(shadow, out, shadowBudget, depth + 1, seen)
    if (out.length >= MAX_COLLECTED_INPUTS || shadowBudget.visited >= MAX_SHADOW_SCAN_NODES) return
  }
}

export function inputs(root: Document | ShadowRoot = document): HTMLInputElement[] {
  const out: HTMLInputElement[] = []
  collectVisibleInputs(root, out, { visited: 0 }, 0, new Set())
  return out
}

/** Bounded rendered-visible inputs inside a specific container (`<form>` or `<dialog>`). */
export function inputsIn(container: Element): HTMLInputElement[] {
  const out: HTMLInputElement[] = []
  const seen = new Set<HTMLInputElement>()
  collectVisibleInputs(container, out, { visited: 0 }, 0, seen)
  if (container instanceof HTMLFormElement) {
    const elements = formElementsOf(container)
    if (elements) {
      let addedExternal = false
      const limit = Math.min(elements.length, MAX_SHADOW_SCAN_NODES)
      for (let index = 0; index < limit && out.length < MAX_COLLECTED_INPUTS; index++) {
        const element = elements[index]
        if (element && isInput(element) && !seen.has(element) && isRenderedVisible(element)) {
          seen.add(element)
          out.push(element)
          addedExternal = true
        }
      }
      if (addedExternal) out.sort(compareDocumentOrder)
    }
  }
  return out
}

export const isPassword = (input: HTMLInputElement): boolean =>
  input.type === 'password' || passwords.has(input)

/** Where a username, an email or a code goes. */
export const isText = (input: HTMLInputElement): boolean =>
  !isPassword(input) && ['text', 'email', 'tel', 'number'].includes(input.type)

/** Nearest enclosing form or modal dialog that scopes sibling fields and headings. */
export function containerOf(input: HTMLInputElement): Element | null {
  return input.form ?? closestOf(input, 'dialog, [role="dialog"], [aria-modal="true"]')
}

const HEADING_SELECTOR = 'h1, h2, h3, legend, [role="heading"]'
const PAGE_HEADING_SELECTORS = ['main h1', 'main h2', 'h1', '[role="heading"]'] as const
const SUBMIT_SELECTOR =
  'button[type="submit"], input[type="submit"], button:not([type="button"]):not([type="reset"])'
const SVG_NS = 'http://www.w3.org/2000/svg'
const SKIP_TEXT_PARENTS = new Set(['script', 'style', 'noscript', 'template'])
const SKIP_SVG_TEXT_PARENTS = new Set(['title', 'desc'])
const SPA_ROOT_IDS = new Set(['root', 'app', '__next', '__nuxt', 'svelte', 'gatsby-focus-wrapper'])

function isSkippedTextParent(parent: Element): boolean {
  const name = parent.localName.toLowerCase()
  if (SKIP_TEXT_PARENTS.has(name)) return true
  return parent.namespaceURI === SVG_NS && SKIP_SVG_TEXT_PARENTS.has(name)
}

/** Extracts up to `maxChars` of normalized text using a bounded `TreeWalker` without `.textContent`. */
export function readBoundedText(root: Node, maxChars = MAX_SIGNAL_LENGTH): string {
  const doc = ownerDocumentOf(root)
  const walker = createTreeWalkerOf(doc, root, NodeFilter.SHOW_TEXT)
  const maxNodes = maxChars > MAX_SIGNAL_LENGTH ? 2000 : 256
  const chunks: string[] = []
  let remaining = maxChars
  let visited = 0
  for (let current = walker.nextNode(); current !== null; current = walker.nextNode()) {
    if (++visited > maxNodes) break
    const parent = parentElementOf(current)
    if (parent && isSkippedTextParent(parent)) continue
    const raw = current.nodeValue
    if (!raw) continue
    const sliceLimit = remaining * 4 + 64
    const bounded = raw.length > sliceLimit ? raw.slice(0, sliceLimit) : raw
    const clean = bounded.replace(/\s+/g, ' ').trim()
    if (clean === '') continue
    if (chunks.length > 0) {
      if (remaining <= 1) break
      remaining -= 1
    }
    if (clean.length >= remaining) {
      chunks.push(clean.slice(0, remaining))
      break
    }
    chunks.push(clean)
    remaining -= clean.length
    if (remaining <= 0) break
  }
  return chunks.join(' ').trim()
}

function labelTextOf(input: HTMLInputElement): string {
  const { labels } = input
  if (!labels || labels.length === 0) return ''
  const parts: string[] = []
  const limit = Math.min(labels.length, MAX_LABELS)
  for (let index = 0; index < limit; index++) {
    const label = labels[index]
    if (!label) continue
    const text = readBoundedText(label)
    if (text !== '') {
      parts.push(text)
      if (parts.length >= 4) break
    }
  }
  return boundSignal(parts.join(' '))
}

function ariaLabelOf(input: HTMLInputElement): string {
  const parts: string[] = []
  const direct = boundSignal(input.getAttribute('aria-label') ?? '')
  if (direct !== '') parts.push(direct)
  const labelledBy = boundSignal(input.getAttribute('aria-labelledby') ?? '')
  if (labelledBy !== '') {
    const root = rootOf(input)
    const lookup = root instanceof Document || root instanceof ShadowRoot ? root : null
    if (lookup) {
      const seenIds = new Set<string>()
      for (const id of labelledBy.split(' ')) {
        if (id === '' || seenIds.has(id)) continue
        seenIds.add(id)
        if (seenIds.size > MAX_LABELLED_BY_IDS) break
        const target = getElementByIdOf(lookup, id)
        if (!target || isInput(target)) continue
        const text = readBoundedText(target)
        if (text !== '') parts.push(text)
      }
    }
  }
  return boundSignal(parts.join(' '))
}

function collectHeadings(root: ParentNode): string {
  const parts: string[] = []
  let scanned = 0
  for (const element of queryAll(root, HEADING_SELECTOR)) {
    if (++scanned > MAX_SCAN_ELEMENTS) break
    if (!isRenderedVisible(element)) continue
    const text = readBoundedText(element)
    if (text !== '') {
      parts.push(text)
      if (parts.length >= 2) break
    }
  }
  return boundSignal(parts.join(' '))
}

function isLocalFormWrapper(element: Element): boolean {
  const doc = ownerDocumentOf(element)
  if (element === bodyOf(doc) || element === documentElementOf(doc)) return false
  if (element.localName === 'main') return false
  if (SPA_ROOT_IDS.has(element.id.toLowerCase()) || element.hasAttribute('data-reactroot')) {
    return false
  }
  if (queryOne(element, 'footer') !== null) return false
  return hasAtMostElements(element, MAX_FORM_WRAPPER_ELEMENTS)
}

function headingTextOf(input: HTMLInputElement): string {
  if (input.form) {
    const inForm = collectHeadings(input.form)
    if (inForm !== '') return inForm
  }
  const dialog = closestOf(input, 'dialog, [role="dialog"], [aria-modal="true"]')
  if (dialog) {
    const inDialog = collectHeadings(dialog)
    if (inDialog !== '') return inDialog
  }
  // Read local headings inside header/nav/footer (e.g. <footer><h2>Newsletter</h2><form>...),
  // but never let header/nav/footer inputs inherit the page's main H1.
  const landmark = closestOf(input, 'header, nav, footer')
  if (landmark) {
    const formParent = input.form ? parentElementOf(input.form) : null
    if (
      formParent &&
      formParent !== landmark &&
      Node.prototype.contains.call(landmark, formParent) &&
      hasAtMostElements(formParent, MAX_FORM_WRAPPER_ELEMENTS)
    ) {
      const nearForm = collectHeadings(formParent)
      if (nearForm !== '') return nearForm
    }
    return collectHeadings(landmark)
  }
  const formParent = input.form ? parentElementOf(input.form) : null
  if (formParent && isLocalFormWrapper(formParent)) {
    const nearForm = collectHeadings(formParent)
    if (nearForm !== '') return nearForm
  }
  const root = rootOf(input)
  if (root instanceof ShadowRoot) {
    const inShadow = collectHeadings(root)
    if (inShadow !== '') return inShadow
  }
  for (const selector of PAGE_HEADING_SELECTORS) {
    let scanned = 0
    for (const element of queryAll(document, selector)) {
      if (++scanned > MAX_SCAN_ELEMENTS) break
      if (closestOf(element, 'footer') !== null || !isRenderedVisible(element)) continue
      const text = readBoundedText(element)
      if (text !== '') return text
    }
  }
  return ''
}

function collectSubmitText(root: ParentNode): string {
  const parts: string[] = []
  let scanned = 0
  for (const element of queryAll(root, SUBMIT_SELECTOR)) {
    if (++scanned > MAX_SCAN_ELEMENTS) break
    if (!isRenderedVisible(element)) continue
    let text = ''
    if (isInput(element)) {
      if (element.type === 'submit') text = boundSignal(element.value)
    } else {
      text = readBoundedText(element)
      if (text === '') text = boundSignal(element.getAttribute('aria-label') ?? '')
    }
    if (text !== '') {
      parts.push(text)
      if (parts.length >= 3) break
    }
  }
  return boundSignal(parts.join(' '))
}

function submitTextOf(input: HTMLInputElement): string {
  const scope = containerOf(input)
  if (scope) return collectSubmitText(scope)
  const body = bodyOf(document)
  const docEl = documentElementOf(document)
  let ancestor = parentElementOf(input)
  for (let depth = 0; ancestor && depth < 3; depth++) {
    if (ancestor === body || ancestor === docEl || ancestor.localName === 'main') {
      break
    }
    const text = collectSubmitText(ancestor)
    if (text !== '') return text
    ancestor = parentElementOf(ancestor)
  }
  return ''
}

const isHiddenSignInPassword = (element: Element, self: HTMLInputElement): boolean =>
  isInput(element) &&
  element !== self &&
  isPassword(element) &&
  !isFor(element, 'new-password') &&
  !isFor(element, 'one-time-code') &&
  !isNonLoginAutocomplete(element.autocomplete) &&
  !isRenderedVisible(element)

/** Whether the enclosing form/dialog contains a hidden sign-in password input (common in 2-step flows). */
export function hasHiddenPasswordInForm(input: HTMLInputElement): boolean {
  if (input.form) {
    const elements = formElementsOf(input.form)
    if (!elements) return false
    const limit = Math.min(elements.length, MAX_FORM_CONTROLS)
    for (let index = 0; index < limit; index++) {
      const element = elements[index]
      if (element && isHiddenSignInPassword(element, input)) return true
    }
    return false
  }
  const scope = containerOf(input)
  if (!scope) return false
  let scanned = 0
  for (const element of queryAll(scope, 'input')) {
    if (++scanned > MAX_FORM_CONTROLS) break
    if (isHiddenSignInPassword(element, input)) return true
  }
  return false
}

export const isSingleCharInput = (input: HTMLInputElement): boolean =>
  input.maxLength === 1 || input.getAttribute('maxlength')?.trim() === '1'

/** Whether an input is a visible, fillable single-char OTP box without negative cues. */
export function isSingleCharOtpBox(input: HTMLInputElement): boolean {
  if (
    input.disabled ||
    input.readOnly ||
    !isVisible(input) ||
    isPassword(input) ||
    !['text', 'tel', 'number'].includes(input.type) ||
    !isSingleCharInput(input)
  ) {
    return false
  }
  if (
    isNonLoginAutocomplete(input.autocomplete) ||
    (!isFor(input, 'one-time-code') && isFor(input, 'username'))
  ) {
    return false
  }
  const role = boundSignal(input.getAttribute('role') ?? '').toLowerCase()
  if (role === 'searchbox') return false
  const identity = {
    type: boundSignal(input.type),
    role,
    name: boundSignal(input.name),
    id: boundSignal(input.id),
    placeholder: boundSignal(input.placeholder),
    ariaLabel: ariaLabelOf(input),
    labelText: labelTextOf(input),
  }
  return !isExcludedField(identity) && !hasCodeNegativeSignal(identity)
}

function hasAtMostElements(root: ParentNode, max: number): boolean {
  const doc = ownerDocumentOf(root)
  const walker = createTreeWalkerOf(doc, root, NodeFilter.SHOW_ELEMENT)
  let count = 0
  while (walker.nextNode() !== null) {
    if (++count > max) return false
  }
  return true
}

/** Returns 6-8 visible, contiguous, aligned single-char sibling OTP inputs sorted left-to-right. */
export function segmentedOtpSiblings(input: HTMLInputElement): HTMLInputElement[] {
  if (!isSingleCharOtpBox(input)) return []
  const root = rootOf(input)
  const expectedContainer = containerOf(input)
  const body = bodyOf(document)
  const docEl = documentElementOf(document)
  const stopAt = (node: Node | null): boolean =>
    node === null ||
    node === document ||
    node === body ||
    node === docEl ||
    (node instanceof Element && node.localName === 'main')
  let container: ParentNode | null =
    parentElementOf(input) ?? (root instanceof ShadowRoot ? root : null)
  if (container instanceof Element && !stopAt(container)) {
    if (queryAll(container, 'input').length === 1) {
      const parent: ParentNode | null =
        parentElementOf(container) ??
        (parentNodeOf(container) === root && root instanceof ShadowRoot ? root : null)
      if (parent && !stopAt(parent) && hasAtMostElements(parent, MAX_OTP_WRAPPER_ELEMENTS)) {
        container = parent
      }
    }
  }
  if (!container || stopAt(container)) return []
  const rawInputs = queryAll(container, 'input')
  if (rawInputs.length < 6 || rawInputs.length > MAX_OTP_CONTAINER_INPUTS) return []
  const refTop = rectOf(input).top
  const aligned: { box: HTMLInputElement; rect: DOMRect }[] = []
  for (const element of rawInputs) {
    if (
      !isInput(element) ||
      containerOf(element) !== expectedContainer ||
      rootOf(element) !== root ||
      !isSingleCharOtpBox(element)
    ) {
      continue
    }
    const rect = rectOf(element)
    if (Math.abs(rect.top - refTop) <= 24) aligned.push({ box: element, rect })
  }
  if (aligned.length < 6) return []
  aligned.sort((a, b) => a.rect.left - b.rect.left)
  const selfIndex = aligned.findIndex((entry) => entry.box === input)
  if (selfIndex === -1) return []
  let start = selfIndex
  while (start > 0) {
    const prev = aligned[start - 1]
    const curr = aligned[start]
    if (!prev || !curr) break
    const gap = curr.rect.left - prev.rect.right
    if (gap < -4 || gap > 48) break
    start--
  }
  let end = selfIndex
  while (end + 1 < aligned.length) {
    const curr = aligned[end]
    const next = aligned[end + 1]
    if (!curr || !next) break
    const gap = next.rect.left - curr.rect.right
    if (gap < -4 || gap > 48) break
    end++
  }
  const group = aligned.slice(start, end + 1).map((entry) => entry.box)
  return group.length >= 6 && group.length <= 8 ? group : []
}

export interface FieldRelations {
  hasVisiblePasswordSibling: boolean
  isFirstVisiblePassword: boolean
  isUsernameBeforePassword: boolean
}

export interface ExtractFieldOptions {
  skipLayout?: boolean
  hasHiddenPasswordInForm?: boolean
}

export function extractPageSignals(input: HTMLInputElement): PageLoginSignals {
  return {
    hostname: boundSignal(location.hostname),
    pathname: boundSignal(location.pathname),
    title: boundSignal(titleOf(document)),
    headingText: headingTextOf(input),
    submitText: submitTextOf(input),
  }
}

export function extractFieldSignals(
  input: HTMLInputElement,
  relations: Partial<FieldRelations> = {},
  options: ExtractFieldOptions = {},
): FieldSignals {
  const singleChar = isSingleCharInput(input)
  const skipLayout = options.skipLayout ?? false
  return {
    type: boundSignal(input.type),
    autocomplete: boundSignal(input.autocomplete),
    name: boundSignal(input.name),
    id: boundSignal(input.id),
    placeholder: boundSignal(input.placeholder),
    ariaLabel: ariaLabelOf(input),
    labelText: labelTextOf(input),
    inputMode: boundSignal(input.inputMode || (input.getAttribute('inputmode') ?? '')),
    role: boundSignal(input.getAttribute('role') ?? ''),
    maxLength: singleChar ? 1 : input.maxLength,
    disabled: input.disabled,
    readOnly: input.readOnly,
    isKnownPassword: passwords.has(input),
    hasVisiblePasswordSibling: relations.hasVisiblePasswordSibling ?? false,
    isFirstVisiblePassword: relations.isFirstVisiblePassword ?? false,
    isUsernameBeforePassword: relations.isUsernameBeforePassword ?? false,
    hasHiddenPasswordInForm:
      options.hasHiddenPasswordInForm ?? (skipLayout ? false : hasHiddenPasswordInForm(input)),
    segmentedOtpCount: !skipLayout && singleChar ? segmentedOtpSiblings(input).length : 0,
  }
}

/** Whether it may hold who signs in, on whatever page it is. */
export const mayBeUsername = (input: HTMLInputElement): boolean =>
  classifyMayBeUsername(extractFieldSignals(input, {}, { skipLayout: true }))

/** Whether it asks who signs in, with no password beside it. */
export const asksUsername = (input: HTMLInputElement): boolean =>
  classifyAsksUsername(extractFieldSignals(input), extractPageSignals(input))

/** Whether field signals clearly exclude it from being a username input (search, captcha, etc.). */
export const isExcludedInput = (input: HTMLInputElement): boolean =>
  isExcludedField(extractFieldSignals(input, {}, { skipLayout: true }))

const TRIM_EDGE = new Set([
  '<',
  '>',
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
  '"',
  "'",
  ',',
  ';',
  ':',
  '.',
  '!',
  '?',
])
const FORBIDDEN_EMAIL_CHARS = new Set(['<', '>', '(', ')', '"', "'", ',', ';', ':'])

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function extractEmailToken(raw: string): string | null {
  let start = 0
  let end = raw.length
  while (start < end && TRIM_EDGE.has(raw[start] ?? '')) start++
  while (end > start && TRIM_EDGE.has(raw[end - 1] ?? '')) end--
  const token = raw.slice(start, end)
  if (token.length < 5 || token.length > 254) return null
  const at = token.indexOf('@')
  if (at <= 0 || at !== token.lastIndexOf('@') || at >= token.length - 3) return null
  for (let index = 0; index < token.length; index++) {
    const ch = token[index] ?? ''
    if (ch <= ' ' || FORBIDDEN_EMAIL_CHARS.has(ch)) return null
  }
  const domain = token.slice(at + 1)
  const dot = domain.lastIndexOf('.')
  if (dot <= 0 || dot >= domain.length - 2) return null
  if (domain.startsWith('.') || domain.includes('..')) return null
  const tld = domain.slice(dot + 1)
  if (tld.length < 2) return null
  for (let index = 0; index < tld.length; index++) {
    if (!isAsciiLetter(tld.charCodeAt(index))) return null
  }
  return token
}

/** The email a password step shows as text beside its field; empty unless there is just one. */
export function shownEmail(password: HTMLInputElement): string {
  if (!password.form) return ''
  const text = readBoundedText(password.form, 4000)
  if (text === '') return ''
  const seen = new Map<string, string>()
  for (const part of text.split(' ')) {
    if (!part.includes('@')) continue
    const email = extractEmailToken(part)
    if (!email) continue
    const key = email.toLowerCase()
    if (!seen.has(key)) {
      seen.set(key, email)
      if (seen.size > 1) return ''
    }
  }
  const [only] = seen.values()
  return seen.size === 1 && only ? only : ''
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
    if (!event.isTrusted) return
    const [target] = event.composedPath()
    if (!isInput(target)) return
    if (target.type === 'password') {
      if (!isNonLoginAutocomplete(target.autocomplete) && !isFor(target, 'one-time-code')) {
        passwords.add(target)
      }
      return
    }
    if (!isText(target) || target.disabled || target.readOnly) return
    if (
      isNonLoginAutocomplete(target.autocomplete) ||
      isFor(target, 'one-time-code') ||
      (target.getAttribute('role') ?? '').trim().toLowerCase() === 'searchbox' ||
      isSingleCharInput(target)
    ) {
      return
    }
    if (isFor(target, 'username')) {
      noteUsername(target.value)
      return
    }
    const cheapField = extractFieldSignals(target, {}, { skipLayout: true })
    const looksLikeUsername = classifyMayBeUsername(cheapField)
    const looksLikePhone = target.type === 'tel' || cheapField.inputMode.toLowerCase() === 'tel'
    if (!looksLikeUsername && !looksLikePhone) return
    const page = extractPageSignals(target)
    const blockedByContext =
      isNewsletterOrNonLoginForm(page, cheapField) || isCheckoutContext(page, cheapField)
    if (blockedByContext && !hasHiddenPasswordInForm(target)) return
    if (looksLikeUsername) {
      noteUsername(target.value)
      return
    }
    const fullField = { ...cheapField, hasHiddenPasswordInForm: hasHiddenPasswordInForm(target) }
    if (classifyAsksUsername(fullField, page)) noteUsername(target.value)
  },
  true,
)
