// What emoji and Indic scripts are written with stays. The rest of what is not seen (controls,
// direction marks, blank letters) may hide or reorder what is read around it.
const UNSEEN =
  /((?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D(?=\p{Extended_Pictographic})|(?<=[\u0900-\u0DFF])\u200D|(?<=\p{Extended_Pictographic})\uFE0F|(?<=[0-9#*])\uFE0F(?=\u20E3)|(?<=\u{1F3F4})[\u{E0030}-\u{E007A}]{2,6}\u{E007F})|[\p{Cc}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800\uFFF9-\uFFFB]/gu

/** More marks than a letter takes in any script, which pile up over the lines around. */
const PILED_MARKS = /(?<=(?:\p{M}\u200D?){4})[\p{M}\u200D]+/gu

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

/** A file or folder name as it may be shown: nothing in it passes for another name. */
export const visible = (name: string): string =>
  replaceUnseen(name, codeOf).replace(LONG_BLANK, (run) => `⟨␣×${lengthOf(run)}⟩`)
