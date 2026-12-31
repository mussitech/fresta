import { isLocalHost, isWebOrigin } from '../../shared/address.ts'
import { normalizeAdBlockHost } from '../../shared/settings.ts'
import { isSameSite, matchesAdHost } from '../ad-block.ts'

const CAPTCHA_HOSTS: readonly string[] = [
  'hcaptcha.com',
  'challenges.cloudflare.com',
  'arkoselabs.com',
  'funcaptcha.com',
  'geetest.com',
  'captcha-delivery.com',
  'captcha.awswaf.com',
]

const RECAPTCHA_HOSTS: readonly string[] = ['google.com', 'recaptcha.net']
const RECAPTCHA_PATH = /^\/recaptcha(\/|$)/i
const CLOUDFLARE_CHALLENGE_PATH = /^\/cdn-cgi\/challenge-platform(\/|$)/i

const INTERNAL_BLOCKED_SCHEMES: ReadonlySet<string> = new Set([
  'chrome:',
  'chrome-untrusted:',
  'devtools:',
  'fresta:',
  'file:',
  'chrome-extension:',
  'view-source:',
])

export interface FramePolicyInput {
  url?: string
  origin?: string
  ownerSrc?: string
  ownerSandboxed?: boolean
  parentOrigin?: string
  parentAllowed?: boolean
  adBlockEnabled?: boolean
  isHostAllowed?: (host: string) => boolean
}

export type FramePolicy =
  | { action: 'captcha' }
  | { action: 'skip'; reason: 'non-web' | 'ad' | 'parent-blocked' }
  | { action: 'allow'; display: string; effectiveOrigin: string }

function parseUrl(raw?: string): URL | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed === '' || !URL.canParse(trimmed)) return null
  try {
    return new URL(trimmed)
  } catch {
    return null
  }
}

function normalizedHostname(parsed: URL): string {
  const lower = parsed.hostname.toLowerCase()
  return lower.endsWith('.') ? lower.slice(0, -1) : lower
}

function hostMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`)
}

function decodedPathname(parsed: URL): string {
  try {
    return decodeURIComponent(parsed.pathname)
  } catch {
    return parsed.pathname
  }
}

/** Normalizes CDP opaque origins (`""`, `"://"`, `"null"`, non-http(s)) to `'null'`. */
export function normalizeOrigin(origin?: string): string {
  if (typeof origin !== 'string') return 'null'
  const trimmed = origin.trim()
  if (!isWebOrigin(trimmed)) return 'null'
  const parsed = parseUrl(trimmed)
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return 'null'
  return isWebOrigin(parsed.origin) ? parsed.origin : 'null'
}

/** Whether `url` uses a browser-internal or local scheme that must never receive injected scripts. */
export function isInternalNonWebUrl(url?: string): boolean {
  const parsed = parseUrl(url)
  return parsed !== null && INTERNAL_BLOCKED_SCHEMES.has(parsed.protocol.toLowerCase())
}

/** Whether `url` points at a known CAPTCHA / anti-bot challenge endpoint. */
export function isCaptchaUrl(url?: string): boolean {
  const parsed = parseUrl(url)
  if (!parsed) return false
  const protocol = parsed.protocol.toLowerCase()
  if (protocol === 'blob:') {
    return isCaptchaUrl(parsed.href.slice('blob:'.length))
  }
  if (protocol !== 'http:' && protocol !== 'https:') return false
  const host = normalizedHostname(parsed)
  if (host === '') return false
  if (CAPTCHA_HOSTS.some((domain) => hostMatches(host, domain))) return true

  const rawPath = parsed.pathname.replace(/\/{2,}/g, '/')
  const decPath = decodedPathname(parsed).replace(/\/{2,}/g, '/')
  if (RECAPTCHA_HOSTS.some((domain) => hostMatches(host, domain))) {
    return RECAPTCHA_PATH.test(rawPath) || RECAPTCHA_PATH.test(decPath)
  }
  if (hostMatches(host, 'cloudflare.com')) {
    return CLOUDFLARE_CHALLENGE_PATH.test(rawPath) || CLOUDFLARE_CHALLENGE_PATH.test(decPath)
  }
  return false
}

function isBlankOrSrcdoc(rawUrl: string): 'about:srcdoc' | 'about:blank' | null {
  const lower = rawUrl.toLowerCase()
  if (lower === 'about:srcdoc') return 'about:srcdoc'
  if (
    lower === '' ||
    lower === 'about:blank' ||
    lower.startsWith('about:blank?') ||
    lower.startsWith('about:blank#')
  ) {
    return 'about:blank'
  }
  return null
}

function isSkippedAdFrame(
  frameHost: string,
  {
    isSubframe,
    parentOrigin,
    adBlockEnabled = true,
    isHostAllowed,
  }: {
    isSubframe: boolean
    parentOrigin: string
    adBlockEnabled?: boolean
    isHostAllowed?: (host: string) => boolean
  },
): boolean {
  if (!isSubframe || !adBlockEnabled) return false
  if (frameHost === '' || isLocalHost(frameHost)) return false

  const parentParsed = isWebOrigin(parentOrigin) ? parseUrl(parentOrigin) : null
  const parentHost = parentParsed ? normalizedHostname(parentParsed) : ''
  if (parentHost !== '') {
    if (isLocalHost(parentHost)) return false
    if (isSameSite(frameHost, parentHost)) return false
    const normalizedParent = normalizeAdBlockHost(parentHost)
    if (normalizedParent !== '' && isHostAllowed?.(normalizedParent) === true) return false
  }
  const normalizedFrame = normalizeAdBlockHost(frameHost)
  if (normalizedFrame !== '' && isHostAllowed?.(normalizedFrame) === true) return false
  return matchesAdHost(frameHost)
}

/**
 * Classifies a frame before any isolated world creation or read traversal.
 * Fail-closed on non-web schemes, descendants of blocked frames, and CAPTCHA endpoints.
 */
export function classifyFrame(input: FramePolicyInput): FramePolicy {
  if (input.parentAllowed === false) {
    return { action: 'skip', reason: 'parent-blocked' }
  }
  if (isCaptchaUrl(input.url) || isCaptchaUrl(input.ownerSrc)) {
    return { action: 'captcha' }
  }

  const normOrigin = normalizeOrigin(input.origin)
  const normParent = normalizeOrigin(input.parentOrigin)
  const isSubframe = input.parentOrigin !== undefined || input.parentAllowed !== undefined

  // Allow minimal test fixtures that omit `url` while supplying a valid web `securityOrigin`.
  const effectiveUrl =
    input.url === undefined && isWebOrigin(normOrigin) ? normOrigin : (input.url ?? '').trim()

  const blankKind = isBlankOrSrcdoc(effectiveUrl)
  if (blankKind !== null) {
    if (
      blankKind === 'about:blank' &&
      input.ownerSrc !== undefined &&
      input.ownerSrc.trim() !== ''
    ) {
      const ownerParsed = parseUrl(input.ownerSrc)
      if (!ownerParsed) {
        return { action: 'skip', reason: 'non-web' }
      }
      const ownerProto = ownerParsed.protocol.toLowerCase()
      const isWebBlobOwner =
        ownerProto === 'blob:' &&
        (() => {
          const inner = parseUrl(ownerParsed.href.slice('blob:'.length))
          return (
            inner !== null &&
            (inner.protocol === 'http:' || inner.protocol === 'https:') &&
            isWebOrigin(inner.origin)
          )
        })()
      const isBlankOwner = isBlankOrSrcdoc(ownerParsed.href) !== null
      if (ownerProto !== 'http:' && ownerProto !== 'https:' && !isBlankOwner && !isWebBlobOwner) {
        return { action: 'skip', reason: 'non-web' }
      }
    }
    if (input.ownerSandboxed === true) {
      return { action: 'skip', reason: 'non-web' }
    }
    if (!isSubframe) {
      if (isWebOrigin(normOrigin)) {
        return { action: 'allow', display: blankKind, effectiveOrigin: normOrigin }
      }
      return { action: 'skip', reason: 'non-web' }
    }
    if (isWebOrigin(normOrigin)) {
      return { action: 'allow', display: blankKind, effectiveOrigin: normOrigin }
    }
    if (isWebOrigin(normParent)) {
      return { action: 'allow', display: blankKind, effectiveOrigin: normParent }
    }
    return { action: 'skip', reason: 'non-web' }
  }

  const parsed = parseUrl(effectiveUrl)
  if (!parsed) return { action: 'skip', reason: 'non-web' }

  const protocol = parsed.protocol.toLowerCase()
  if (protocol === 'blob:') {
    const inner = parseUrl(effectiveUrl.slice('blob:'.length))
    if (
      !inner ||
      (inner.protocol !== 'http:' && inner.protocol !== 'https:') ||
      !isWebOrigin(inner.origin)
    ) {
      return { action: 'skip', reason: 'non-web' }
    }
    if (isCaptchaUrl(inner.href)) return { action: 'captcha' }
    const innerHost = normalizedHostname(inner)
    if (
      isSkippedAdFrame(innerHost, {
        isSubframe,
        parentOrigin: normParent,
        adBlockEnabled: input.adBlockEnabled,
        isHostAllowed: input.isHostAllowed,
      })
    ) {
      return { action: 'skip', reason: 'ad' }
    }
    if (input.ownerSandboxed === true || normOrigin === 'null') {
      return { action: 'allow', display: `sandboxed ${inner.origin}`, effectiveOrigin: 'null' }
    }
    return { action: 'allow', display: `blob:${inner.origin}`, effectiveOrigin: normOrigin }
  }

  if (protocol !== 'http:' && protocol !== 'https:') {
    return { action: 'skip', reason: 'non-web' }
  }
  if (!isWebOrigin(parsed.origin)) {
    return { action: 'skip', reason: 'non-web' }
  }

  const frameHost = normalizedHostname(parsed)
  if (
    isSkippedAdFrame(frameHost, {
      isSubframe,
      parentOrigin: normParent,
      adBlockEnabled: input.adBlockEnabled,
      isHostAllowed: input.isHostAllowed,
    })
  ) {
    return { action: 'skip', reason: 'ad' }
  }

  if (input.ownerSandboxed === true || normOrigin === 'null') {
    return {
      action: 'allow',
      display: `sandboxed ${parsed.origin}`,
      effectiveOrigin: 'null',
    }
  }

  return {
    action: 'allow',
    display: parsed.origin,
    effectiveOrigin: normOrigin,
  }
}
