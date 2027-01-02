/**
 * A letter or a number in a circle or a badge. HTML text has its baseline rounded to a pixel, up to 1.5px
 * off centre at some screen scales; SVG text stays where it is put.
 */
export function Glyphs({ text }: { text: string }) {
  return (
    <span className="glyphs" data-text={text}>
      {/* Only its text is for a screen reader: the drawing would be one unnamed picture more. */}
      <svg role="none">
        <text x="50%" y="50%" dy="0.355em">
          {text}
        </text>
      </svg>
    </span>
  )
}
