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
  /(?<![\p{L}\p{N}_])(?:\d{3}[ -]\d{3}|\d{4}-\d{4}|[A-Z\d]{3}-[A-Z\d]{3}|[A-Za-z\d]{4,8})(?![\p{L}\p{N}_])/gu
/** The number of an order, a phone or a card, or a price. "On your phone: 1234" is none of them. */
const NOT_BEFORE =
  /(?:[$€£¥#+]|\*\*|••|\b(?:ending(?: in| with)?|final|terminad[oa] (?:em|en)|last (?:4|four) digits|order|pedido|invoice|fatura|factura|ticket|protocolo?|call|ligue|llame|(?<!\b(?:your|seu|tu|su) )(?:phone|tel|telefone|tel[eé]fono|celular|whatsapp)|(?:phone|tel|telefone|tel[eé]fono|celular|whatsapp)(?= (?:number|n[uú]mero|no\.|n[º°]))))(?:\s*(?:number|n[uú]mero|no\.|n[º°]|is|[:.#]))*\s*$/iu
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
/** Between words and the code that they lead to: "code: ABCD", "code is ABCD", or the next line. */
const LEADS = /^(?: ?(?:is|é|es)(?!\p{L}))? ?:?[ \n]?$/iu
/** From the end of a code to the end of its words: "483920 is your code". */
const IS_YOURS = /^ (?:is|é|es) (?:your|(?:o )?seu|tu|su) [\p{L} -]{0,40}$/iu
const ALONE_AFTER = /^\.?(?:\n|$)/
/** What may stand before a code that starts its line. */
const LINE_START = /^[^\p{L}\p{N}]*(?:[A-Z]-)?$/u

/** How far from its words a code may be, before or after them. */
const REACH = 200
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

/** Whether the words lead straight to the code, on one line. */
function leadsTo(plain: string, word: Span, { start, end }: Span): boolean {
  if (start >= word.end) {
    const between = plain.slice(word.end, start)
    return !between.includes('\n') && LEADS.test(between)
  }
  const line = plain.slice(plain.lastIndexOf('\n', start) + 1, start)
  return LINE_START.test(line) && IS_YOURS.test(plain.slice(end, word.end))
}

/**
 * The code that the words lead to. In any other layout, every code in their reach: which one is
 * theirs is then not sure.
 */
function codesOf<Code extends Span>(plain: string, word: Span, found: Code[]): Code[] {
  const led = found.filter((code) => leadsTo(plain, word, code))
  if (led.length > 0) return led
  return found.filter((code) => code.start - word.end <= REACH && word.start - code.end <= REACH)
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
    const word = words.findLast((one) => one.end <= start)
    return word !== undefined && ALONE_AFTER.test(after) && LEADS.test(plain.slice(word.end, start))
  }
  // One case only, and not an amount with its unit, as "1080p".
  const isOneCase = code === code.toUpperCase() || code === code.toLowerCase()
  return /\d/.test(code) && isOneCase && !AMOUNT.test(code)
}

/**
 * The different codes in `text`, without the space or dash inside them. They are those of every
 * place that shows `near`, or a word for code without it. More than one: the finder is not sure.
 * `fits` drops what the field cannot take. `anywhere` also takes a code with no word beside it.
 */
export function findCodes(
  text: string,
  {
    near,
    fits = () => true,
    anywhere = false,
  }: { near?: string; fits?: (code: string) => boolean; anywhere?: boolean } = {},
): string[] {
  const plain = plainOf(text)
  const words = near === undefined ? spansOf(plain, WORD) : wordsOf(plain, near)
  const found = [...plain.matchAll(CANDIDATE)].flatMap(({ index, 0: shown }) => {
    const span = { start: index, end: index + shown.length }
    const code = shown.replace(/[ -]/g, '')
    return isCode(plain, span, code, words) ? [{ ...span, code }] : []
  })
  const codes =
    near === undefined && anywhere ? found : words.flatMap((word) => codesOf(plain, word, found))
  return [...new Set(codes.map(({ code }) => code).filter(fits))]
}
