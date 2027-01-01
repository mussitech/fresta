// What emoji, and the scripts joined or stacked with a joiner, are written with stays. The rest of
// what is not seen (controls, direction marks, blank letters) may hide or reorder what is read
// around it.
const UNSEEN =
  /((?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D(?=\p{Extended_Pictographic})|(?<=[\u0900-\u0DFF\u1000-\u109F])[\u200C\u200D]|(?<=[\p{sc=Arabic}\p{sc=Syriac}\p{sc=Nko}\u064B-\u065F\u0670])\u200C(?=[\p{sc=Arabic}\p{sc=Syriac}\p{sc=Nko}])|(?<=\p{Extended_Pictographic})\uFE0F|(?<=[0-9#*])\uFE0F(?=\u20E3)|(?<=\u{1F3F4})[\u{E0030}-\u{E007A}]{2,6}\u{E007F})|[\p{Cc}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800\uFFF9-\uFFFB]/gu

/**
 * Marks beyond these pile up over the lines around. A syllable of Burmese or Tibetan, or a Hebrew
 * letter with its points and accents, takes fewer.
 */
const PILED_MARKS = /(?<=(?:\p{M}[\u200C\u200D]?){8})[\p{M}\u200C\u200D]+/gu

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

/** Whatever reads as a double quote, by itself. */
const DOUBLE_QUOTES =
  /(?!['‘’])\p{Quotation_Mark}|[\u02BA\u02DD\u02EE\u02F6\u05F4\u2033-\u2037\u3003]/gu
/** Two of these side by side read as one too: apostrophes, primes and accents that stand alone. */
const PAIRED_QUOTES =
  /['`\u00B4\u02B9\u02BB-\u02BD\u02C8\u02CA\u02CB\u055A\u2018\u2019\u201B\u2032\uFF07]{2,}/gu

/** A name shown between the quotes of a sentence, which it must not seem to close. */
export const insideQuotes = (name: string): string =>
  name
    // Nothing unseen, nor a hair of space, may keep two of them apart.
    .replace(/[\p{Default_Ignorable_Code_Point}\u2009\u200A]/gu, '')
    .replace(DOUBLE_QUOTES, "'")
    .replace(PAIRED_QUOTES, "'")

/** A file or folder name as it may be shown: nothing in it passes for another name. */
export const visible = (name: string): string =>
  replaceUnseen(name, codeOf).replace(LONG_BLANK, (run) => `⟨␣×${lengthOf(run)}⟩`)
