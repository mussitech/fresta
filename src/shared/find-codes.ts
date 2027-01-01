/**
 * What may be a code in the text of a message, as text in and codes out. A code is 4 to 8 digits,
 * also in two halves, or capitals in groups, or letters and digits up to 12. Which one a message means is not guessed: a
 * code stands alone only when it is the only one there and a word for code is beside it. Otherwise
 * the agent picks from a list that shows the words around each, with every code hidden.
 */

const WORDS =
  'codes?|c[oó]digos?|passcode|otp|pin|clave|token|one[- ]time password|senha de uso [uú]nico|contrase[nñ]a de un solo uso'
const WORD = new RegExp(`\\b(?:${WORDS})(?![\\p{L}\\p{N}])`, 'giu')
const IS_WORD = new RegExp(`^(?:${WORDS})$`, 'i')

/** Two halves with a space ("123 456", "X7K 29Q"), or else letters and digits joined by dashes. */
const CANDIDATE =
  /(?<![\p{sc=Latin}\p{N}_-])(?:\d{3} \d{3}|\d{4} \d{4}|(?=[A-Z]{0,2}\d)[A-Z\d]{3} (?=[A-Z]{0,2}\d)[A-Z\d]{3}|(?=[A-Z]{0,3}\d)[A-Z\d]{4} (?=[A-Z]{0,3}\d)[A-Z\d]{4})(?![\p{sc=Latin}\p{N}_-])|[\p{sc=Latin}\p{M}\p{N}_]+(?:-[\p{sc=Latin}\p{M}\p{N}_]+)*/gu
/** Part of a longer number: a phone, a date, a time, an amount. */
const DIGITS_BEFORE = /\d\)?[ .,:/-]?$/
const DIGITS_AFTER = /^[ .,:/-]?\d/
/** "G-123456": a field of digits takes what follows the letter. */
const PREFIXED = /^[A-Z]-(\d{4,8})$/
/** A run of letters and digits that shows a digit. */
const WITH_DIGIT = /[\p{sc=Latin}\p{N}]*\p{N}[\p{sc=Latin}\p{N}]*/gu

/** How far from a word for code a code is still beside it. */
const REACH = 100
/** More than a page gives, and it keeps the search short. */
const LONGEST_TEXT = 50_000
/** How many codes a list shows, and how much of the text before and after each. */
const MOST_LISTED = 15
const BEFORE = 60
const AFTER = 40
const MARGIN = 100

interface Span {
  start: number
  end: number
}

interface Candidate extends Span {
  /** What may be typed for it: the whole code first. */
  forms: string[]
}

export interface Codes {
  /** The codes that fit, those beside a word for code first, each with the words around it. */
  listed: { code: string; around: string }[]
  /** How many there are, also those that `listed` leaves out. */
  count: number
  /** The only one of the text, beside a word for code. */
  sure?: string
}

/** Any decimal digit as 0 to 9: the digits of a script stand in a row, from its zero. */
function asciiDigit(digit: string): string {
  const point = digit.codePointAt(0) ?? 0
  let zero = point
  while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero -= 1
  return String((point - zero) % 10)
}

const plainOf = (text: string): string =>
  text
    .slice(0, LONGEST_TEXT)
    .normalize('NFKC')
    .slice(0, LONGEST_TEXT)
    // Characters that are not seen.
    .replace(/\p{Cf}/gu, '')
    .replace(/[\u2010-\u2013\u2212\uFE58\uFE63]/g, '-')
    .replace(/(?![0-9])\p{Nd}/gu, asciiDigit)
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n[ \n]*/g, '\n')
    .replace(/\b(?:https?:\/\/|www\.)\S+|[^\s@]{1,64}@[^\s@]{1,255}/gi, ' ')

/** What may be typed for one group of letters and digits, or for groups joined by dashes. */
function formsOf(groups: string[]): string[] {
  const code = groups.join('')
  if (!groups.every((group) => /^[A-Za-z\d]+$/.test(group))) return []
  if (code.length < 4 || code.length > 12) return []
  if (/^\d+$/.test(code)) {
    const halves = groups.length === 2 && groups[0]?.length === groups[1]?.length
    return code.length <= 8 && (groups.length === 1 || halves) ? [code] : []
  }
  // Letters alone are a code only in capitals, and a word for code is none.
  if (!/\d/.test(code)) {
    const isCapitals = /^[A-Z]+$/.test(code) && (groups.length > 1 || code.length <= 8)
    return isCapitals && !IS_WORD.test(code) ? [code] : []
  }
  return [code]
}

function candidatesIn(plain: string): Candidate[] {
  const candidate = (written: string, start: number, forms: string[]): Candidate[] => {
    const end = start + written.length
    const isPart =
      (/^\d/.test(written) && DIGITS_BEFORE.test(plain.slice(Math.max(0, start - 3), start))) ||
      (/\d$/.test(written) && DIGITS_AFTER.test(plain.slice(end, end + 3)))
    return forms.length === 0 || isPart ? [] : [{ start, end, forms }]
  }
  return [...plain.matchAll(CANDIDATE)].flatMap(({ index, 0: written }) => {
    const groups = written.split(/[ -]/)
    // More groups than three: a UUID, a serial number or a phone.
    if (groups.length > 3) return []
    const prefixed = PREFIXED.exec(written)?.[1]
    // "482913-it" and "Acme-4829": a word with small letters is no part of a code.
    const hasWord = groups.some((group) => !/\d/.test(group) && /[a-z]/.test(group))
    if (groups.length === 1 || !hasWord) {
      const forms = formsOf(groups)
      return candidate(written, index, prefixed === undefined ? forms : [...forms, prefixed])
    }
    let at = index
    return groups.flatMap((group) => {
      const start = at
      at += group.length + 1
      return candidate(group, start, formsOf([group]))
    })
  })
}

/** Where the first span that `passes` is. Every span after it, in the order of the text, passes too. */
function firstWhere(spans: Span[], passes: (span: Span) => boolean): number {
  let low = 0
  let high = spans.length
  while (low < high) {
    const middle = (low + high) >> 1
    const span = spans[middle]
    if (span !== undefined && passes(span)) high = middle
    else low = middle + 1
  }
  return low
}

/** What stands in the place of each code in a list: its number there, or a dot if it has none. */
function labelsOf(candidates: Candidate[], numbers: Map<string, number>): Map<string, string> {
  const labels = new Map<string, string>()
  for (const { forms } of candidates) {
    const number = forms.map((form) => numbers.get(form)).find((found) => found !== undefined)
    const label = number === undefined ? '•' : `[${number}]`
    for (const form of forms) labels.set(form.toLowerCase(), label)
  }
  return labels
}

/**
 * The text from `from` to `to` with every code hidden, however it is written again: with other marks
 * between its characters or in the other case. So is every other run that shows a digit.
 */
function shownWith(plain: string, labels: Map<string, string>, from: number, to: number): string {
  // A code may begin before what is shown and end after it.
  const start = Math.max(0, from - MARGIN)
  const text = plain.slice(start, to + MARGIN)
  const hidden = new Array<string>(text.length).fill('')
  const seen = [...text.matchAll(/[\p{L}\p{N}]/gu)]
  const squeezed = seen.map(([char]) => char.toLowerCase().charAt(0)).join('')
  const places = seen.map(({ index }) => index)
  for (const length of new Set([...labels.keys()].map((code) => code.length))) {
    for (let at = 0; at + length <= squeezed.length; at += 1) {
      const label = labels.get(squeezed.slice(at, at + length))
      if (label !== undefined) {
        hidden.fill(label, places[at], (places[at + length - 1] ?? 0) + 1)
      }
    }
  }
  for (const { index, 0: run } of text.matchAll(WITH_DIGIT)) {
    for (let at = index; at < index + run.length; at += 1) hidden[at] ||= '•'
  }
  let shown = ''
  const first = Math.max(0, from) - start
  for (let at = first; at < Math.min(text.length, to - start); at += 1) {
    const label = hidden[at] ?? ''
    if (label === '') shown += text.charAt(at)
    else if (at === first || label !== hidden[at - 1]) shown += label
  }
  return shown.replaceAll('\n', ' ')
}

/** The codes of `text` that the field takes, as `fits` says. */
export function findCodes(text: string, fits: (code: string) => boolean = () => true): Codes {
  const plain = plainOf(text)
  const words = [...plain.matchAll(WORD)].map(({ index, 0: word }) => ({
    start: index,
    end: index + word.length,
  }))
  const isBeside = ({ start, end }: Span): boolean => {
    const word = words[firstWhere(words, (one) => start - one.end <= REACH)]
    return word !== undefined && word.start - end <= REACH
  }
  const candidates = candidatesIn(plain)
  /** Each code once, at a place beside a word for code if it has one. */
  const places = new Map<string, Span & { beside: boolean }>()
  for (const { start, end, forms } of candidates) {
    const code = forms.find(fits)
    if (code === undefined || places.get(code)?.beside === true) continue
    const beside = isBeside({ start, end })
    if (beside || !places.has(code)) places.set(code, { start, end, beside })
  }
  const ordered = [...places].sort(
    ([, one], [, other]) => Number(other.beside) - Number(one.beside) || one.start - other.start,
  )
  const shortList = ordered.slice(0, MOST_LISTED)
  const numbers = new Map(shortList.map(([code], at) => [code, at + 1]))
  const labels = labelsOf(candidates, numbers)
  const listed = shortList.map(([code, { start, end }], at) => ({
    code,
    around:
      shownWith(plain, labels, start - BEFORE, start) +
      `[${at + 1}]` +
      shownWith(plain, labels, end, end + AFTER),
  }))
  const [first] = ordered
  const sure = ordered.length === 1 && first?.[1].beside === true ? first[0] : undefined
  return { listed, count: ordered.length, ...(sure === undefined ? {} : { sure }) }
}
