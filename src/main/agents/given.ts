/** Shorter ones are ordinary words too often: hiding them would ruin the page. */
const SHORTEST = 6

/**
 * A page script puts these around a text that is too long to show whole: it is cut here, once the
 * passwords in it are hidden, as a part of one would not be recognised.
 */
const LONG = /\uFDD0([^\uFDD0\uFDD1]*)\uFDD1/g

const literal = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')

/** A run of spaces, however long, and however it is written. */
const SPACES = String.raw`(?:\s|\+|&nbsp;|%(?:25)?20|\\u0020)+`

/** Any way a page, an address or JSON may write one character. */
function formsOf(char: string): string {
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
      const words = password.trim().split(/\s+/)
      const forms = words.map((word) => Array.from(word, formsOf).join(''))
      this.#forms.set(password, new RegExp(forms.join(SPACES), 'g'))
    }
    const known = this.#origins.get(password) ?? []
    this.#origins.set(password, new Set([...known, ...origins]))
  }

  /** What an agent may read of `text`: without the passwords, and only then cut to size. */
  hide(text: string): string {
    return [...this.#forms.values()]
      .reduce((shown, form) => shown.replace(form, '[hidden password]'), text)
      .replace(LONG, (_, whole: string) =>
        whole.length > 120 ? `${whole.slice(0, 117)}...` : whole,
      )
  }

  isIn(text: string): boolean {
    return [...this.#forms.values()].some((form) => text.search(form) !== -1)
  }

  /** Whether there is any password to look for. */
  get any(): boolean {
    return this.#forms.size > 0
  }

  /** What finds, in a page, the ones its site already has. */
  patternsOf(origin: string): string[] {
    return this.of(origin).flatMap((password) => this.#forms.get(password)?.source ?? [])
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
