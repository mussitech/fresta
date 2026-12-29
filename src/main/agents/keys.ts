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

export interface KeyPress {
  key: string
  code: string
  modifiers: number
  windowsVirtualKeyCode: number
  text?: string
  commands?: string[]
}

/** Reads a key such as `Enter`, `a` or `Control+Shift+K`; null when it is not one. */
export function parseKey(input: string): KeyPress | null {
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
  const command = modifiers === 4 ? EDIT_COMMANDS[key.toLowerCase()] : undefined
  return {
    key,
    code: /[A-Z]/.test(upper) ? `Key${upper}` : /\d/.test(key) ? `Digit${key}` : '',
    modifiers,
    windowsVirtualKeyCode: /[A-Z0-9]/.test(upper) ? upper.charCodeAt(0) : 0,
    ...(typed && { text: key }),
    ...(command && { commands: [command] }),
  }
}
