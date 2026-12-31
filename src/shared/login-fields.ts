import type { FieldKind } from './logins.ts'

/** Maximum characters inspected from any single DOM signal (bounds matching and prevents ReDoS). */
export const MAX_SIGNAL_LENGTH = 200

/** Bounded signals extracted from a single input and its immediate form/group relationship. */
export interface FieldSignals {
  type: string
  autocomplete: string
  name: string
  id: string
  placeholder: string
  ariaLabel: string
  labelText: string
  inputMode: string
  role: string
  maxLength: number
  disabled: boolean
  readOnly: boolean
  isKnownPassword: boolean
  hasVisiblePasswordSibling: boolean
  isFirstVisiblePassword: boolean
  isUsernameBeforePassword: boolean
  hasHiddenPasswordInForm: boolean
  segmentedOtpCount: number
}

/** Bounded page and enclosing form/dialog signals around an input. */
export interface PageLoginSignals {
  hostname: string
  pathname: string
  title: string
  headingText: string
  submitText: string
}

const TEXT_TYPES = new Set(['', 'text', 'email', 'tel', 'number'])

const NON_LOGIN_AUTOCOMPLETE = new Set([
  'cc-name',
  'cc-given-name',
  'cc-additional-name',
  'cc-family-name',
  'cc-number',
  'cc-exp',
  'cc-exp-month',
  'cc-exp-year',
  'cc-csc',
  'cc-type',
  'transaction-currency',
  'transaction-amount',
  'street-address',
  'address-line1',
  'address-line2',
  'address-line3',
  'address-level1',
  'address-level2',
  'address-level3',
  'address-level4',
  'postal-code',
  'country',
  'country-name',
  'bday',
  'bday-day',
  'bday-month',
  'bday-year',
  'organization',
  'organization-title',
  'given-name',
  'additional-name',
  'family-name',
  'honorific-prefix',
  'honorific-suffix',
  'sex',
  'url',
  'photo',
  'language',
])

const EMAIL_ADDRESS_PHRASE =
  /\b(?:e ?mail|correo)\s+(?:address|endereco|direccion)\b|\b(?:endereco|direccion)\s+(?:de\s+)?(?:e ?mail|correo)\b/gi

const USERNAME_NEGATIVE =
  /\b(search\w*|filter\w*|filtr\w*|query|busca\w*|pesquis\w*|coupon\w*|cupom|cupon|promo\w*|voucher\w*|discount\w*|desconto|descuento|referral\w*|captcha|recaptcha|hcaptcha|turnstile|address|endereco|direccion|street|zip|postal|postcode|cep|city|cidade|ciudad|state|estado|card|cartao|tarjeta|cvv|cvc|csc|iban|swift|comment\w*|comentario\w*|message|mensagem|mensaje|subject|assunto|asunto|bio|note|notes|observacao|amount|valor|monto|price|preco|precio|quantity|qty|quantidade|cantidad|newsletter|subscribe\w*|inscrev\w*|boletim|suscrib\w*)\b/i

const USERNAME_KEYWORD =
  /\b(user(?: ?name| ?id)?|e ?mail|login(?:fmt)?|account(?: ?(?:name|id))?|apple ?id|identifier|sign ?in|log ?in|handle|usuario|correo|conta|cuenta|cpf|cnpj)\b/i

const PHONE_USERNAME_KEYWORD = /\b(phone|tel(?:ephone|efone|efono)?|celular|mobile|movil)\b/i

const CODE_NEGATIVE =
  /\b(zip|postal|postcode|cep|promo\w*|coupon\w*|cupom|cupon|voucher\w*|discount\w*|desconto|descuento|referral\w*|indicacao|referido|invite|convite|gift|presente|regalo|country|pais|area|ddd|ddi|dial|calling|cvv|cvc|csc|card|cartao|tarjeta|credit|credito|debit|debito|iban|swift|bic|routing|barcode|barras|sku|product|produto|producto|order|pedido|track\w*|rastre\w*|captcha|recaptcha|hcaptcha|turnstile|search\w*|busca\w*|pesquis\w*|filter\w*|filtr\w*|color|colour|hex|currency|moeda|moneda|source|tax|vat|cpf|cnpj|ssn)\b/i

const CODE_KEYWORD =
  /\b(one ?time|otp\d*|totp\d*|2fa\d*|mfa\d*|auth(?:enticat(?:ion|or))? ?code|authenticator|autenticador|verification ?code|verify ?code|security ?code|pass ?code|(?:\d+|four|six|eight) ?digit ?code|codigo (?:de )?(?:verificac(?:ao|ion)|seguranca|seguridad|acesso|acceso|autenticac(?:ao|ion)|confirmac(?:ao|ion)|sms|2fa|mfa|otp|unico|temporari[oa]|temporal)|(?:verificac(?:ao|ion)|autenticac(?:ao|ion)|seguranca|seguridad) ?codigo)\b/i

const LOGIN_HOST_TOKEN =
  /^(?:login|signin|auth|idmsa|accounts?|sso|idp|oauth|passport|identity)\d*$/i

const LOGIN_CONTEXT_PATTERN =
  /\b(log ?in|sign ?in|auth(?:enticat\w*|oriz\w*)?|accounts?|session|sessao|entrar|acess(?:ar|o)|iniciar|sesion|identif\w*|oauth\d*|sso|2fa|mfa|verif(?:y|ic\w*))\b/i

const EXPLICIT_LOGIN_FORM_PATTERN = /\b(log ?in|sign ?in|entrar|acessar|iniciar sesion)\b/i

const OTP_CONTEXT_PATTERN =
  /\b(otp|totp|2fa|mfa|one ?time|two ?factor|second ?factor|dois fatores|dos factores|duas etapas|dos pasos|pass ?code|authenticator|autenticador|verif(?:y|ic\w*)|security ?code|auth(?:enticat(?:ion|or))? ?code|codigo (?:de )?(?:verificac(?:ao|ion)|seguranca|seguridad|acesso|acceso|autenticac(?:ao|ion)|confirmac(?:ao|ion)|sms|2fa|mfa|otp|unico|temporari[oa]|temporal))\b/i

const NEWSLETTER_PATTERN =
  /\b(subscribe\w*|newsletter|inscrev\w*|inscricao|boletim|notify|notifiq\w*|mailing ?list|suscrib\w*)\b/i

const NON_LOGIN_SUBMIT_PATTERN =
  /\b(subscribe\w*|newsletter|inscrev\w*|inscricao|boletim|cadastr\w*|join|notify|notifiq\w*|suscrib\w*|post comment|send message|enviar mensagem|enviar mensaje|place order|complete order|pay now|finalizar compra|checkout)\b/i

const CHECKOUT_CONTEXT_PATTERN =
  /\b(checkout|cart|carrinho|carrito|billing|shipping|entrega|envio|payment|pagamento|pago|order|pedido|invoice|fatura|factura)\b/i

/** Truncates to `MAX_SIGNAL_LENGTH` first (O(1) bound) and collapses whitespace. */
export function boundSignal(value: string): string {
  const sliced = value.length > MAX_SIGNAL_LENGTH ? value.slice(0, MAX_SIGNAL_LENGTH) : value
  return sliced.replace(/\s+/g, ' ').trim()
}

function normalizeSignal(value: string): string {
  const sliced = value.length > MAX_SIGNAL_LENGTH ? value.slice(0, MAX_SIGNAL_LENGTH) : value
  return sliced
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .replace(/[\s_\-/.,:;?!()[\]{}&=]+/g, ' ')
    .trim()
    .toLowerCase()
}

function joinNormalized(parts: readonly string[]): string {
  const out: string[] = []
  for (const part of parts) {
    const clean = normalizeSignal(part)
    if (clean !== '') out.push(clean)
  }
  return out.join(' ')
}

function autocompleteTokens(autocomplete: string): string[] {
  const bounded = boundSignal(autocomplete).toLowerCase()
  return bounded === '' ? [] : bounded.split(' ')
}

/** Whether `autocomplete` declares a standard token (e.g. `username` in `username webauthn`). */
export function hasAutocompleteToken(autocomplete: string, token: string): boolean {
  if (token === '') return false
  return autocompleteTokens(autocomplete).includes(token.toLowerCase())
}

/** Whether `autocomplete` declares a payment, address, or profile token unrelated to sign-in. */
export function isNonLoginAutocomplete(autocomplete: string): boolean {
  return autocompleteTokens(autocomplete).some((token) => NON_LOGIN_AUTOCOMPLETE.has(token))
}

type FieldIdentity = Pick<FieldSignals, 'name' | 'id' | 'placeholder' | 'ariaLabel' | 'labelText'>

function fieldIdentityText(field: FieldIdentity): string {
  return joinNormalized([field.name, field.id, field.placeholder, field.ariaLabel, field.labelText])
}

/** Whether field signals clearly belong to search, promo, payment, address, or message inputs. */
export function isExcludedField(
  field: Pick<FieldSignals, 'type' | 'role'> & FieldIdentity,
): boolean {
  const type = boundSignal(field.type).toLowerCase()
  const role = boundSignal(field.role).toLowerCase()
  if (type === 'search' || role === 'searchbox') return true
  const text = fieldIdentityText(field)
  if (text === '') return false
  const withoutEmailAddress = text.replace(EMAIL_ADDRESS_PHRASE, ' ')
  return USERNAME_NEGATIVE.test(withoutEmailAddress)
}

/** Whether field identity carries a negative code cue (ZIP, promo, CVV, country/area code, etc.). */
export function hasCodeNegativeSignal(field: FieldIdentity): boolean {
  const text = fieldIdentityText(field)
  return text !== '' && CODE_NEGATIVE.test(text)
}

/** Whether enclosing heading/submit cues indicate a newsletter, contact, or purchase form. */
export function isNewsletterOrNonLoginForm(
  page: PageLoginSignals,
  field: Pick<FieldSignals, 'hasVisiblePasswordSibling' | 'hasHiddenPasswordInForm'>,
): boolean {
  if (field.hasVisiblePasswordSibling || field.hasHiddenPasswordInForm) return false
  const submitText = normalizeSignal(page.submitText)
  if (
    submitText !== '' &&
    NON_LOGIN_SUBMIT_PATTERN.test(submitText) &&
    !LOGIN_CONTEXT_PATTERN.test(submitText)
  ) {
    return true
  }
  const headingText = normalizeSignal(page.headingText)
  if (
    headingText !== '' &&
    NEWSLETTER_PATTERN.test(headingText) &&
    !LOGIN_CONTEXT_PATTERN.test(submitText) &&
    !LOGIN_CONTEXT_PATTERN.test(headingText)
  ) {
    return true
  }
  return false
}

/** Whether page/form cues indicate a checkout flow without an explicit sign-in form signal. */
export function isCheckoutContext(
  page: PageLoginSignals,
  field: Pick<FieldSignals, 'hasVisiblePasswordSibling' | 'hasHiddenPasswordInForm'>,
): boolean {
  if (field.hasVisiblePasswordSibling || field.hasHiddenPasswordInForm) return false
  const pageText = joinNormalized([page.pathname, page.title, page.headingText, page.submitText])
  if (!CHECKOUT_CONTEXT_PATTERN.test(pageText)) return false
  const formText = joinNormalized([page.headingText, page.submitText])
  return !EXPLICIT_LOGIN_FORM_PATTERN.test(formText)
}

/** Whether page metadata, form wording, or a hidden password input indicates a sign-in flow. */
export function isLoginContext(page: PageLoginSignals, hasHiddenPasswordInForm = false): boolean {
  if (hasHiddenPasswordInForm) return true
  const hostTokens = boundSignal(page.hostname)
    .toLowerCase()
    .split(/[._-]+/)
  if (hostTokens.some((token) => LOGIN_HOST_TOKEN.test(token))) return true
  const contextText = joinNormalized([page.pathname, page.title, page.headingText, page.submitText])
  return LOGIN_CONTEXT_PATTERN.test(contextText)
}

/** Whether an input carries positive username/email/account signals without negative exclusions. */
export function mayBeUsername(field: FieldSignals): boolean {
  if (field.disabled || field.readOnly || field.maxLength === 1) return false
  const type = boundSignal(field.type).toLowerCase()
  const role = boundSignal(field.role).toLowerCase()
  if (type === 'search' || role === 'searchbox') return false
  if (type === 'password' || field.isKnownPassword) return false
  if (!TEXT_TYPES.has(type)) return false
  if (isNonLoginAutocomplete(field.autocomplete)) return false
  if (hasAutocompleteToken(field.autocomplete, 'one-time-code')) return false
  if (hasAutocompleteToken(field.autocomplete, 'username')) return true
  if (isExcludedField(field)) return false
  const inputMode = boundSignal(field.inputMode).toLowerCase()
  if (type === 'email' || inputMode === 'email') return true
  const text = joinNormalized([
    field.autocomplete,
    field.name,
    field.id,
    field.placeholder,
    field.ariaLabel,
    field.labelText,
  ])
  return USERNAME_KEYWORD.test(text)
}

function isPhoneUsername(field: FieldSignals, page: PageLoginSignals): boolean {
  if (field.maxLength > 0 && field.maxLength < 4) return false
  const type = boundSignal(field.type).toLowerCase()
  const inputMode = boundSignal(field.inputMode).toLowerCase()
  const text = fieldIdentityText(field)
  const looksPhone =
    type === 'tel' ||
    inputMode === 'tel' ||
    hasAutocompleteToken(field.autocomplete, 'tel') ||
    hasAutocompleteToken(field.autocomplete, 'tel-national') ||
    PHONE_USERNAME_KEYWORD.test(text)
  if (!looksPhone) return false
  return isLoginContext(page, field.hasHiddenPasswordInForm)
}

/** Whether an input asks for a 2FA/OTP/verification code (single input or segmented boxes). */
export function isCodeField(field: FieldSignals, page: PageLoginSignals): boolean {
  if (field.disabled || field.readOnly) return false
  const type = boundSignal(field.type).toLowerCase()
  const role = boundSignal(field.role).toLowerCase()
  if (type === 'search' || role === 'searchbox') return false
  if (isNonLoginAutocomplete(field.autocomplete)) return false
  if (hasAutocompleteToken(field.autocomplete, 'one-time-code')) return true
  if (hasAutocompleteToken(field.autocomplete, 'username')) return false
  if (type === 'password' || field.isKnownPassword || !TEXT_TYPES.has(type)) return false
  if (type === 'email') return false
  const text = fieldIdentityText(field)
  if (CODE_NEGATIVE.test(text)) return false
  if (CODE_KEYWORD.test(text)) return true
  if (field.maxLength === 1 && field.segmentedOtpCount >= 6 && field.segmentedOtpCount <= 8) {
    const pageText = joinNormalized([page.pathname, page.title, page.headingText, page.submitText])
    if (CHECKOUT_CONTEXT_PATTERN.test(pageText)) return false
    return OTP_CONTEXT_PATTERN.test(pageText)
  }
  return false
}

/** Whether a standalone field (without a visible password beside it) asks who is signing in. */
export function asksUsername(field: FieldSignals, page: PageLoginSignals): boolean {
  if (field.disabled || field.readOnly || field.maxLength === 1) return false
  const type = boundSignal(field.type).toLowerCase()
  const role = boundSignal(field.role).toLowerCase()
  if (type === 'search' || role === 'searchbox') return false
  if (type === 'password' || field.isKnownPassword) return false
  if (!TEXT_TYPES.has(type)) return false
  if (isNonLoginAutocomplete(field.autocomplete)) return false
  if (hasAutocompleteToken(field.autocomplete, 'one-time-code')) return false
  if (hasAutocompleteToken(field.autocomplete, 'username')) return true
  if (isExcludedField(field)) return false
  if (isNewsletterOrNonLoginForm(page, field)) return false
  if (isCheckoutContext(page, field)) return false
  if (mayBeUsername(field)) return isLoginContext(page, field.hasHiddenPasswordInForm)
  return isPhoneUsername(field, page)
}

/** Classifies an input for saved-account autofill, or returns null when it is not for signing in. */
export function classifyField(field: FieldSignals, page: PageLoginSignals): FieldKind | null {
  if (field.disabled || field.readOnly) return null
  const type = boundSignal(field.type).toLowerCase()
  const role = boundSignal(field.role).toLowerCase()
  if (type === 'search' || role === 'searchbox') return null
  if (isNonLoginAutocomplete(field.autocomplete)) return null

  const isPasswordField = type === 'password' || field.isKnownPassword
  if (isPasswordField) {
    if (hasAutocompleteToken(field.autocomplete, 'one-time-code')) return 'code'
    if (hasAutocompleteToken(field.autocomplete, 'new-password')) return null
    return field.isFirstVisiblePassword ? 'password' : null
  }

  if (!TEXT_TYPES.has(type)) return null
  if (hasAutocompleteToken(field.autocomplete, 'one-time-code')) return 'code'
  if (hasAutocompleteToken(field.autocomplete, 'username')) return 'username'
  if (isCodeField(field, page)) return 'code'
  if (field.hasVisiblePasswordSibling) {
    return field.isUsernameBeforePassword ? 'username' : null
  }
  return asksUsername(field, page) ? 'username' : null
}

const FILTER_OPACITY_PATTERN =
  /\bopacity\(\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)(%?)\s*\)/gi

/** Product of all CSS `opacity(...)` filter functions in a computed `filter` value, in `[0, 1]`. */
export function parseFilterOpacity(filter: string): number {
  const trimmed = filter.trim()
  if (trimmed === '' || trimmed === 'none') return 1
  let factor = 1
  for (const match of trimmed.matchAll(FILTER_OPACITY_PATTERN)) {
    const value = Number.parseFloat(match[1] ?? '')
    if (!Number.isFinite(value)) continue
    const scaled = match[2] === '%' ? value / 100 : value
    factor *= Math.min(1, Math.max(0, scaled))
  }
  return factor
}
