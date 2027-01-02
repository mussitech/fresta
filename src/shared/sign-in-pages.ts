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
  'oauth',
  'oauth2',
  'authorize',
  'authenticate',
  'auth',
  'sso',
  'saml',
  'saml2',
  'callback',
  'challenge',
  '2fa',
  'mfa',
  'otp',
  'totp',
  'twofactor',
  'twostep',
  'twostepverification',
  'onetimecode',
  'verifycode',
  'verifyotp',
])

/**
 * What may come before such a segment: `/users/sign_in`, `/v3/signin`, `/en/login`. After any other
 * word it names something else, as in `/blog/login-design` or the repository `/acme/signin`.
 */
const BEFORE_A_STEP = new Set([
  ...STEP,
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
  'flow',
  'member',
  'members',
  'customer',
  'admin',
])

/** Versions, languages and other short prefixes: `v2.0`, `pt-br`, `o`, `uas`. */
const isPrefix = (segment: string): boolean =>
  /^([a-z]{1,3}|v\d+(\.\d+)?|[a-z]{2}-[a-z]{2})$/.test(segment)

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
const TOKEN_NAMES = ['token', 'auth_token', 'login_token', 'magic_token', 'reset_token']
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
  for (const part of path.toLowerCase().split('/')) {
    if (part === '') continue
    const name = part.replace(/\.(html?|php|aspx?|jsp|do)$/, '').replace(/[-_]/g, '')
    if (STEP.has(name)) return true
    if (!BEFORE_A_STEP.has(name) && !isPrefix(part)) return false
  }
  return false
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
  // A page that routes after "#" puts its query there too.
  const route = hash.slice(hash.indexOf('?') + 1)
  if (hasToken(query) || hasToken(route)) return 'passing'
  if (!isStepPath(path)) return 'none'
  return query === '' && hash === '' ? 'plain' : 'passing'
}
