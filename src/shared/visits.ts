/** One page that was opened, by the person or by an agent. */
export interface Visit {
  id: number
  url: string
  title: string
  at: number
  /** The agent that opened it; null for the person. */
  agent: string | null
}

export type VisitedBy = 'all' | 'person' | 'agents'

export interface Suggestion {
  url: string
  title: string
}

export interface SuggestionList {
  items: Suggestion[]
  /** The one picked with the arrow keys; -1 for none. */
  chosen: number
}

/** An address as people type it: no scheme, no "www", no final slash. */
export const plainAddress = (url: string): string =>
  url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')

/** Whether the address is that of the site itself. */
function isSiteRoot(url: string): boolean {
  const { pathname, search } = new URL(url)
  return pathname === '/' && search === ''
}

/** A query or "#" longer than this says nothing to a person. */
const READABLE_TAIL = 24

/** An address for a line of the list, which never holds two that differ only there. */
export function readableAddress(url: string): string {
  const full = plainAddress(url)
  const short = full.replace(/[?#].*$/, '')
  return full.length - short.length > READABLE_TAIL ? short.replace(/\/$/, '') : full
}

/** The rest of the address being typed, when what is typed is how it starts. */
export function completionOf(typed: string, { url }: Suggestion): Suggestion | null {
  const address = plainAddress(url)
  const text = typed.toLowerCase()
  if (text === '' || !address.toLowerCase().startsWith(text)) return null
  // The site, when it is a page that was opened; else the whole address of the page that was.
  const isSite = !typed.includes('/') && isSiteRoot(url)
  // Nobody wants a long query written for them after the first letters of a name.
  if (!isSite && !typed.includes('/') && readableAddress(url) !== address) return null
  const full = isSite ? (address.split('/')[0] ?? address) : address
  return {
    title: typed + full.slice(typed.length),
    url: isSite ? new URL(url).origin : url,
  }
}
