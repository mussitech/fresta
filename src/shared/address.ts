const LOCAL_HOST = /^(localhost|127(\.\d{1,3}){3}|\[::1\])(:\d+)?([/?#]|$)/i
const HOST = /^[^\s/?#@]+\.[^\s/?#@.]+(:\d+)?([/?#]|$)/

/** Turns what was typed in the address bar into a web URL, or a search. */
export function resolveAddress(input: string, searchUrl: string): string {
  const text = input.trim()
  if (text === '' || text === 'about:blank') return 'about:blank'
  if (/^https?:\/\//i.test(text) && URL.canParse(text)) return new URL(text).href
  if (LOCAL_HOST.test(text) && URL.canParse(`http://${text}`)) return new URL(`http://${text}`).href
  if (HOST.test(text) && URL.canParse(`https://${text}`)) return new URL(`https://${text}`).href
  return searchUrl + encodeURIComponent(text)
}
