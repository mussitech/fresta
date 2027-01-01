/**
 * The codes a message gives, as text in and codes out. A code has 4 to 8 digits, also written as
 * "123 456" or "123-456", or letters and digits together, and stands near a word for code in
 * English, Portuguese or Spanish.
 */

const WORD = /\b(?:codes?|c[oó]digos?|passcode|otp|pin|clave)(?![\p{L}\p{N}])/giu
/** Codes of another kind. */
const OTHER_CODE =
  /\b(?:(?:zip|postal|area|country|promo|coupon|discount|source|qr)[ -]?codes?|c[oó]digo (?:postal|promocional|de (?:barras|desconto|descuento|[aá]rea)))(?![\p{L}\p{N}])/giu
const CANDIDATE =
  /(?<![\p{L}\p{N}_])(?:\d{3}[ -]\d{3}|\d{4}[ -]\d{4}|[A-Za-z\d]{4,8})(?![\p{L}\p{N}_])/gu
/** The number of an order or a phone, or a price. */
const NOT_BEFORE =
  /(?:[$€£¥#+]|\b(?:order|pedido|invoice|fatura|factura|ticket|protocolo?|call|phone|tel|telefone|tel[eé]fono|celular|ligue|llame|whatsapp))(?:\s*(?:number|n[uú]mero|no\.|n[º°]|is|[:.#]))*\s*$/iu
const PRICE_AFTER = /^ ?(?:[€£%]|(?:usd|brl|eur|reais|dollars|euros)\b)/iu
/** Part of a longer number: a phone, a date, a time, an amount. */
const DIGITS_BEFORE = /\d\)?[ .,:/-]?$/
const DIGITS_AFTER = /^[ .,:/-]?\d/
/** Part of a longer code cut by a dash. The one letter of "G-123456" is not. */
const CUT_BEFORE = /[a-z\d]{2}-$/i
const CUT_AFTER = /^-[a-z\d]{2}/i
const YEAR = /^(?:19|20)\d\d$/

/** How far after its word a code may start, and how far before it may end. */
const AFTER_WORD = 100
const BEFORE_WORD = 40

function isMixed(text: string): boolean {
  return (
    /\d/.test(text) &&
    /[a-z]/i.test(text) &&
    // One case only, and not an amount with its unit, as "1080p".
    (text === text.toUpperCase() || text === text.toLowerCase()) &&
    !/^\d+[a-z]{1,3}$/i.test(text)
  )
}

/** Every different code in `text`, without the space or dash inside it, in the order they come. */
export function findCodes(text: string): string[] {
  const plain = text
    .normalize('NFKC')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/\b(?:https?:\/\/|www\.)\S+|\S+@\S+/gi, ' ')
    .replace(OTHER_CODE, ' ')
  const words = [...plain.matchAll(WORD)].map(({ index, 0: word }) => ({
    start: index,
    end: index + word.length,
  }))
  const codes = new Set<string>()
  for (const { index, 0: found } of plain.matchAll(CANDIDATE)) {
    const end = index + found.length
    const code = found.replace(/[ -]/g, '')
    if (!/^\d+$/.test(code) && !isMixed(code)) continue
    if (YEAR.test(code)) continue
    const before = plain.slice(Math.max(0, index - 40), index)
    const after = plain.slice(end, end + 12)
    if (NOT_BEFORE.test(before) || PRICE_AFTER.test(after)) continue
    if (DIGITS_BEFORE.test(before) || DIGITS_AFTER.test(after)) continue
    if (CUT_BEFORE.test(before) || CUT_AFTER.test(after)) continue
    const isNear = words.some(
      (word) =>
        (word.end <= index && index - word.end <= AFTER_WORD) ||
        (word.start >= end && word.start - end <= BEFORE_WORD),
    )
    if (isNear) codes.add(code)
  }
  return [...codes]
}
