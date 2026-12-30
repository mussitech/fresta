import { isLocalHost } from '../shared/address.ts'
import { MAX_AD_BLOCK_ALLOW, normalizeAdBlockHost, siteHostOf } from '../shared/settings.ts'

/**
 * Curated list of major ad network, ad exchange, and tracker domains.
 * Deliberately excludes tag/SDK hosts such as `googletagmanager.com` and `connect.facebook.net`
 * so site consent banners, login widgets, and checkout flows keep working.
 */
export const AD_DOMAINS: ReadonlySet<string> = new Set([
  // Google ad serving and analytics
  'doubleclick.net',
  '2mdn.net',
  'googlesyndication.com',
  'googleadservices.com',
  'adservice.google.com',
  'google-analytics.com',
  'analytics.google.com',

  // Ad exchanges, SSPs, DSPs, and native ad networks
  'adnxs.com',
  'appnexus.com',
  'amazon-adsystem.com',
  'taboola.com',
  'outbrain.com',
  'criteo.com',
  'criteo.net',
  'pubmatic.com',
  'rubiconproject.com',
  'openx.net',
  'adsrvr.org',
  'casalemedia.com',
  'indexww.com',
  'smartadserver.com',
  'adform.net',
  'advertising.com',
  'adroll.com',
  'bidswitch.net',
  'contextweb.com',
  'demdex.net',
  'dotomi.com',
  'everesttech.net',
  'exelator.com',
  'eyeota.net',
  'flashtalking.com',
  'gumgum.com',
  'id5-sync.com',
  'imrworldwide.com',
  'krxd.net',
  'lijit.com',
  'liadm.com',
  'liveintent.com',
  'mathtag.com',
  'media.net',
  'mediavine.com',
  'mgid.com',
  'onetag-sys.com',
  'revcontent.com',
  'rfihub.com',
  'rlcdn.com',
  'rtbhouse.com',
  'sharethrough.com',
  'simpli.fi',
  'sonobi.com',
  'stackadapt.com',
  'tapad.com',
  'teads.tv',
  'triplelift.com',
  '3lift.com',
  '33across.com',
  'yieldmo.com',
  'adsafeprotected.com',
  'doubleverify.com',
  'serving-sys.com',
  'sizmek.com',

  // Trackers, session replay, and ad pixels
  'scorecardresearch.com',
  'quantserve.com',
  'moatads.com',
  'chartbeat.net',
  'chartbeat.com',
  'hotjar.com',
  'hotjar.io',
  'clarity.ms',
  'fullstory.com',
  'mouseflow.com',
  'crazyegg.com',
  'luckyorange.com',
  'omtrdc.net',
  'bluekai.com',
  'crwdcntrl.net',
  'ads-twitter.com',
  'analytics.tiktok.com',
  'bat.bing.com',
  'tr.snapchat.com',
  'ads.linkedin.com',
])

/** Pathname-only substrings that identify third-party ad-serving endpoints. */
export const AD_PATH_PATTERNS: readonly string[] = [
  '/pagead/',
  '/ads/js/',
  '/adserver/',
  '/doubleclick/',
  '/adservice/',
  '/adsystem/',
  '/gpt/pubads',
  '/ad_banner/',
  '/adbanner/',
  '/sponsored-ads/',
]

/** Subresource types eligible for pathname-based ad blocking (excludes XHR, fetch, CSS, fonts, and mainFrame). */
export const AD_PATH_RESOURCE_TYPES: ReadonlySet<string> = new Set([
  'script',
  'image',
  'subFrame',
  'object',
  'media',
  'other',
])

/** Common two-part public suffixes so `isSameSite` distinguishes sites like `a.co.uk` and `b.co.uk`. */
const TWO_PART_SUFFIXES: ReadonlySet<string> = new Set([
  'ac.jp',
  'ac.uk',
  'co.id',
  'co.il',
  'co.in',
  'co.jp',
  'co.kr',
  'co.nz',
  'co.uk',
  'co.za',
  'com.ar',
  'com.au',
  'com.br',
  'com.cn',
  'com.co',
  'com.eg',
  'com.es',
  'com.hk',
  'com.mx',
  'com.my',
  'com.ng',
  'com.pe',
  'com.ph',
  'com.pl',
  'com.pt',
  'com.sa',
  'com.sg',
  'com.tr',
  'com.tw',
  'com.ua',
  'com.vn',
  'edu.au',
  'edu.br',
  'go.jp',
  'gov.au',
  'gov.br',
  'gov.uk',
  'me.uk',
  'ne.jp',
  'net.au',
  'net.br',
  'net.nz',
  'net.uk',
  'or.jp',
  'or.kr',
  'org.au',
  'org.br',
  'org.nz',
  'org.uk',
])

const MAX_HOST_LENGTH = 253
const IPV4_LITERAL = /^\d{1,3}(\.\d{1,3}){3}$/

function registrableDomain(host: string): string | null {
  if (host === '' || host.startsWith('[') || IPV4_LITERAL.test(host)) return null
  const labels = host.split('.')
  if (labels.length < 2) return null
  const lastTwo = `${labels[labels.length - 2]}.${labels[labels.length - 1]}`
  if (TWO_PART_SUFFIXES.has(lastTwo)) {
    if (labels.length < 3) return null
    return `${labels[labels.length - 3]}.${lastTwo}`
  }
  return lastTwo
}

function isSameSiteNormalized(targetHost: string, siteHost: string): boolean {
  if (targetHost === '' || siteHost === '') return false
  if (targetHost === siteHost) return true
  const targetReg = registrableDomain(targetHost)
  if (targetReg === null) return false
  return targetReg === registrableDomain(siteHost)
}

/**
 * Checks whether `targetHost` and `siteHost` belong to the same site (exact match or shared
 * registrable domain / eTLD+1 across standard TLDs and common two-part public suffixes).
 */
export function isSameSite(targetHost: unknown, siteHost: unknown): boolean {
  const target = normalizeAdBlockHost(targetHost)
  if (target === '') return false
  const site = normalizeAdBlockHost(siteHost)
  if (site === '') return false
  return isSameSiteNormalized(target, site)
}

function matchesNormalizedAdHost(normalized: string): boolean {
  let candidate = normalized
  let dot = candidate.indexOf('.')
  while (dot !== -1) {
    if (AD_DOMAINS.has(candidate)) return true
    candidate = candidate.slice(dot + 1)
    dot = candidate.indexOf('.')
  }
  return false
}

/** Checks whether `hostname` or any parent domain (stopping before bare TLD) is in `AD_DOMAINS`. */
export function matchesAdHost(hostname: string): boolean {
  const normalized = normalizeAdBlockHost(hostname)
  if (normalized === '') return false
  return matchesNormalizedAdHost(normalized)
}

export interface BlockCheck {
  url: string
  resourceType: string
  siteHost: string | null
  enabled: boolean
  allowlist: ReadonlySet<string>
}

/** Decides whether an outgoing subresource request should be blocked. */
export function shouldBlockRequest({
  url,
  resourceType,
  siteHost,
  enabled,
  allowlist,
}: BlockCheck): boolean {
  if (!enabled || resourceType === 'mainFrame' || url === '') return false
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  const rawTarget = parsed.hostname
  const targetHost = rawTarget.endsWith('.') ? rawTarget.slice(0, -1) : rawTarget
  if (
    targetHost === '' ||
    targetHost.endsWith('.') ||
    targetHost.length > MAX_HOST_LENGTH ||
    targetHost.includes('..') ||
    isLocalHost(targetHost)
  ) {
    return false
  }
  let normalizedSite = ''
  if (siteHost !== null && siteHost !== '') {
    if (isLocalHost(siteHost)) return false
    normalizedSite = normalizeAdBlockHost(siteHost)
    if (normalizedSite !== '') {
      if (isLocalHost(normalizedSite)) return false
      if (allowlist.has(normalizedSite)) return false
      if (isSameSiteNormalized(targetHost, normalizedSite)) return false
    }
  }
  if (matchesNormalizedAdHost(targetHost)) return true
  if (normalizedSite === '' || !AD_PATH_RESOURCE_TYPES.has(resourceType)) return false
  let decodedPathname = parsed.pathname
  try {
    decodedPathname = decodeURIComponent(parsed.pathname)
  } catch {
    // Keep raw pathname when percent-encoding is malformed.
  }
  const pathname = decodedPathname.toLowerCase()
  return AD_PATH_PATTERNS.some((pattern) => pathname.includes(pattern))
}

export interface BeforeRequestInput {
  url: string
  resourceType: string
  webContentsId: number | undefined
  /** Top-level frame URL when the requesting frame is still live. */
  topUrl?: string
  /** Current committed URL of the tracked tab, if any. */
  pageUrl?: string
  /** Request initiator origin from Electron's webRequest details. */
  initiatorOrigin?: string
  /** Request referrer from Electron's webRequest details. */
  referrer?: string
  /** Item 8: whether this request targets an origin with a human bad-cert bypass from an agent tab. */
  isAgentCertBlocked: (tabId: number, url: string) => boolean
  /** Item 11: whether ad blocking is globally enabled. */
  adBlockEnabled: boolean
  /** Item 11: active allowlist for this session (private session allowlist or global settings allowlist). */
  adBlockAllowlist: ReadonlySet<string>
}

export type BeforeRequestDecision =
  | { action: 'allow' }
  | { action: 'block-agent-cert'; stageMainFrame: boolean }
  | { action: 'block-ad'; creditTabId: number | null }

/**
 * Pure decision multiplexer for `session.webRequest.onBeforeRequest`.
 * Enforces Item 8 agent bad-certificate blocking strictly before Item 11 ad blocking,
 * skips internal browser probes with no tab or site, and only credits a tab's counter
 * when the blocked request's site matches the tab's currently committed page host.
 */
export function decideBeforeRequest(input: BeforeRequestInput): BeforeRequestDecision {
  const { url, resourceType, webContentsId } = input
  if (webContentsId !== undefined && /^(https|wss):\/\//i.test(url)) {
    if (input.isAgentCertBlocked(webContentsId, url)) {
      return {
        action: 'block-agent-cert',
        stageMainFrame: resourceType === 'mainFrame',
      }
    }
  }
  if (!input.adBlockEnabled || !/^https?:\/\//i.test(url)) {
    return { action: 'allow' }
  }
  const topHost = input.topUrl ? siteHostOf(input.topUrl) : null
  const initiatorHost = input.initiatorOrigin ? siteHostOf(input.initiatorOrigin) : null
  const referrerHost = input.referrer ? siteHostOf(input.referrer) : null
  const pageHost = input.pageUrl ? siteHostOf(input.pageUrl) : null
  const siteHost = topHost ?? initiatorHost ?? referrerHost ?? pageHost

  // Skip internal session probes (e.g., server-time.ts HEAD fetches) that belong to no tab or site.
  if (webContentsId === undefined && siteHost === null) {
    return { action: 'allow' }
  }
  if (
    !shouldBlockRequest({
      url,
      resourceType,
      siteHost,
      enabled: input.adBlockEnabled,
      allowlist: input.adBlockAllowlist,
    })
  ) {
    return { action: 'allow' }
  }
  const creditTabId =
    webContentsId !== undefined && siteHost !== null && pageHost !== null && siteHost === pageHost
      ? webContentsId
      : null
  return { action: 'block-ad', creditTabId }
}

const EMPTY_ALLOWLIST: ReadonlySet<string> = new Set()

/**
 * In-memory, per-session ad-block allowlist used for private tabs.
 * Scoped to one `Session`, cleared when the session ends, never written to disk,
 * and bounded with FIFO eviction of the oldest entries.
 */
export class SessionAllowlist {
  readonly #hosts = new WeakMap<object, Set<string>>()
  readonly #maxPerSession: number

  constructor(maxPerSession = MAX_AD_BLOCK_ALLOW) {
    this.#maxPerSession = Math.max(1, Math.floor(maxPerSession))
  }

  /**
   * Toggles `rawHost` in `session`'s allowlist.
   * Returns `true` when now paused, `false` when resumed, or `null` for invalid/local hosts.
   */
  toggle(session: object, rawHost: unknown): boolean | null {
    const host = normalizeAdBlockHost(rawHost)
    if (host === '' || isLocalHost(host)) return null
    let set = this.#hosts.get(session)
    if (set?.delete(host)) {
      if (set.size === 0) this.#hosts.delete(session)
      return false
    }
    if (!set) {
      set = new Set()
      this.#hosts.set(session, set)
    }
    while (set.size >= this.#maxPerSession) {
      const oldest = set.values().next().value
      if (oldest === undefined) break
      set.delete(oldest)
    }
    set.add(host)
    return true
  }

  has(session: object, rawHost: unknown): boolean {
    const host = normalizeAdBlockHost(rawHost)
    if (host === '') return false
    return this.#hosts.get(session)?.has(host) === true
  }

  allowlistOf(session: object): ReadonlySet<string> {
    return this.#hosts.get(session) ?? EMPTY_ALLOWLIST
  }

  forgetSession(session: object): void {
    this.#hosts.delete(session)
  }
}

const NOTIFY_THROTTLE_MS = 250

/** Tracks per-tab blocked request counts and coalesces UI change notifications. */
export class AdBlocker {
  readonly #onChange: () => void
  readonly #throttleMs: number
  readonly #counts = new Map<number, number>()
  #timer: ReturnType<typeof setTimeout> | undefined
  #disposed = false

  constructor(onChange: () => void, throttleMs = NOTIFY_THROTTLE_MS) {
    this.#onChange = onChange
    this.#throttleMs = throttleMs
  }

  record(tabId: number): number {
    if (this.#disposed) return 0
    const next = (this.#counts.get(tabId) ?? 0) + 1
    this.#counts.set(tabId, next)
    this.#schedule()
    return next
  }

  countOf(tabId: number): number {
    return this.#counts.get(tabId) ?? 0
  }

  reset(tabId: number): void {
    if (this.#disposed) return
    if (this.#counts.delete(tabId)) this.#schedule()
  }

  forget(tabId: number): void {
    this.#counts.delete(tabId)
  }

  dispose(): void {
    this.#disposed = true
    this.#counts.clear()
    if (this.#timer !== undefined) {
      clearTimeout(this.#timer)
      this.#timer = undefined
    }
  }

  #schedule(): void {
    if (this.#disposed || this.#timer !== undefined) return
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      if (!this.#disposed) this.#onChange()
    }, this.#throttleMs)
  }
}
