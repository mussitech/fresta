/**
 * Whether a browser location (pathname, optional search and hash) represents a
 * multi-factor / second-step verification screen rather than an ordinary or settings page.
 *
 * Sent as source text into isolated page worlds, so it must not reference outer bindings.
 */
export function isMfaLocation(pathname: string, search = '', hash = ''): boolean {
  const full = `${pathname}${search}${hash}`
  const hashIndex = full.indexOf('#')
  const beforeHash = hashIndex >= 0 ? full.slice(0, hashIndex) : full
  const rawHash = hashIndex >= 0 ? full.slice(hashIndex + 1) : ''
  const queryIndex = beforeHash.indexOf('?')
  const pathPart = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash
  const queryPart = queryIndex >= 0 ? beforeHash.slice(queryIndex + 1) : ''
  const hashQueryIndex = rawHash.indexOf('?')
  const rawHashPath = hashQueryIndex >= 0 ? rawHash.slice(0, hashQueryIndex) : rawHash
  const hashPath = rawHashPath.startsWith('!/') ? rawHashPath.slice(1) : rawHashPath
  const hashQuery = hashQueryIndex >= 0 ? rawHash.slice(hashQueryIndex + 1) : ''

  const EXCLUDED_PATH =
    /(?:^|\/)(settings|account|profile|preferences|security|account[-_]settings|security[-_]settings)(\/|$)/i
  const MFA_SEGMENT = /(?:^|[/_-])(mfa|2fa|totp|otp|(?:two|second|multi)[-_]?factor)(?:$|[/_-])/i
  const MFA_QUERY_KEY = /^(step|stage|challenge|factor|mode|auth|flow|action|screen|method|type)$/i
  const MFA_FLAG_KEY = /^(mfa|2fa|totp|otp)$/i
  const FALSY_FLAG = /^(|0|false|no|off|none|disabled)$/i

  if (EXCLUDED_PATH.test(pathPart)) return false
  if (hashPath.startsWith('/') && EXCLUDED_PATH.test(hashPath)) return false

  if (MFA_SEGMENT.test(pathPart)) return true
  if (hashPath.startsWith('/') && MFA_SEGMENT.test(hashPath)) return true

  const hasMfaQuery = (raw: string): boolean => {
    if (raw === '') return false
    const params = new URLSearchParams(raw)
    for (const [key, value] of params) {
      if (MFA_QUERY_KEY.test(key) && MFA_SEGMENT.test(value)) return true
      if (MFA_FLAG_KEY.test(key) && !FALSY_FLAG.test(value.trim())) return true
    }
    return false
  }
  return hasMfaQuery(queryPart) || (hashPath.startsWith('/') && hasMfaQuery(hashQuery))
}
