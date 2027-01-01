import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { allMarked } from '../src/main/agents/quarantine.ts'

/** Once what waited for a mark has run. */
export async function marked(): Promise<void> {
  await new Promise(setImmediate)
  await allMarked()
  await new Promise(setImmediate)
}

export const MARKED =
  process.platform === 'darwin' ? /;Fresta;/ : process.platform === 'win32' ? /ZoneId=3/ : /^$/

/** What the system was told of where the file came from; throws when it was told nothing. */
export function markOf(path: string): string {
  if (process.platform === 'win32') return readFileSync(`${path}:Zone.Identifier`, 'utf8')
  if (process.platform !== 'darwin') return ''
  return execFileSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', path], { encoding: 'utf8' })
}
