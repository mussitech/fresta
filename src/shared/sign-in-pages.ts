/**
 * Which addresses are steps of signing in, judged by whole path segments and query names: nobody goes
 * back to them, and the ones with a one-time token only work once.
 */

/** A segment that names a step of signing in, without its extension, "-" and "_". */
const STEP = new Set([
  'signin',
  'signon',
  'signout',
  'login',
  'logon',
  'logout',
  'logoff',
  'wplogin',
  'servicelogin',
  'accountchooser',
  'oauth2',
  'authorize',
  'authenticate',
  'saml',
  'saml2',
  '2fa',
  'mfa',
  'totp',
  'twofactor',
  'twostep',
  'twostepverification',
  'onetimecode',
  'verifycode',
  'verifyotp',
])

/** Words that also name other things: a step only when nothing follows them. */
const STEP_AT_THE_END = new Set(['auth', 'oauth', 'sso', 'otp', 'challenge', 'callback'])

/**
 * What may come before a step: `/users/sign_in`, `/v3/signin`, `/en/login`. After any other word it
 * names something else, as in `/blog/login-design` or the repository `/acme/signin`.
 */
const BEFORE_A_STEP = new Set([
  'user',
  'users',
  'account',
  'accounts',
  'session',
  'sessions',
  'identity',
  'idp',
  'common',
  'public',
  'secure',
  'web',
  'api',
  'app',
  'cas',
  'flow',
  'member',
  'members',
  'customer',
  'admin',
])

/** Versions, languages, a tenant id and a few short prefixes: `v2.0`, `pt-br`, `o`, `uas`. */
const PREFIX =
  /^([oui]|uas|v\d+(\.\d+)?|[a-z]{2}(-[a-z]{2})?|[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12})$/

/** Keycloak puts the name of the realm, which can be any word, before its steps. */
const REALM_STEP = /\/realms\/[^/]+\/login-actions(\/|$)/

/** A link to choose a new password, with its one-time token as a segment. */
const RESET_LINK = /\/password\/reset\/(?=[^/]*\d)[^/]{16}/i

/** Names that only the request or the answer of a sign-in carries. */
const SIGN_IN_NAMES = [
  'access_token',
  'id_token',
  'refresh_token',
  'oauth_token',
  'oauth_verifier',
  'oobcode',
  'otp',
  'redirect_uri',
  'response_type',
  'samlrequest',
  'samlresponse',
]
/** Names that a page may use for something else: a token only when the value is long. */
const TOKEN_NAMES = [
  'token',
  'token_hash',
  'auth_token',
  'login_token',
  'magic_token',
  'reset_token',
  'reset_password_token',
  'confirmation_token',
  'invitation_token',
  'unlock_token',
]
const LONG = 16
/** Part of each of those names: most queries have none, and parsing 10,000 of them is too slow. */
const MAY_NAME_ONE = /token|code|otp|redirect_uri|response_type|saml|oauth/i

function hasToken(text: string): boolean {
  if (!MAY_NAME_ONE.test(text)) return false
  const values = new Map(
    [...new URLSearchParams(text)].map(([name, value]) => [name.toLowerCase(), value]),
  )
  const isLong = (name: string): boolean => (values.get(name)?.length ?? 0) >= LONG
  return (
    SIGN_IN_NAMES.some((name) => values.has(name)) ||
    TOKEN_NAMES.some(isLong) ||
    (values.has('state') && isLong('code'))
  )
}

function isStepPath(path: string): boolean {
  const lower = path.toLowerCase()
  if (REALM_STEP.test(lower)) return true
  let isAtTheEnd = false
  for (const part of lower.split('/')) {
    if (part === '') continue
    const name = part.replace(/\.(html?|php|aspx?|jsp|do|srf)$/, '').replace(/[-_]/g, '')
    if (STEP.has(name)) return true
    isAtTheEnd = STEP_AT_THE_END.has(name)
    if (!isAtTheEnd && !BEFORE_A_STEP.has(name) && !PREFIX.test(part)) return false
  }
  return isAtTheEnd
}

/**
 * `none`: an ordinary page. `plain`: a sign-in page with nothing after its path, which the person may
 * be typing. `passing`: a step in the middle of signing in, or an address with a one-time token.
 */
export function signInStepOf(
  path: string,
  query: string,
  hash: string,
): 'none' | 'plain' | 'passing' {
  // A page that routes after "#" puts its path and its query there too.
  const route = hash.startsWith('/') ? (hash.split('?', 1)[0] ?? '') : ''
  const hashQuery = hash.slice(hash.indexOf('?') + 1)
  if (hasToken(query) || hasToken(hashQuery)) return 'passing'
  if (RESET_LINK.test(path) || RESET_LINK.test(route)) return 'passing'
  const isInRoute = isStepPath(route)
  if (!isInRoute && !isStepPath(path)) return 'none'
  const tail = isInRoute ? hash.slice(route.length) : hash
  return query === '' && tail === '' ? 'plain' : 'passing'
}
