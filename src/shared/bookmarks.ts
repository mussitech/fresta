/** A page the person wants to find again. Its address tells it from the others. */
export interface Bookmark {
  url: string
  title: string
  /** The picture of the site, as a data URL; empty when there is none. */
  icon: string
}

/** The address to keep for a page, without a password in it; null if it is not of the web. */
export function keptAddress(url: string): string | null {
  if (!/^https?:/i.test(url) || !URL.canParse(url)) return null
  const parsed = new URL(url)
  parsed.username = ''
  parsed.password = ''
  return parsed.href
}
