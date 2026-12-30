import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * The name the person gave to the session that started this process, if any.
 * shortcut: only Claude Code, whose file about each session is not a documented one; without
 * it there is just no name. Add other programs once they keep one.
 */
export function sessionName(): string | null {
  const folder = process.env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude')
  try {
    const file = join(folder, 'sessions', `${process.ppid}.json`)
    const session = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    const { name, nameSource } = session
    return nameSource === 'user' && typeof name === 'string' && name !== '' ? name : null
  } catch {
    return null
  }
}
