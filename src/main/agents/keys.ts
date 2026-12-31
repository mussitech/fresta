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
  const upper = key.toUpperCase()
  const lower = key.toLowerCase()
  // Normalize unshifted letter chords (e.g. `Control+A` -> `key: "a"`) while preserving `Control+Shift+A`.
  const eventKey = !typed && (modifiers & 8) === 0 && /^[A-Z]$/.test(key) ? lower : key
  // Background pages never reach OS menu accelerators: map selectAll for Meta/Control+A everywhere,
  // and undo for Meta+Z everywhere plus Control+Z only off macOS so macOS Control+Z stays intact.
  const command =
    modifiers === 4
      ? EDIT_COMMANDS[lower]
      : modifiers === 2 && (lower === 'a' || platform !== 'darwin')
        ? EDIT_COMMANDS[lower]
        : undefined
  return {
    key: eventKey,
    code: /[A-Z]/.test(upper) ? `Key${upper}` : /\d/.test(key) ? `Digit${key}` : '',
    modifiers,
    windowsVirtualKeyCode: /[A-Z0-9]/.test(upper) ? upper.charCodeAt(0) : 0,
    ...(typed && { text: key }),
    ...(command && { commands: [command] }),
  }
}

/** Converts text into sequential CDP key events for widgets that handle keydown/beforeinput directly. */
export function keyStepsForText(text: string): KeyStep[] {
  const normalized = text.replace(/\r\n/g, '\n')
  const steps: KeyStep[] = []
  for (const char of normalized) {
    if (char === '\n' || char === '\r') {
      const enter = parseKey('Enter')
      if (enter) steps.push({ kind: 'key', press: enter })
      continue
    }
    if (char === '\t') {
      const tab = parseKey('Tab')
      if (tab) steps.push({ kind: 'key', press: tab })
      continue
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
    const parsed = parseKey(char)
    if (parsed !== null) {
      steps.push({ kind: 'key', press: parsed })
    } else {
      steps.push({ kind: 'text', text: char })
    }
  }
  return steps
}
