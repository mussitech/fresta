const HOST = /^[^\s/?#@]+\.[^\s/?#@.]+(:\d+)?([/?#]|$)/

const COMMON_HOST_PREFIXES = new Set([
  'www',
  'accounts',
  'account',
  'idmsa',
  'id',
  'login',
  'signin',
  'auth',
  'sso',
  'app',
  'my',
  'm',
  'portal',
  'secure',
  'mail',
])

const SECOND_LEVEL_TLDS = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac'])

export type PageSecurity = 'neutral' | 'secure' | 'insecure' | 'bad-cert'

/** Meaningful brand host without port or routine auth/subdomain prefixes. */
export function brandNameOf(host: string): string {
  const trimmed = host.trim()
  if (trimmed === '') return ''
  const withoutPort = trimmed.startsWith('[')
    ? trimmed.replace(/^\[([^\]]+)\](?::\d+)?$/, '$1')
    : (trimmed.match(/:/g)?.length ?? 0) === 1
      ? trimmed.replace(/:\d+$/, '')
      : trimmed
  const normalized = withoutPort.endsWith('.') ? withoutPort.slice(0, -1) : withoutPort
  if (!normalized.includes('.')) return normalized
  const parts = normalized.split('.').filter((part) => part !== '')
  if (parts.length === 4 && parts.every((part) => /^\d+$/.test(part))) return normalized
  let start = 0
  while (parts.length - start > 2) {
    const remaining = parts.length - start
    const current = parts[start]
    const next = parts[start + 1]
    const last = parts[start + 2]
    if (
      remaining === 3 &&
      next !== undefined &&
      last !== undefined &&
      SECOND_LEVEL_TLDS.has(next.toLowerCase()) &&
      last.length === 2
    ) {
      break
    }
    if (current === undefined || !COMMON_HOST_PREFIXES.has(current.toLowerCase())) break
    start++
  }
  return parts.slice(start).join('.')
}

/** The host of an origin; what is there when it is damaged. */
export const hostOf = (origin: string): string => URL.parse(origin)?.host ?? origin

/**
 * A host as the parts a line may break before: its first labels one by one, and the end, which names
 * who the site is, in one piece.
 */
export function hostParts(host: string): { labels: string[]; end: string } {
  const parts = host.split('.')
  const isAddress = /^\d+\.\d+\.\d+\.\d+(:\d+)?$/.test(host)
  const [second = '', last = ''] = parts.slice(-2)
  const isTwoLevel = SECOND_LEVEL_TLDS.has(second) && last.split(':', 1)[0]?.length === 2
  const kept = isAddress ? parts.length : isTwoLevel ? 3 : 2
  return { labels: parts.slice(0, -kept), end: parts.slice(-kept).join('.') }
}

/** Single uppercase brand initial for site monograms (`accounts.google.com` -> `G`). */
export function brandInitialOf(host: string): string {
  const brand = brandNameOf(host)
  if (brand === '') return ''
  const match = /[\p{L}\p{N}]/u.exec(brand)
  return (match?.[0] ?? brand.charAt(0)).toUpperCase()
}

/**
 * Whether `host` names this computer (`localhost`, `*.localhost`, `127.0.0.1`, `::1`, `[::1]`).
 * Case-insensitive, accepting a single trailing DNS root dot and bracketed IPv6 loopback.
 */
export function isLocalHost(host: string): boolean {
  const lower = host.toLowerCase()
  if (lower === '::1' || lower === '[::1]') return true
  const normalized = lower.endsWith('.') ? lower.slice(0, -1) : lower
  if (normalized === 'localhost' || normalized === '127.0.0.1') return true
  return /^[^\s./:?#@[\]]+(\.[^\s./:?#@[\]]+)*\.localhost$/.test(normalized)
}

/**
 * Whether `url` is a file of a site of the internet: not of this computer or its network, nor made
 * up in a page (`data:`, or a `blob:` of such a page). `own` are the addresses of the interfaces of
 * this computer, which may be public ones.
 * shortcut: by the name only; a public name, or the address of a router, that leads to this computer
 * passes. Check the address that answered if Electron tells it for downloads.
 */
export function isFromTheInternet(url: string, own: readonly string[] = []): boolean {
  const address = url.startsWith('blob:') ? url.slice('blob:'.length) : url
  if (!isWebUrl(address)) return false
  // Parsing writes every way of saying an IP address in the usual one.
  const host = new URL(address).hostname.replace(/\.+$/, '')
  if (own.some((one) => hostnameOfAddress(one) === host)) return false
  // Of IPv6, only the addresses given out to the internet.
  if (host.startsWith('[')) return /^\[[23]/.test(host)
  return !isLocalNetworkHost(host)
}

const PRIVATE_IPV4 =
  /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./

/**
 * Whether `hostname`, as a parsed URL writes it, is of this computer or its network: a private IP
 * address, or a name that only a local network answers.
 * shortcut: by the name only; a public name that leads to a private address passes.
 */
export function isLocalNetworkHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, '')
  if (host.startsWith('[')) {
    const address = host.slice(1, -1)
    // An IPv4 address written as IPv6, mapped, compatible (`::/96`, with `::` and `::1`) or through
    // NAT64 (`64:ff9b::/96`): the first of its two groups has the bytes that tell.
    const embedded = /^(?:::(?:ffff:(?=\w+:))?|64:ff9b::)(?:([\da-f]{1,4}):)?(?:[\da-f]{1,4})?$/
    const parts = embedded.exec(address)
    if (parts) {
      const group = Number.parseInt(parts[1] ?? '0', 16)
      return PRIVATE_IPV4.test(`${String(group >> 8)}.${String(group & 255)}.`)
    }
    // `fc00::/7`, `fe80::/10` and `fec0::/10`.
    return /^(f[cd][\da-f]{2}|fe[89a-f][\da-f]):/.test(address)
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return PRIVATE_IPV4.test(host)
  // A name with no dot is one of the local network, as are these endings.
  return (
    !host.includes('.') ||
    /\.(localhost|local|localdomain|internal|lan|home|home\.arpa)$/.test(host)
  )
}

/** An IP address as a URL writes it; without the zone of an IPv6 one. */
function hostnameOfAddress(address: string): string {
  const bare = address.split('%', 1)[0] ?? ''
  const url = `http://${bare.includes(':') ? `[${bare}]` : bare}`
  return URL.canParse(url) ? new URL(url).hostname : ''
}

/** Whether `origin` is a valid http(s) web origin (never opaque `'null'`, `file:`, `data:`, etc.). */
export function isWebOrigin(origin: string): boolean {
  return /^https?:\/\//i.test(origin) && URL.canParse(origin)
}

/** Whether `url` is a valid `http:` or `https:` web URL (strictly rejecting `file:`, `javascript:`, `data:`, etc.). */
export function isWebUrl(url: string): boolean {
  if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) return false
  const parsed = new URL(url)
  return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname !== ''
}

/** Normalizes a valid `http:` or `https:` URL to its href without credentials, returning null for any non-web or invalid input. */
export function parseWebUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!isWebUrl(trimmed)) return null
  const parsed = new URL(trimmed)
  parsed.username = ''
  parsed.password = ''
  return parsed.href
}

/** Extracts the first safe `http:`/`https:` URL argument from a process `argv` list (skipping executable and flags). */
export function extractWebUrlFromArgv(argv: readonly string[]): string | null {
  for (const arg of argv.slice(1)) {
    if (arg.startsWith('-')) continue
    const parsed = parseWebUrl(arg)
    if (parsed !== null) return parsed
  }
  return null
}

/** Security level implied by the URL alone (before checking bypassed certificates). */
export function securityOf(url: string): Exclude<PageSecurity, 'bad-cert'> {
  if (url === '' || !URL.canParse(url)) return 'neutral'
  const { protocol, hostname } = new URL(url)
  if (protocol === 'https:') return 'secure'
  if (protocol === 'http:') return isLocalHost(hostname) ? 'neutral' : 'insecure'
  return 'neutral'
}

function parseLocalHttp(text: string): URL | null {
  if (!/^[^\s/?#@]/.test(text) || !URL.canParse(`http://${text}`)) return null
  const parsed = new URL(`http://${text}`)
  if (parsed.username !== '' || parsed.password !== '') return null
  return isLocalHost(parsed.hostname) ? parsed : null
}

/** Turns what was typed in the address bar into a web URL, or a search. */
export function resolveAddress(input: string, searchUrl: string): string {
  const text = input.trim()
  if (text === '' || text === 'about:blank') return 'about:blank'
  if (/^https?:\/\//i.test(text) && URL.canParse(text)) return new URL(text).href
  const local = parseLocalHttp(text)
  if (local) return local.href
  if (HOST.test(text) && URL.canParse(`https://${text}`)) return new URL(`https://${text}`).href
  return searchUrl + encodeURIComponent(text)
}
