// A joiner stays only where it changes what is seen: between emoji, beside a virama of an Indic
// script or of Burmese, and after an Arabic letter that would join the next one. The rest of what is
// not seen (controls, direction marks, blank letters) may hide or reorder what is read around it.

/** A letter of Devanagari to Sinhala, or of Burmese, with any mark it already has. */
const INDIC = String.raw`(?=\p{L})[\u0900-\u0DFF\u1000-\u109F]\p{M}*`
const VIRAMA = String.raw`[\u094D\u09CD\u0A4D\u0ACD\u0B4D\u0BCD\u0C4D\u0CCD\u0D4D\u0DCA\u1039\u103A]`
/** Letters of Arabic and Syriac that never join the one after: Joining_Type, which no class has. */
const ENDS_A_WORD_PART = String.raw`[\u0621-\u0625\u0627\u0629\u062F-\u0632\u0648\u0671-\u0677\u0688-\u0699\u06C0\u06C3-\u06CB\u06CD\u06CF\u06D2\u06D3\u06D5\u06EE\u06EF\u0710\u0715-\u0719\u071E\u0728\u072A\u072C\u072F\u074D\u0759-\u075B\u076B\u076C\u0771\u0773\u0774\u0778\u0779\u08AA-\u08AC\u08AE\u08B1\u08B2\u08B9]`
const CURSIVE = String.raw`(?=\p{L})[\p{sc=Arabic}\p{sc=Syriac}\p{sc=Nko}]`

const KEPT = [
  String.raw`(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D(?=\p{Extended_Pictographic})`,
  String.raw`(?<=${INDIC}${VIRAMA})[\u200C\u200D]`,
  String.raw`(?<=${INDIC})[\u200C\u200D](?=${VIRAMA})`,
  String.raw`(?<=(?!${ENDS_A_WORD_PART})${CURSIVE}\p{M}*)\u200C(?=${CURSIVE})`,
  String.raw`(?<=\p{Extended_Pictographic})\uFE0F`,
  String.raw`(?<=[0-9#*])\uFE0F(?=\u20E3)`,
  String.raw`(?<=\u{1F3F4})[\u{E0030}-\u{E007A}]{2,6}\u{E007F}`,
]
const UNSEEN = new RegExp(
  String.raw`(${KEPT.join('|')})|[\p{Cc}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800\uFFF9-\uFFFB]`,
  'gu',
)

/**
 * Marks beyond these pile up over the lines around. A letter of Latin, Greek or Cyrillic, a digit or
 * a sign takes four at most. A syllable of Burmese or Tibetan, or a Hebrew letter with its points and
 * accents, takes up to eight.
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
 * No class says what looks like a quote, so what may stand between quotes is what cannot be taken for
 * one: letters, marks, digits, emoji, spaces, ASCII, dashes, currencies, a few brackets and marks that
 * end a clause. Any other sign is an apostrophe there, and so is every other quotation mark.
 */
const NOT_PLAIN =
  /(?!['’])\p{Quotation_Mark}|[\u02BA\u02EE]|[^\p{L}\p{M}\p{N}\p{Emoji}\p{Zs}\p{Default_Ignorable_Code_Point}\p{Pd}\p{Pc}\p{Sc}\p{Terminal_Punctuation}\x20-\x7E’\u05F3·・¿¡（）【】]|`/gu
/** A mark with no letter under it stands by itself, and may be drawn as a quote. */
const LOOSE_MARKS = /(?<![\p{L}\p{N}\p{M}\p{Emoji}\u200C\u200D])\p{M}+/gu
/**
 * Two of these read as a double quote, whatever space or unseen character keeps them apart: the
 * apostrophes, the Hebrew geresh and the letters that are drawn like one.
 */
const PAIRED_APOSTROPHES =
  /['’\u02B9-\u02C1\u02C8-\u02CB\u05F3\uA78C](?:[\p{Zs}\p{Default_Ignorable_Code_Point}]*['’\u02B9-\u02C1\u02C8-\u02CB\u05F3\uA78C])+/gu

/** A name shown between the quotes of a sentence, which it must not seem to close. */
export const insideQuotes = (name: string): string =>
  name.replace(NOT_PLAIN, "'").replace(LOOSE_MARKS, '').replace(PAIRED_APOSTROPHES, "'")

/** A file or folder name as it may be shown: nothing in it passes for another name. */
export const visible = (name: string): string =>
  replaceUnseen(name, codeOf).replace(LONG_BLANK, (run) => `⟨␣×${lengthOf(run)}⟩`)
