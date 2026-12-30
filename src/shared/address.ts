const HOST = /^[^\s/?#@]+\.[^\s/?#@.]+(:\d+)?([/?#]|$)/

export type PageSecurity = 'neutral' | 'secure' | 'insecure' | 'bad-cert'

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

/** Whether `origin` is a valid http(s) web origin (never opaque `'null'`, `file:`, `data:`, etc.). */
export function isWebOrigin(origin: string): boolean {
  return /^https?:\/\//i.test(origin) && URL.canParse(origin)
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
