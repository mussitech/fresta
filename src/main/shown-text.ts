// Text that a program chose, as a screen or a notification may show it: nothing in it hides or
// reorders what is around it, and none is long enough to push the rest out of sight. Only to be
// read: what is matched or stored is the text as it came.
import { cleanName } from '../shared/profiles.ts'
import { visible } from '../shared/unseen.ts'
import { shortFolder } from './short-folder.ts'

const LONGEST_SESSION = 60
const LONGEST_PATH = 200
const PATH_START = 80

export const shownSession = (name: string | null): string | null =>
  name === null ? null : cleanName(name, LONGEST_SESSION)

/** A long path keeps its start and its end. */
function shortened(path: string): string {
  const characters = Array.from(path)
  if (characters.length <= LONGEST_PATH) return path
  const start = characters.slice(0, PATH_START).join('')
  return `${start}…${characters.slice(PATH_START + 1 - LONGEST_PATH).join('')}`
}

/** What hides shows as its code. Cut before it is cleaned, and again for what the codes add. */
export const shownPath = (path: string): string => shortened(visible(shortened(path)))

/** The `short` of a folder, as every list and card carries it. */
export const shownShort = (folder: string): string => shownPath(shortFolder(folder))
