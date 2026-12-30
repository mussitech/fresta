const TYPING_STEPS = 24
export const TYPING_PAUSE = 28

/** What a field holds after each step of typing: letter by letter, in larger steps if it is long. */
export function typedSteps(text: string): string[] {
  const letters = Array.from(text)
  const count = Math.min(letters.length, TYPING_STEPS)
  return Array.from({ length: count }, (_, index) =>
    letters.slice(0, Math.ceil((letters.length * (index + 1)) / count)).join(''),
  )
}
