import { AgentError } from './agent-error.ts'

export const MAX_KEYSTROKE_TEXT_LENGTH = 256

const NAMED: Record<string, { code: number; text?: string }> = {
  Enter: { code: 13, text: '\r' },
  Tab: { code: 9 },
  Escape: { code: 27 },
  Backspace: { code: 8 },
  Delete: { code: 46 },
  Space: { code: 32, text: ' ' },
  ArrowLeft: { code: 37 },
  ArrowUp: { code: 38 },
  ArrowRight: { code: 39 },
  ArrowDown: { code: 40 },
  Home: { code: 36 },
  End: { code: 35 },
  PageUp: { code: 33 },
  PageDown: { code: 34 },
}
const MODIFIERS: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 }
/** macOS runs these through the menu, which a page in the background never reaches. */
const EDIT_COMMANDS: Record<string, string> = { a: 'selectAll', z: 'undo' }
const PUNCTUATION: Record<string, { code: string; vk: number; modifiers?: number }> = {
  '-': { code: 'Minus', vk: 189 },
  '.': { code: 'Period', vk: 190 },
  '/': { code: 'Slash', vk: 191 },
  ',': { code: 'Comma', vk: 188 },
  ':': { code: 'Semicolon', vk: 186, modifiers: 8 },
  ';': { code: 'Semicolon', vk: 186 },
  '+': { code: 'Equal', vk: 187, modifiers: 8 },
  '=': { code: 'Equal', vk: 187 },
}

/** What the page itself takes for copy, cut or paste: on macOS only a cut, the rest is the menu's. */
function isClipboard(key: string, modifiers: number, platform: NodeJS.Platform): boolean {
  if (key === 'delete') return modifiers === 8
  if (platform === 'darwin') return false
  // With Shift only the paste is one still.
  return (modifiers === 2 && ['c', 'x', 'v'].includes(key)) || (modifiers === 10 && key === 'v')
}

export interface KeyPress {
  key: string
  code: string
  modifiers: number
  windowsVirtualKeyCode: number
  text?: string
  commands?: string[]
}

export type KeyStep = { kind: 'key'; press: KeyPress } | { kind: 'text'; text: string }

/** Reads a key such as `Enter`, `a` or `Control+Shift+K`; null when it is not one. */
export function parseKey(
  input: string,
  platform: NodeJS.Platform = process.platform,
): KeyPress | null {
  const parts = input === '+' ? ['+'] : input.split('+')
  const key = parts.pop() ?? ''
  let modifiers = 0
  for (const part of parts) {
    const bit = MODIFIERS[part]
    if (bit === undefined) return null
    modifiers |= bit
  }
  if (isClipboard(key.toLowerCase(), modifiers, platform)) {
    throw new AgentError(
      "Agents do not copy, cut or paste: the clipboard is the person's. Use type_text to write.",
    )
  }
  const typed = (modifiers & ~8) === 0
  if (Object.hasOwn(NAMED, key)) {
    const named = NAMED[key]
    if (!named) return null
    return {
      key: key === 'Space' ? ' ' : key,
      code: key,
      modifiers,
      windowsVirtualKeyCode: named.code,
      ...(named.text && typed && { text: named.text }),
    }
  }
  if (!/^.$/u.test(key)) return null
  const isAsciiLetter = /^[a-zA-Z]$/.test(key)
  const isAsciiDigit = /^[0-9]$/.test(key)
  const upper = isAsciiLetter ? key.toUpperCase() : key
  const lower = isAsciiLetter ? key.toLowerCase() : key
  // Normalize unshifted letter chords (e.g. `Control+A` -> `key: "a"`) while preserving `Control+Shift+A`.
  const eventKey = !typed && (modifiers & 8) === 0 && /^[A-Z]$/.test(key) ? lower : key
  // Background pages never reach OS menu accelerators: map selectAll for Meta/Control+A everywhere,
  // and undo for Meta+Z everywhere plus Control+Z only off macOS so macOS Control+Z stays intact.
  const command = !isAsciiLetter
    ? undefined
    : modifiers === 4
      ? EDIT_COMMANDS[lower]
      : modifiers === 2 && (lower === 'a' || platform !== 'darwin')
        ? EDIT_COMMANDS[lower]
        : undefined
  return {
    key: eventKey,
    code: isAsciiLetter ? `Key${upper}` : isAsciiDigit ? `Digit${key}` : '',
    modifiers,
    windowsVirtualKeyCode: isAsciiLetter || isAsciiDigit ? upper.charCodeAt(0) : 0,
    ...(typed && { text: key }),
    ...(command && { commands: [command] }),
  }
}

/** Converts text into sequential CDP key events for widgets that handle keydown/beforeinput directly. */
export function keyStepsForText(text: string): KeyStep[] {
  const steps: KeyStep[] = []
  for (const char of text) {
    const codePoint = char.codePointAt(0)
    if (
      codePoint !== undefined &&
      (codePoint < 0x20 ||
        (codePoint >= 0x7f && codePoint <= 0x9f) ||
        codePoint === 0x2028 ||
        codePoint === 0x2029)
    ) {
      throw new AgentError(
        'Control characters like Tab or Enter are not allowed in keystroke text; use press_key or submit: true.',
      )
    }
    if (steps.length >= MAX_KEYSTROKE_TEXT_LENGTH) {
      throw new AgentError(
        `Keystroke text is too long (maximum ${MAX_KEYSTROKE_TEXT_LENGTH} characters).`,
      )
    }
    if (char === ' ') {
      const space = parseKey('Space')
      if (space) steps.push({ kind: 'key', press: space })
      continue
    }
    const punct = Object.hasOwn(PUNCTUATION, char) ? PUNCTUATION[char] : undefined
    if (punct !== undefined) {
      steps.push({
        kind: 'key',
        press: {
          key: char,
          code: punct.code,
          modifiers: punct.modifiers ?? 0,
          windowsVirtualKeyCode: punct.vk,
          text: char,
        },
      })
      continue
    }
    if (/^[A-Z]$/.test(char)) {
      const shifted = parseKey(`Shift+${char}`)
      if (shifted !== null) {
        steps.push({ kind: 'key', press: shifted })
        continue
      }
    } else if (/^[a-z0-9]$/.test(char)) {
      const parsed = parseKey(char)
      if (parsed !== null) {
        steps.push({ kind: 'key', press: parsed })
        continue
      }
    }
    steps.push({ kind: 'text', text: char })
  }
  return steps
}
