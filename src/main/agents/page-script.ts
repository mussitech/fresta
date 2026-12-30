import type { CursorTools, Point } from './cursor-script.ts'

export interface Target {
  x: number
  y: number
  label: string
  kind: 'select' | 'file' | 'other'
  coveredBy: string | null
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
export type LoginStep = LoginField | 'use-password'

export interface PageTools extends CursorTools {
  read: () => string
  locate: (ref: number) => Target | null
  /** Where the element is now; with `start`, also begins a smooth scroll to it if out of sight. */
  reveal: (ref: number, start: boolean) => number | null
  selectText: () => void
  choose: (ref: number, option: string) => string | null
  viewLogin: () => LoginView
  /** Where the field is inside its frame, to point at it before filling it. */
  loginField: (field: LoginField) => Point | null
  /** Fills a field only if the page is still of that site. */
  fillLogin: (origin: string, field: LoginField, value: string) => boolean
  /** The button of that step; null while there is none that works. */
  loginButton: (step: LoginStep) => Point | null
  /** The form to create an account or, for a change, to replace its password. */
  viewNewPassword: (isChange: boolean) => NewPasswordView | null
  newPasswordField: (isChange: boolean) => Point | null
  /** Fills in the new password, its confirmation and the current one, if the page is still of that site. */
  fillNewPassword: (origin: string, isChange: boolean, current: string, fresh: string) => boolean
  /** Empties every field a secret went into, wherever the page has put it since. */
  clearLogin: () => void
  /** Turns those fields, and any text of this frame with one of the secrets, into dots; or back. */
  veil: (secrets: string[]) => void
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
  const SKIPPED = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'SVG'])
  const INTERACTIVE = [
    'a[href]',
    'button',
    'input',
    'select',
    'textarea',
    'summary',
    '[onclick]',
    '[contenteditable=""]',
    '[contenteditable="true"]',
    '[tabindex]:not([tabindex="-1"])',
    ...'button link checkbox radio switch tab menuitem option combobox textbox searchbox slider'
      .split(' ')
      .map((role) => `[role="${role}"]`),
  ].join(',')

  let refs: Element[] = []

  const clean = (text: string | null | undefined): string =>
    (text ?? '').replace(/\s+/g, ' ').trim()
  /** Without the word at the cut: part of a password would not be recognised as one. */
  const short = (text: string): string =>
    text.length > 120 ? `${text.slice(0, 117).replace(/\S{1,64}$/, '')}...` : text
  const isTag = <Tag extends keyof HTMLElementTagNameMap>(
    element: Element,
    tag: Tag,
  ): element is HTMLElementTagNameMap[Tag] => element.localName === tag

  function nameOf(element: Element): string {
    const root = element.getRootNode() as Document | ShadowRoot
    const labelledBy = (element.getAttribute('aria-labelledby') ?? '')
      .split(/\s+/)
      .map((id) => (id ? root.getElementById(id)?.textContent : ''))
      .join(' ')
    const labels = 'labels' in element ? (element as HTMLInputElement).labels : null
    const button =
      isTag(element, 'input') && ['submit', 'button', 'reset'].includes(element.type)
        ? element.value
        : ''
    const own = isTag(element, 'select') ? '' : element.textContent
    const candidates = [
      element.getAttribute('aria-label'),
      labelledBy,
      labels?.[0]?.textContent,
      button,
      own,
      element.getAttribute('placeholder'),
      element.getAttribute('title'),
      element.querySelector('img[alt]')?.getAttribute('alt'),
      element.getAttribute('name'),
    ]
    return short(candidates.map(clean).find((text) => text !== '') ?? '')
  }

  function describe(element: Element): string {
    const facts: string[] = []
    let role = element.getAttribute('role') ?? element.localName
    if (isTag(element, 'a')) role = 'link'
    if (isTag(element, 'input')) {
      role = `input:${element.type}`
      if (element.type === 'checkbox' || element.type === 'radio') {
        if (element.checked) facts.push('checked')
      } else if (element.type === 'password') {
        // A password is never read back, only whether there is one.
        if (element.value) facts.push('filled')
      } else if (element.value && !['submit', 'button', 'reset'].includes(element.type)) {
        facts.push(`value "${short(element.value)}"`)
      }
    }
    if (isTag(element, 'textarea') && element.value) facts.push(`value "${short(element.value)}"`)
    if (isTag(element, 'select')) {
      facts.push(`selected "${clean(element.selectedOptions[0]?.textContent)}"`)
      const options = [...element.options].slice(0, 30).map((option) => clean(option.textContent))
      facts.push(`options ${options.join(' | ')}`)
    }
    for (const state of ['checked', 'selected', 'expanded', 'pressed']) {
      const value = element.getAttribute(`aria-${state}`)
      if (value === 'true' || (state === 'expanded' && value === 'false')) {
        facts.push(value === 'true' ? state : 'collapsed')
      }
    }
    if (element.matches(':disabled,[aria-disabled="true"]')) facts.push('disabled')
    return `${role} "${nameOf(element)}"${facts.length > 0 ? ` (${facts.join(', ')})` : ''}`
  }

  function read(): string {
    refs = []
    const lines: string[] = []
    let line = ''
    const flush = (): void => {
      if (clean(line)) lines.push(clean(line))
      line = ''
    }

    const walk = (node: Node): void => {
      if (node.nodeType === Node.TEXT_NODE) {
        line += node.nodeValue ?? ''
        return
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return
      const element = node as Element
      if (cursor.isCursor(element) || SKIPPED.has(element.tagName.toUpperCase())) return
      const style = getComputedStyle(element)
      if (style.display === 'none') return
      if (style.visibility === 'hidden' && element.childElementCount === 0) return

      if (isTag(element, 'iframe')) {
        flush()
        const inner = element.contentDocument
        if (inner) walk(inner.documentElement)
        else lines.push(`[frame from another site: ${short(element.src)}, use a screenshot]`)
        return
      }

      const block = !style.display.startsWith('inline') && style.display !== 'contents'
      if (element.matches(INTERACTIVE)) {
        flush()
        refs.push(element)
        lines.push(`[${refs.length}] ${describe(element)}`)
        // A clickable box may hold other controls; plain ones are already described.
        if (!element.querySelector(INTERACTIVE)) return
      } else if (block) flush()
      if (/^H[1-6]$/.test(element.tagName)) line += `${'#'.repeat(Number(element.tagName[1]))} `
      if (element.localName === 'li') line += '- '
      if (element.localName === 'td' || element.localName === 'th') line += ' | '
      if (isTag(element, 'img') && element.alt) line += ` [image: ${short(element.alt)}] `

      const children = element.shadowRoot
        ? element.shadowRoot.childNodes
        : isTag(element, 'slot') && element.assignedNodes().length > 0
          ? element.assignedNodes()
          : element.childNodes
      for (const child of children) walk(child)
      if (block && style.display !== 'table-cell') flush()
    }
    walk(document.documentElement)
    flush()
    return lines.join('\n')
  }

  /** The middle of an element on the screen, and what a click there would reach. */
  function aim(element: Element): Point & { hit: Element | null; reached: boolean } {
    const box = element.getBoundingClientRect()
    let x = box.x + box.width / 2
    let y = box.y + box.height / 2
    const root = element.getRootNode() as Document | ShadowRoot
    const hit = root.elementFromPoint(x, y)
    const label = hit?.closest('label')
    const reached =
      hit !== null &&
      (element.contains(hit) || hit.contains(element) || (label?.contains(element) ?? false))
    for (
      let view = element.ownerDocument.defaultView;
      view?.frameElement;
      view = view.parent as typeof view
    ) {
      const frame = view.frameElement.getBoundingClientRect()
      x += frame.x
      y += frame.y
    }
    return { x, y, hit, reached }
  }

  /** The page only moves when it must. Inside a frame there is no telling what the frame hides. */
  const mustScroll = (element: Element): boolean =>
    !aim(element).reached || element.ownerDocument !== document

  function locate(ref: number): Target | null {
    const element = refs[ref - 1]
    if (!element?.isConnected) return null
    if (mustScroll(element)) {
      element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    }
    const { x, y, hit, reached } = aim(element)
    const file = isTag(element, 'input') && element.type === 'file'
    return {
      x,
      y,
      label: nameOf(element) || element.localName,
      kind: isTag(element, 'select') ? 'select' : file ? 'file' : 'other',
      coveredBy: reached
        ? null
        : hit
          ? short(`${hit.localName} "${clean(hit.textContent)}"`)
          : 'nothing',
    }
  }

  function selectText(): void {
    let active = document.activeElement
    while (active) {
      const deeper = isTag(active, 'iframe')
        ? active.contentDocument?.activeElement
        : active.shadowRoot?.activeElement
      if (!deeper) break
      active = deeper
    }
    if (!active) return
    if (isTag(active, 'input') || isTag(active, 'textarea')) active.select()
    else active.ownerDocument.getSelection()?.selectAllChildren(active)
  }

  function choose(ref: number, wanted: string): string | null {
    const element = refs[ref - 1]
    if (!element?.isConnected || !isTag(element, 'select')) return null
    const option = [...element.options].find(
      (candidate) => clean(candidate.textContent) === clean(wanted) || candidate.value === wanted,
    )
    if (!option) return null
    element.value = option.value
    element.dispatchEvent(new Event('input', { bubbles: true }))
    element.dispatchEvent(new Event('change', { bubbles: true }))
    return nameOf(element) || 'list'
  }

  function reveal(ref: number, start: boolean): number | null {
    const element = refs[ref - 1]
    if (!element?.isConnected) return null
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
    if (start && !calm && mustScroll(element)) {
      element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' })
    }
    return aim(element).y
  }

  const USERNAME = /\b(user ?name|user|e ?mail|login|account|usu[aá]rio|cpf)\b/i
  const STRONG_CODE =
    /\b(totp|otp|2fa|mfa|authenticator|one[- ]?time|verification\s+code|security\s+code|passcode|c[oó]digo\s+de\s+verifica[cç][aã]o|c[oó]digo\s+de\s+verificaci[oó]n)\b/i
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
    /\b(log ?in|sign ?in|continue|next|submit|verify|confirm|send|email me|entrar|acessar|continuar|pr[oó]ximo|avan[cç]ar|enviar|verificar|confirmar)\b/i
  const ELSEWHERE =
    /google|facebook|apple|microsoft|github|passkey|\b(show|hide|forgot|back|cancel|resend|register|sign ?up|create|different|change|mostrar|esquec\w*|voltar|cancelar|reenviar|cadastr\w*|criar)\b/i
  const USE_PASSWORD =
    /\b(use|using|with|enter|via)\b.*\bpassword\b|\bpassword instead\b|\b(usar|com|digitar)\b.*\bsenha\b|^(password|senha)$/i

  const currentLocation = (): string =>
    `${window.location.pathname}${window.location.search}${window.location.hash}`

  /** Every matching element, also inside open shadow roots. */
  function all(selector: string, root: Document | ShadowRoot = document): Element[] {
    return [...root.querySelectorAll('*')].flatMap((element) => [
      ...(element.matches(selector) ? [element] : []),
      ...(element.shadowRoot ? all(selector, element.shadowRoot) : []),
    ])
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

  function loginFields(): Record<LoginField, HTMLInputElement[]> {
    const inputs = visibleLoginInputs(false)
    const code = findCodeInputs(inputs)
    const password = inputs.filter((input) => input.type === 'password' && !code.includes(input))
    const names = inputs.filter(
      (input) =>
        input.type !== 'password' &&
        !code.includes(input) &&
        !input.closest('footer') &&
        (input.type === 'email' || USERNAME.test(hintOf(input))),
    )
    const [first] = password
    // With a password in sight, the username is the field right before it.
    const before = first
      ? inputs
          .slice(0, inputs.indexOf(first))
          .filter((input) => input.type !== 'password' && input.form === first.form)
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

  const filled = new Set<HTMLInputElement>()

  function setValue(input: HTMLInputElement, value: string): void {
    input.focus()
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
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
    inputs.forEach((input, index) => {
      if (field !== 'username') filled.add(input)
      setValue(input, inputs.length > 1 ? (value[index] ?? '') : value)
    })
    return inputs.length > 0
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
    const button =
      buttons.find((candidate) => GO.test(nameOf(candidate))) ??
      buttons.find((candidate) => candidate.getAttribute('type') === 'submit') ??
      buttons.at(-1)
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
  ): boolean {
    if (window.origin !== origin) return false
    const fields = newPasswordFields(isChange)
    if (!fields) return false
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
      input.value = ''
      input.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }
    filled.clear()
  }

  const veiled = new Map<HTMLElement, string>()

  function veil(secrets: string[]): void {
    const holds = (text: string | null): boolean =>
      text !== null && secrets.some((secret) => text.includes(secret))
    const found = all('*').filter((element) =>
      isTag(element, 'input') || isTag(element, 'textarea')
        ? holds(element.value) || filled.has(element as HTMLInputElement)
        : [...element.childNodes].some(({ nodeType, data }: Node & { data?: string }) =>
            nodeType === Node.TEXT_NODE ? holds(data ?? null) : false,
          ),
    ) as HTMLElement[]
    for (const element of found) {
      veiled.set(element, element.style.getPropertyValue('-webkit-text-security'))
      element.style.setProperty('-webkit-text-security', 'disc', 'important')
    }
  }

  function unveil(): void {
    for (const [element, before] of veiled) {
      element.style.setProperty('-webkit-text-security', before)
    }
    veiled.clear()
  }

  return {
    ...cursor,
    read,
    locate,
    reveal,
    selectText,
    choose,
    viewLogin,
    loginField,
    fillLogin,
    loginButton,
    viewNewPassword,
    newPasswordField,
    fillNewPassword,
    clearLogin,
    veil,
    unveil,
  }
}
