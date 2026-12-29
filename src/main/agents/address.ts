import { randomBytes } from 'node:crypto'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const isWindows = process.platform === 'win32'

/** The file through which agents find the browser. Only this user can open it. */
export const socketPathFor = (userData: string): string =>
  join(userData, isWindows ? 'agents.pipe' : 'agents.sock')

/**
 * Where to connect. Any user of the computer can take the name of a Windows pipe, so there it is
 * another one on every start, and the file says which. The file goes away with the browser.
 * shortcut: after a crash the file stays until the next start; then the name could be taken by
 * another user. Needs a secret that both ends show.
 */
export const addressIn = (path: string): string => (isWindows ? readFileSync(path, 'utf8') : path)

/** Where to listen. Replaces what a crash left behind. */
export function newAddress(path: string): string {
  rmSync(path, { force: true })
  if (!isWindows) return path
  const address = `\\\\.\\pipe\\fresta-${randomBytes(16).toString('hex')}`
  writeFileSync(path, address, { mode: 0o600 })
  return address
}
