import { homedir } from 'node:os'
import { sep } from 'node:path'

/** `~/…` for the home folder and what is in it, as the screens show a folder. */
export function shortFolder(path: string): string {
  const home = homedir()
  const isHome = path === home || path.startsWith(home + sep)
  return isHome ? `~${path.slice(home.length)}` : path
}
