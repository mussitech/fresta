import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  asksUsername,
  boundSignal,
  classifyField,
  hasAutocompleteToken,
  isCodeField,
  isLoginContext,
  MAX_SIGNAL_LENGTH,
  mayBeUsername,
  parseFilterOpacity,
  type FieldSignals,
  type PageLoginSignals,
} from '../src/shared/login-fields.ts'

function fieldOf(overrides: Partial<FieldSignals> = {}): FieldSignals {
  return {
    type: 'text',
    autocomplete: '',
    name: '',
    id: '',
    placeholder: '',
    ariaLabel: '',
    labelText: '',
    inputMode: '',
    role: '',
    maxLength: -1,
    disabled: false,
    readOnly: false,
    isKnownPassword: false,
    hasVisiblePasswordSibling: false,
    isFirstVisiblePassword: false,
    isUsernameBeforePassword: false,
    hasHiddenPasswordInForm: false,
    segmentedOtpCount: 0,
    ...overrides,
  }
}

function pageOf(overrides: Partial<PageLoginSignals> = {}): PageLoginSignals {
  return {
    hostname: 'example.com',
    pathname: '/',
    title: 'Example',
    headingText: '',
    submitText: '',
    ...overrides,
  }
}

void test('2-step IdP and WebAuthn sign-in fields classify as username', () => {
  // Apple Developer (idmsa.apple.com) — opaque autocomplete="off", hidden password in form
  const appleField = fieldOf({
    autocomplete: 'off',
    id: 'account_name_text_field',
    labelText: 'Email or Phone Number',
    hasHiddenPasswordInForm: true,
  })
  const applePage = pageOf({
    hostname: 'idmsa.apple.com',
    pathname: '/appleauth/auth/authorize/signin',
    title: 'Sign in to Apple Account',
    headingText: 'Sign in with Apple Account',
    submitText: 'Continue',
  })
  assert.equal(classifyField(appleField, applePage), 'username')
  assert.equal(asksUsername(appleField, applePage), true)
  assert.equal(
    classifyField({ ...appleField, hasHiddenPasswordInForm: false }, applePage),
    'username',
  )

  // Google (accounts.google.com) & Microsoft (login.microsoftonline.com)
  assert.equal(
    classifyField(
      fieldOf({ type: 'email', id: 'identifierId', name: 'identifier', autocomplete: 'off' }),
      pageOf({
        hostname: 'accounts.google.com',
        pathname: '/v3/signin/identifier',
        submitText: 'Next',
      }),
    ),
    'username',
  )
  assert.equal(
    classifyField(
      fieldOf({ name: 'loginfmt', id: 'i0116', placeholder: 'Email, phone, or Skype' }),
      pageOf({ hostname: 'login.microsoftonline.com', pathname: '/common/oauth2/v2.0/authorize' }),
    ),
    'username',
  )

  // Passkey / WebAuthn token works even without login path cues
  assert.equal(hasAutocompleteToken('username webauthn', 'username'), true)
  assert.equal(classifyField(fieldOf({ autocomplete: 'username webauthn' }), pageOf()), 'username')
})

void test('EN, PT, and ES sign-in forms normalize diacritics and allow email-address phrasing', () => {
  assert.equal(
    classifyField(
      fieldOf({ id: ':r1:', labelText: 'E-mail ou usuário', autocomplete: 'off' }),
      pageOf({ headingText: 'Entrar na sua conta', submitText: 'Continuar' }),
    ),
    'username',
  )
  assert.equal(
    classifyField(
      fieldOf({ labelText: 'Correo electrónico', placeholder: 'Dirección de correo' }),
      pageOf({ pathname: '/acceso', headingText: 'Iniciar sesión', submitText: 'Iniciar sesión' }),
    ),
    'username',
  )
  assert.equal(
    classifyField(
      fieldOf({ labelText: 'Endereço de e-mail' }),
      pageOf({ pathname: '/entrar', submitText: 'Entrar' }),
    ),
    'username',
  )
  assert.equal(
    classifyField(
      fieldOf({ type: 'tel', labelText: 'Telefone' }),
      pageOf({ pathname: '/entrar', headingText: 'Entrar na sua conta', submitText: 'Continuar' }),
    ),
    'username',
  )
})

void test('password classification, sibling pairing, and non-login password (CVV) rejection', () => {
  const page = pageOf({ pathname: '/app' })

  assert.equal(
    classifyField(
      fieldOf({ type: 'password', isFirstVisiblePassword: true, hasVisiblePasswordSibling: true }),
      page,
    ),
    'password',
  )
  assert.equal(
    classifyField(
      fieldOf({
        isKnownPassword: true,
        isFirstVisiblePassword: true,
        hasVisiblePasswordSibling: true,
      }),
      page,
    ),
    'password',
  )
  // new-password, confirm-password, and CVV password inputs must never classify as password
  assert.equal(
    classifyField(
      fieldOf({
        type: 'password',
        autocomplete: 'new-password',
        isFirstVisiblePassword: true,
        hasVisiblePasswordSibling: true,
      }),
      page,
    ),
    null,
  )
  assert.equal(
    classifyField(
      fieldOf({ type: 'password', isFirstVisiblePassword: false, hasVisiblePasswordSibling: true }),
      page,
    ),
    null,
  )
  assert.equal(
    classifyField(
      fieldOf({
        type: 'password',
        autocomplete: 'cc-csc',
        isFirstVisiblePassword: true,
        hasVisiblePasswordSibling: true,
      }),
      page,
    ),
    null,
  )
  // Paired username before password classifies as username; non-paired and non-login autocomplete do not
  assert.equal(
    classifyField(
      fieldOf({ id: ':r9:', hasVisiblePasswordSibling: true, isUsernameBeforePassword: true }),
      page,
    ),
    'username',
  )
  assert.equal(
    classifyField(
      fieldOf({
        autocomplete: 'given-name',
        hasVisiblePasswordSibling: true,
        isUsernameBeforePassword: true,
      }),
      page,
    ),
    null,
  )
  assert.equal(
    classifyField(
      fieldOf({
        name: 'company',
        hasVisiblePasswordSibling: true,
        isUsernameBeforePassword: false,
      }),
      page,
    ),
    null,
  )
})

void test('OTP / 2FA precision, username priority over code, PT/ES codes, and segmented boxes', () => {
  const otpPage = pageOf({
    pathname: '/2fa',
    headingText: 'Two-factor authentication',
    submitText: 'Verify',
  })
  const ptGenericPage = pageOf({
    pathname: '/consulta',
    title: 'Consultar reserva',
    headingText: 'Acompanhe sua reserva',
    submitText: 'Buscar',
  })

  // Explicit autocomplete="username" wins even when the label mentions "Código do usuário"
  assert.equal(
    classifyField(fieldOf({ autocomplete: 'username', ariaLabel: 'Código do usuário' }), otpPage),
    'username',
  )

  // one-time-code must never be captured as a username even when label mentions "Account"
  const accountOtp = fieldOf({
    autocomplete: 'one-time-code',
    ariaLabel: 'Account verification code',
  })
  assert.equal(mayBeUsername(accountOtp), false)
  assert.equal(asksUsername(accountOtp, otpPage), false)
  assert.equal(mayBeUsername(fieldOf({ autocomplete: 'username one-time-code' })), false)
  assert.equal(asksUsername(fieldOf({ autocomplete: 'username one-time-code' }), otpPage), false)
  assert.equal(isCodeField(fieldOf({ autocomplete: 'username one-time-code' }), otpPage), true)
  assert.equal(classifyField(fieldOf({ autocomplete: 'username one-time-code' }), otpPage), 'code')

  // Explicit one-time-code and qualified EN/PT/ES verification codes classify as 'code'
  for (const field of [
    fieldOf({ autocomplete: 'one-time-code' }),
    fieldOf({ type: 'password', autocomplete: 'one-time-code', isFirstVisiblePassword: true }),
    fieldOf({ name: 'totp' }),
    fieldOf({ labelText: 'Verification code' }),
    fieldOf({ labelText: 'Código de verificação' }),
    fieldOf({ labelText: 'Código de verificación' }),
    fieldOf({ labelText: 'Código de segurança' }),
  ]) {
    assert.equal(classifyField(field, otpPage), 'code')
  }

  // Unqualified PT/ES "codigo" fields and accented "Código de área" must never trigger 2FA
  assert.equal(classifyField(fieldOf({ name: 'codigo_cliente' }), ptGenericPage), null)
  assert.equal(classifyField(fieldOf({ name: 'codigo_reserva' }), ptGenericPage), null)
  assert.equal(classifyField(fieldOf({ name: 'codigo_agencia' }), ptGenericPage), null)
  assert.equal(classifyField(fieldOf({ id: ':r3:', labelText: 'Código de área' }), otpPage), null)
  assert.notEqual(
    classifyField(fieldOf({ name: 'zip_code', labelText: 'ZIP code' }), otpPage),
    'code',
  )
  assert.notEqual(
    classifyField(
      fieldOf({ type: 'email', name: 'verification_email', placeholder: 'Email for verification' }),
      otpPage,
    ),
    'code',
  )

  // Segmented OTP boxes: 6-8 in OTP context -> 'code'; 4 boxes or non-OTP /account/settings -> null
  assert.equal(
    classifyField(
      fieldOf({ type: 'text', inputMode: 'numeric', maxLength: 1, segmentedOtpCount: 6 }),
      otpPage,
    ),
    'code',
  )
  assert.equal(
    classifyField(fieldOf({ type: 'number', maxLength: 1, segmentedOtpCount: 8 }), otpPage),
    'code',
  )
  assert.equal(
    classifyField(fieldOf({ type: 'tel', maxLength: 1, segmentedOtpCount: 4 }), otpPage),
    null,
  )
  assert.equal(
    classifyField(fieldOf({ type: 'text', maxLength: 1, segmentedOtpCount: 9 }), otpPage),
    null,
  )
  assert.equal(
    classifyField(
      fieldOf({ type: 'text', maxLength: 1, segmentedOtpCount: 6 }),
      pageOf({ pathname: '/account/settings', title: 'Account Settings', headingText: 'Settings' }),
    ),
    null,
  )
})

void test('anti-false-positive exclusions reject search, newsletter, checkout, comments, and locked fields', () => {
  const loginPage = pageOf({
    hostname: 'app.example.com',
    pathname: '/login',
    title: 'Sign in',
    headingText: 'Sign in',
    submitText: 'Sign in',
  })

  // Search inputs are rejected even on /login or beside a password
  assert.equal(
    classifyField(
      fieldOf({ type: 'search', isUsernameBeforePassword: true, hasVisiblePasswordSibling: true }),
      loginPage,
    ),
    null,
  )
  assert.equal(
    classifyField(fieldOf({ role: 'searchbox', autocomplete: 'username' }), loginPage),
    null,
  )
  assert.equal(mayBeUsername(fieldOf({ name: 'search_user', placeholder: 'Search user' })), false)

  // Footer newsletter with "Newsletter" heading and "Join" / PT "Inscrever-se" / "Cadastrar" on /login
  assert.equal(
    classifyField(
      fieldOf({ type: 'email', name: 'email' }),
      pageOf({ pathname: '/login', headingText: 'Newsletter', submitText: 'Join' }),
    ),
    null,
  )
  assert.equal(
    classifyField(
      fieldOf({ type: 'email', name: 'email' }),
      pageOf({ pathname: '/login', headingText: 'Boletim semanal', submitText: 'Cadastrar' }),
    ),
    null,
  )

  // Checkout /account/checkout email with neutral "Continue" and non-login autocomplete tokens
  const accountCheckout = pageOf({
    hostname: 'shop.example.com',
    pathname: '/account/checkout',
    title: 'Checkout',
    headingText: 'Contact information',
    submitText: 'Continue',
  })
  assert.equal(
    classifyField(fieldOf({ type: 'email', name: 'email', placeholder: 'Email' }), accountCheckout),
    null,
  )
  assert.equal(
    classifyField(fieldOf({ type: 'tel', name: 'phone', labelText: 'Phone' }), accountCheckout),
    null,
  )
  assert.equal(
    classifyField(fieldOf({ autocomplete: 'postal-code', name: 'postal_code' }), accountCheckout),
    null,
  )

  // Support/comment form, disabled/readOnly fields, and word-boundary safety ("author" != "auth")
  assert.equal(
    classifyField(
      fieldOf({ type: 'email', name: 'email' }),
      pageOf({ pathname: '/', headingText: 'Contact support', submitText: 'Send message' }),
    ),
    null,
  )
  assert.equal(
    classifyField(fieldOf({ type: 'email', autocomplete: 'username', disabled: true }), loginPage),
    null,
  )
  assert.equal(
    classifyField(fieldOf({ autocomplete: 'one-time-code', readOnly: true }), loginPage),
    null,
  )
  assert.equal(isLoginContext(pageOf({ pathname: '/author/alice', title: 'Author bio' })), false)
})

void test('adversarial 100KB DOM signals truncate deterministically and never false-positive', () => {
  const huge = `${'one-'.repeat(25_000)}!`
  const hugeSpaces = `${' '.repeat(100_000)}email`
  const hugeAlpha = `${'a'.repeat(100_000)}@`

  assert.equal(boundSignal(huge).length, MAX_SIGNAL_LENGTH)
  assert.equal(boundSignal(hugeSpaces), '')

  const result = classifyField(
    fieldOf({
      name: hugeAlpha,
      id: huge,
      placeholder: huge,
      ariaLabel: hugeSpaces,
      labelText: hugeAlpha,
      autocomplete: hugeSpaces,
    }),
    pageOf({
      hostname: hugeAlpha,
      pathname: `/${huge}`,
      title: huge,
      headingText: hugeAlpha,
      submitText: huge,
    }),
  )
  assert.equal(result, null)
})

void test('CSS filter opacity helper parses stacked opacity() functions', () => {
  assert.equal(parseFilterOpacity('none'), 1)
  assert.equal(parseFilterOpacity('blur(2px)'), 1)
  assert.equal(parseFilterOpacity('opacity(0)'), 0)
  assert.equal(parseFilterOpacity('blur(2px) opacity(3%)'), 0.03)
  assert.ok(Math.abs(parseFilterOpacity('opacity(0.2) opacity(0.2)') - 0.04) < 1e-9)
  assert.equal(parseFilterOpacity('opacity(80%)'), 0.8)
})
