/** Shorter ones are ordinary words too often: hiding them would ruin the page. */
const SHORTEST = 6

const literal = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')

/** Any way a page, an address or JSON may write one character. */
function formsOf(char: string): string {
  if (/\s/.test(char)) return String.raw`(?:\s|\+|&nbsp;|%(?:25)?20|\\u0020)+`
  const bytes = [...Buffer.from(char)].map((byte) => byte.toString(16).padStart(2, '0'))
  const unit = char.charCodeAt(0).toString(16).padStart(4, '0')
  const named = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]
  const forms = [
    literal(char),
    // Letters and digits may also be written like this, and twice when an address holds another.
    bytes.map((byte) => `%(?:25)?${anyCase(byte)}`).join(''),
    String.raw`\\u${anyCase(unit)}`,
    ...('"\\/'.includes(char) ? [literal(`\\${char}`)] : []),
    ...(named === undefined ? [] : [named]),
  ]
  // The longest first: a backslash is also the start of its own escape.
  return `(?:${forms.sort((one, other) => other.length - one.length).join('|')})`
}
const anyCase = (hex: string): string =>
  hex.replace(/[a-f]/g, (letter) => `[${letter}${letter.toUpperCase()}]`)

/** The passwords given to pages, so that no page can hand them to an agent. */
export class GivenPasswords {
  readonly #forms = new Map<string, RegExp>()
  readonly #origins = new Map<string, Set<string>>()

  add(password: string, origins: readonly string[]): void {
    if (password.trim().length < SHORTEST) return
    if (!this.#forms.has(password)) {
      this.#forms.set(password, new RegExp(Array.from(password.trim(), formsOf).join(''), 'g'))
    }
    const known = this.#origins.get(password) ?? []
    this.#origins.set(password, new Set([...known, ...origins]))
  }

  hide(text: string): string {
    return [...this.#forms.values()].reduce(
      (shown, form) => shown.replace(form, '[hidden password]'),
      text,
    )
  }

  isIn(text: string): boolean {
    return this.hide(text) !== text
  }

  /** The ones a site already has: no other site may learn them, not even to hide them. */
  of(origin: string): string[] {
    return [...this.#origins].filter(([, origins]) => origins.has(origin)).map(([given]) => given)
  }

  clear(): void {
    this.#forms.clear()
    this.#origins.clear()
  }
}
