/**
 * The codes a message gives, as text in and codes out. A code has 4 to 8 digits, also written as
 * "123 456" or "123-456", or letters and digits together. It stands near a word for code in
 * English, Portuguese or Spanish, or near the words that the agent saw beside it.
 */

const WORD =
  /\b(?:codes?|c[oó]digos?|passcode|otp|pin|clave|token|one[- ]time password|senha de uso [uú]nico|contrase[nñ]a de un solo uso)(?![\p{L}\p{N}])/giu
/** Codes of another kind. */
const OTHER_CODE =
  /\b(?:(?:zip|postal|area|country|promo|coupon|discount|source|qr)[ -]?codes?|c[oó]digo (?:postal|promocional|de (?:barras|desconto|descuento|[aá]rea)))(?![\p{L}\p{N}])/giu
const CANDIDATE =
  /(?<![\p{L}\p{N}_])(?:\d{3}[ -]\d{3}|\d{4}[ -]\d{4}|[A-Z\d]{3}-[A-Z\d]{3}|[A-Za-z\d]{4,8})(?![\p{L}\p{N}_])/gu
/** The number of an order or a phone, or a price. "On your phone: 1234" is none of them. */
const NOT_BEFORE =
  /(?:[$€£¥#+]|\b(?:order|pedido|invoice|fatura|factura|ticket|protocolo?|call|ligue|llame|(?<!\b(?:your|seu|tu|su) )(?:phone|tel|telefone|tel[eé]fono|celular|whatsapp)|(?:phone|tel|telefone|tel[eé]fono|celular|whatsapp)(?= (?:number|n[uú]mero|no\.|n[º°]))))(?:\s*(?:number|n[uú]mero|no\.|n[º°]|is|[:.#]))*\s*$/iu
const PRICE_AFTER = /^ ?(?:[€£%]|(?:usd|brl|eur|reais|dollars|euros)\b)/iu
/** Part of a longer number: a phone, a date, a time, an amount. */
const DIGITS_BEFORE = /\d\)?[ .,:/-]?$/
const DIGITS_AFTER = /^[ .,:/-]?\d/
/** Part of a longer code cut by a dash. The one letter of "G-123456" is not. */
const CUT_BEFORE = /[a-z\d]{2}-$/i
const CUT_AFTER = /^-[a-z\d]{2}/i
/** A year is a code only where the text says that the code comes now. */
const YEAR = /^(?:19|20)\d\d$/
const SAYS_NOW = /(?:(?<!\p{L})(?:is|é|es)|:)\s*$/iu
/** "San Francisco, CA 94103". */
const STATE_BEFORE = /, ?[A-Z]{2} $/
const AMOUNT =
  /^\d+(?:p|k|kb|mb|gb|tb|px|pt|ms|min|km|cm|mm|kg|mg|ml|hz|khz|mhz|ghz|mah|kw|am|pm|th|st|nd|rd|fps|dpi|mp|usd|eur|brl|gbp|[smhdglwvx])$/i
/** Between a word and a code of letters only: "code: ABCD", "code is ABCD", or a line of its own. */
const LEADS_TO_LETTERS = /^(?: ?(?:is|é|es)(?!\p{L}))? ?:?[ \n]?$/iu
const ALONE_AFTER = /^\.?(?:\n|$)/

/** How far after its word a code may start, and how far before it may end. */
const AFTER_WORD = 100
const BEFORE_WORD = 40
/** More than a page gives, and it keeps the search short. */
const LONGEST_TEXT = 50_000

interface Span {
  start: number
  end: number
}

const plainOf = (text: string): string =>
  text
    .slice(0, LONGEST_TEXT)
    .normalize('NFKC')
    .slice(0, LONGEST_TEXT)
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n[ \n]*/g, '\n')
    .replace(/\b(?:https?:\/\/|www\.)\S+|[^\s@]{1,64}@[^\s@]{1,255}/gi, ' ')
    .replace(OTHER_CODE, ' ')

const spansOf = (text: string, pattern: RegExp): Span[] =>
  [...text.matchAll(pattern)].map(({ index, 0: found }) => ({
    start: index,
    end: index + found.length,
  }))

function wordsOf(plain: string, near: string): Span[] {
  const words = near.normalize('NFKC').trim().split(/\s+/)
  const escaped = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return spansOf(plain, new RegExp(escaped.join('\\s+'), 'giu'))
}

/** Whether the text shows the words of `near`. */
export function showsWords(text: string, near: string): boolean {
  return wordsOf(plainOf(text), near).length > 0
}

const distance = (word: Span, code: Span): number => {
  if (word.end <= code.start && code.start - word.end <= AFTER_WORD) return code.start - word.end
  // At the same distance, the one after the words wins: "Your code is 123456".
  if (word.start >= code.end && word.start - code.end <= BEFORE_WORD) {
    return word.start - code.end + 0.5
  }
  return Infinity
}

function isCode(plain: string, { start, end }: Span, code: string, words: Span[]): boolean {
  const before = plain.slice(Math.max(0, start - 40), start)
  const after = plain.slice(end, end + 12)
  if (NOT_BEFORE.test(before) || PRICE_AFTER.test(after)) return false
  if (DIGITS_BEFORE.test(before) || DIGITS_AFTER.test(after)) return false
  if (CUT_BEFORE.test(before) || CUT_AFTER.test(after)) return false
  if (/^\d+$/.test(code)) {
    if (YEAR.test(code) && !SAYS_NOW.test(before)) return false
    return !(code.length === 5 && STATE_BEFORE.test(before))
  }
  if (/^[A-Z]+$/.test(code)) {
    return (
      ALONE_AFTER.test(after) &&
      words.some((word) => word.end <= start && LEADS_TO_LETTERS.test(plain.slice(word.end, start)))
    )
  }
  // One case only, and not an amount with its unit, as "1080p".
  const isOneCase = code === code.toUpperCase() || code === code.toLowerCase()
  return /\d/.test(code) && isOneCase && !AMOUNT.test(code)
}

/**
 * The different codes in `text`, without the space or dash inside them, in the order they come. With
 * `near`, only the one closest to each place that shows those words. `fits` drops what the field
 * cannot take.
 */
export function findCodes(
  text: string,
  { near, fits = () => true }: { near?: string; fits?: (code: string) => boolean } = {},
): string[] {
  const plain = plainOf(text)
  const words = near === undefined ? spansOf(plain, WORD) : wordsOf(plain, near)
  const found = [...plain.matchAll(CANDIDATE)].flatMap(({ index, 0: shown }) => {
    const span = { start: index, end: index + shown.length }
    const code = shown.replace(/[ -]/g, '')
    return isCode(plain, span, code, words) && fits(code) ? [{ ...span, code }] : []
  })
  const codes =
    near === undefined
      ? found.filter((code) => words.some((word) => distance(word, code) < Infinity))
      : words.flatMap((word) => {
          const [closest] = found
            .filter((code) => distance(word, code) < Infinity)
            .sort((one, other) => distance(word, one) - distance(word, other))
          return closest ? [closest] : []
        })
  return [...new Set(codes.map(({ code }) => code))]
}
