// A joiner stays only where a name is written with it: between emoji, beside a virama of an Indic
// script or of Burmese, and one non-joiner between two Arabic or Syriac letters. The rest of what is
// not seen (controls, direction marks, blank letters) may hide or reorder what is read around it.

/**
 * Not in those classes, measured on macOS: the first has no width and covers the letters beside it,
 * the second draws as nothing, the third reorders digits. The first is a mark: in a class of a
 * pattern, keep these after a property, not after a character.
 */
export const UNMARKED = String.raw`\u{13440}\uFFFC\u070F`

/** A letter of Devanagari to Sinhala, or of Burmese, with any mark it already has. */
const INDIC = String.raw`(?=\p{L})[\u0900-\u0DFF\u1000-\u109F]\p{M}{0,8}`
const VIRAMA = String.raw`[\u094D\u09CD\u0A4D\u0ACD\u0B4D\u0BCD\u0C4D\u0CCD\u0D4D\u0DCA\u1039\u103A]`
const CURSIVE = String.raw`(?=\p{L})[\p{sc=Arabic}\p{sc=Syriac}\p{sc=Nko}]`
// A joiner is matched before what is behind it, which is then read only where there is one.
const KEPT = [
  String.raw`(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D(?=\p{Extended_Pictographic})`,
  String.raw`[\u200C\u200D](?<=${INDIC}${VIRAMA}.)`,
  String.raw`[\u200C\u200D](?<=${INDIC}.)(?=${VIRAMA})`,
  String.raw`\u200C(?<=${CURSIVE}\p{M}{0,8}.)(?=${CURSIVE})`,
  // The variant of an ideograph, as some family names are written, and a sign as text or as emoji.
  String.raw`(?<=\p{Ideographic})[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]`,
  String.raw`(?<=\p{Extended_Pictographic}\p{Emoji_Modifier}?)[\uFE0E\uFE0F]`,
  String.raw`(?<=[0-9#*])\uFE0F(?=\u20E3)`,
  String.raw`(?<=\u{1F3F4})[\u{E0030}-\u{E007A}]{2,6}\u{E007F}`,
]
const UNSEEN = new RegExp(
  String.raw`(${KEPT.join('|')})|[\p{Cc}\p{Default_Ignorable_Code_Point}${UNMARKED}\u2028\u2029\u2800\uFFF9-\uFFFB]`,
  'gu',
)

/**
 * Marks beyond these pile up over the lines around. A letter of Latin, Greek or Cyrillic, a digit or a
 * sign takes four at most; a Burmese or Tibetan syllable, or a pointed Hebrew letter, up to eight.
 */
const PILED_MARKS =
  /(?:(?<=(?!\p{M})[\p{sc=Latin}\p{sc=Greek}\p{sc=Cyrillic}\p{sc=Common}](?:\p{M}[\u200C\u200D]?){4})|(?<=(?:\p{M}[\u200C\u200D]?){8}))[\p{M}\u200C\u200D]+/gu

/** The text with `as` in the place of each character that hides, reorders or piles up. */
export const replaceUnseen = (text: string, as: (character: string) => string): string =>
  text
    .replace(UNSEEN, (character: string, kept?: string) => kept ?? as(character))
    .replace(PILED_MARKS, (marks) => Array.from(marks, as).join(''))

const codeOf = (character: string): string =>
  `⟨U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}⟩`

/** So many blanks or codes in a row would push the rest of a name, its extension too, out of sight. */
const LONG_BLANK = /(?:\p{Zs}|⟨U\+[0-9A-F]+⟩){8,}/gu

const lengthOf = (run: string): number => run.match(/⟨[^⟩]+⟩|./gu)?.length ?? 0

/**
 * What reads as a whole quotation mark: the quotation marks but the apostrophe, and what is drawn as
 * two of them or as an angle quote. No class says so, hence the list. Any other sign is itself.
 * The voiced marks of Japanese and the double yod of Yiddish are themselves in their own script.
 */
const LIKE_A_QUOTE =
  /(?!['’])\p{Quotation_Mark}|(?<![\p{sc=Hira}\p{sc=Kana}])[\u3099\u309B\uFF9E]|(?<![\u05D0-\u05EA]\p{M}*)\u05F2(?!\p{M}*[\u05D0-\u05EA])|[`¨\u02BA\u02DD\u02EE\u02F5\u02F6\u05F4\u1CD3\u1FCD\u1FCE\u1FDD\u1FDE\u2033\u2034\u2036\u2037\u2057\u226A\u226B\u275B-\u2760\u276E\u276F\u27EA\u27EB\u3003\u300A\u300B\u{1F676}-\u{1F678}]/gu
/** A mark with no letter under it stands by itself, and may be drawn as a quote. */
const LOOSE_MARKS = /(?<![\p{L}\p{N}\p{M}\p{Emoji}\u200C\u200D])\p{M}+/gu
/** What is drawn as an apostrophe. One is what it is; two read as a double quote. */
const APOSTROPHE = String.raw`(?:\u0315|['’´\u02B9-\u02C1\u02C8-\u02CB\u02F4\u0374\u0384\u055A\u05F3\u07F4\u07F5\u144A\u16CC\u1FBD\u1FBF\u1FEF\u1FFD\u1FFE\u2032\u2035\uA78B\uA78C\uFF40])`
const PAIRED_APOSTROPHES = new RegExp(
  String.raw`${APOSTROPHE}(?:[\p{Zs}\p{M}\p{Default_Ignorable_Code_Point}]*${APOSTROPHE})+`,
  'gu',
)

/**
 * One value of a sentence. Anything but plain ASCII keeps its direction to itself: no list of the
 * scripts written right to left to fall behind.
 */
export const apart = (text: string): string =>
  /^[ -~]*$/.test(text) ? text : `\u2068${text}\u2069`

/** A file or folder name as it may be shown: nothing in it passes for another name. */
export const visible = (name: string): string =>
  replaceUnseen(name, codeOf).replace(LONG_BLANK, (run) => `⟨␣×${lengthOf(run)}⟩`)

/** A name without what would pass for a quote; `loose` says what stands for a mark by itself. */
const quoting = (name: string, loose: (marks: string) => string): string =>
  replaceUnseen(name.slice(0, 1000), () => '')
    .replace(LIKE_A_QUOTE, "'")
    .replace(LOOSE_MARKS, loose)
    .replace(PAIRED_APOSTROPHES, "'")
    .trim()

/** The name an agent gave itself, between the quotes of a sentence; empty when nothing is left. */
export const insideQuotes = (name: string): string => quoting(name, () => '')

/**
 * An account name or username inside a sentence: what hides in it, a loose mark too, shows as its
 * code, so that none passes for another. Only to be read: never saved, typed or compared.
 */
export const quotedName = (name: string, fallback: string): string =>
  quoting(visible(name), (marks) => Array.from(marks, codeOf).join('')) || fallback
