import { randomInt } from 'node:crypto'

const LETTERS = 'abcdefghijkmnopqrstuvwxyz'
/** Without the characters that people mistake for others when they have to read one out. */
const KINDS = [LETTERS, LETTERS.toUpperCase().replace(/[IO]/g, ''), '23456789']
/** The ones that hardly any site refuses. */
const SYMBOLS = '-_!@#*'
const USUAL_LENGTH = 20

export interface PasswordRules {
  length?: number | undefined
  symbols?: boolean | undefined
}

/** A password that nobody chose, with at least one character of each kind. */
export function generatePassword({ length = USUAL_LENGTH, symbols = true }: PasswordRules): string {
  const kinds = symbols ? [...KINDS, SYMBOLS] : KINDS
  const pick = (from: string): string => from.charAt(randomInt(from.length))
  const chars = kinds.map(pick)
  while (chars.length < length) chars.push(pick(kinds.join('')))
  for (let last = chars.length - 1; last > 0; last--) {
    const other = randomInt(last + 1)
    ;[chars[last], chars[other]] = [chars[other] ?? '', chars[last] ?? '']
  }
  return chars.join('')
}
