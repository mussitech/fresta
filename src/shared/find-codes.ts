/**
 * What may be a code in the text of a message, as text in and codes out. A code is 4 to 8 digits,
 * capitals, or letters and digits up to 12, also written in parts. Which one a message means is not
 * guessed: in doubt it is listed, with every code hidden in the words around it, and the agent picks.
 */

/** Letters of other scripts do not glue to a code: "コードは483920です". */
const TOKEN = /[\p{sc=Latin}\p{M}\p{N}_]+/gu
/** What by shape is no code: an email address, a link with or without its scheme, a UUID. */
const NEVER =
  /(?<![\w.+%'-])[\w.+%'-]{1,64}@[A-Za-z\d-]+(?:\.[A-Za-z\d-]+)+|\b(?:https?:\/\/|www\.)[!-~]+|(?<![\p{L}\p{N}.-])(?:[\p{L}\p{N}-]+\.)+[a-z]{2,}(?::\d+)?\/[!-~]*|\b[\da-fA-F]{8}-(?:[\da-fA-F]{4}-){3}[\da-fA-F]{12}\b/gu
/** A run of letters and digits that shows a digit. */
const WITH_DIGIT = /[\p{sc=Latin}\p{N}]*\p{N}[\p{sc=Latin}\p{N}]*/gu

/** More than a page gives, and it keeps the search short. */
const LONGEST_TEXT = 50_000
/** How many codes a list shows, and how much of the text before and after each. */
const MOST_LISTED = 15
const BEFORE = 60
const AFTER = 40
const MARGIN = 100

interface Token {
  text: string
  start: number
  end: number
}

interface Candidate {
  code: string
  start: number
  end: number
}

export interface Codes {
  /** The codes that fit, those with a digit first, each with the words around it. */
  listed: { code: string; around: string }[]
  /** How many there are, also those that `listed` leaves out. */
  count: number
  /** The end of the text was not looked at. */
  cut: boolean
}

/** Any decimal digit as 0 to 9: the digits of a script stand in a row, from its zero. */
function asciiDigit(digit: string): string {
  const point = digit.codePointAt(0) ?? 0
  let zero = point
  while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero -= 1
  return String((point - zero) % 10)
}

function plainOf(text: string): { plain: string; cut: boolean } {
  const whole = text.slice(0, LONGEST_TEXT).normalize('NFKC')
  const plain = whole
    .slice(0, LONGEST_TEXT)
    // Characters that are not seen.
    .replace(/\p{Cf}/gu, '')
    .replace(/[\u2010-\u2013\u2212\uFE58\uFE63]/g, '-')
    .replace(/(?![0-9])\p{Nd}/gu, asciiDigit)
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n[ \n]*/g, '\n')
    // What a list writes in brackets is of the browser, and a page cannot write it.
    .replaceAll('[', '(')
    .replaceAll(']', ')')
    .replace(NEVER, ' ')
  return { plain, cut: text.length > LONGEST_TEXT || whole.length > LONGEST_TEXT }
}

const isCode = (code: string): boolean =>
  /^\d{4,8}$/.test(code) || /^(?=.*\d)(?=.*[A-Za-z])[A-Za-z\d]{4,12}$/.test(code)

/** The runs of tokens that `links` holds together, by what stands between two of them. */
function runsOf(
  plain: string,
  tokens: Token[],
  links: (one: Token, next: Token, between: string) => boolean,
): Token[][] {
  const runs: Token[][] = []
  let last: Token | undefined
  for (const token of tokens) {
    if (last !== undefined && links(last, token, plain.slice(last.end, token.start))) {
      runs.at(-1)?.push(token)
    } else {
      runs.push([token])
    }
    last = token
  }
  return runs
}

function joined(run: Token[]): Candidate {
  const code = run.map(({ text }) => text).join('')
  return { code, start: run[0]?.start ?? 0, end: run.at(-1)?.end ?? 0 }
}

/** What a run of parts of one size may say. */
function readingsOf(run: Token[]): Candidate[] {
  // A number beside the code may be of the same size: also without the first or the last part,
  // and, for parts that may be halves, each two that are side by side.
  const halves = (run[0]?.text.length ?? 0) >= 3
  const readings =
    run.length <= 2
      ? [run]
      : halves
        ? [run, ...run.slice(1).map((_, at) => run.slice(at, at + 2))]
        : [run, run.slice(0, -1), run.slice(1)]
  return readings
    .filter((parts) => parts.length > 1)
    .map(joined)
    .filter(({ code }) => /\d/.test(code) && isCode(code))
}

/** Every reading of the text that may be a code: two of them may be of one place. */
function candidatesIn(plain: string): Candidate[] {
  const tokens = [...plain.matchAll(TOKEN)].map(({ index, 0: text }) => ({
    text,
    start: index,
    end: index + text.length,
  }))
  const alone = tokens
    .map((token) => joined([token]))
    .filter(({ code }) => isCode(code) || /^[A-Z]{4,8}$/.test(code))
  // In parts of one size: "123 456", "48 39 20", one character in each cell. Also with the end of a
  // line between them, and without, as the line above may be of another number.
  const inParts = [false, true].flatMap((overLines) =>
    runsOf(plain, tokens, (one, next, between) => {
      const { length } = one.text
      const isNear =
        between === ' ' || between === '-' || (overLines && between === '\n' && length <= 3)
      return (
        isNear &&
        length <= 4 &&
        next.text.length === length &&
        /^[A-Z\d]+$/.test(one.text + next.text)
      )
    }).flatMap(readingsOf),
  )
  // By dashes: "G-123456", "HJJH-AS9O". A word in small letters is no part of a code.
  const dashed = runsOf(plain, tokens, (_one, _next, between) => between === '-')
    .filter(
      (run) =>
        run.length > 1 &&
        run.length <= 3 &&
        run.every(({ text }) => /\d/.test(text) || !/[a-z]/.test(text)),
    )
    .map(joined)
    .filter(({ code }) => isCode(code) || /^[A-Z]{4,12}$/.test(code))
  return [...alone, ...inParts, ...dashed]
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
    const label = run.replace(/\P{N}/gu, '').length >= 4 ? '[-]' : '•'
    for (let at = index; at < index + run.length; at += 1) hidden[at] ||= label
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
  const { plain, cut } = plainOf(text)
  const candidates = candidatesIn(plain).sort((one, other) => one.start - other.start)
  /** Each code once, at its first place. */
  const places = new Map<string, Candidate>()
  for (const candidate of candidates) {
    if (fits(candidate.code) && !places.has(candidate.code)) places.set(candidate.code, candidate)
  }
  // Words in capitals are many, so they do not push the codes with a digit out of the list.
  const ordered = [...places.values()].sort(
    (one, other) => Number(/\d/.test(other.code)) - Number(/\d/.test(one.code)),
  )
  const shortList = ordered.slice(0, MOST_LISTED)
  const labels = new Map(candidates.map(({ code }) => [code.toLowerCase(), '[-]']))
  for (const [at, { code }] of shortList.entries()) labels.set(code.toLowerCase(), `[${at + 1}]`)
  const listed = shortList.map(({ code, start, end }, at) => ({
    code,
    around:
      shownWith(plain, labels, start - BEFORE, start) +
      `[${at + 1}]` +
      shownWith(plain, labels, end, end + AFTER),
  }))
  return { listed, count: ordered.length, cut }
}
