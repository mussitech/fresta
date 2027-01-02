// Where a path really leads, found one name at a time and never by asking the system to follow a
// link: following one can reach another computer or open a device, whoever put it there.
import { readlinkSync, realpathSync, type Stats } from 'node:fs'
import path, { type PlatformPath } from 'node:path'
import { codeOf } from './error-code.ts'
import { lstatOrNull } from './profiles.ts'

export type Place =
  | {
      readonly kind: 'there'
      /** The real path. */
      readonly path: string
      /** The way that was walked to it: no link is in it, and no name was corrected. */
      readonly walked: string
      /** Whether a link or junction was on the way. */
      readonly linked: boolean
      readonly directory: boolean
    }
  /** Certainly nothing there. `path` and `walked` are of the deepest part that is. */
  | {
      readonly kind: 'gone'
      readonly path: string
      readonly walked: string
      readonly linked: boolean
    }
  /**
   * `refused`: it leads to a network or device path, or through too many links, or is not absolute.
   * `unreadable`: the disk would not say. `reached` is where it leads, as far as is known.
   */
  | { readonly kind: 'refused' | 'unreadable'; readonly reached: string }

/** What is asked of the file system. None of these may follow a link that has not been read. */
export interface Disk {
  /** Null only when there is certainly nothing there; throws when it cannot tell. */
  readonly lstat: (path: string) => Pick<Stats, 'isDirectory' | 'isSymbolicLink'> | null
  readonly readlink: (path: string) => string
  /** Only ever given a path with no link in it, for the names as the disk writes them. */
  readonly realpath: (path: string) => string
}

const DISK: Disk = {
  lstat: lstatOrNull,
  readlink: (link) => readlinkSync(link),
  realpath: (real) => realpathSync.native(real),
}

/** As many as Linux follows. */
const MOST_LINKS = 40

/** The system's own form of a Windows path, which `resolve` would take for a folder. */
const ownForm = (text: string, paths: PlatformPath): boolean =>
  paths.sep === '\\' && /^[\\/]\?\?[\\/]/.test(text)

/**
 * Whether the text of a whole path says that opening it reaches another computer, which Windows
 * may sign in to as the person, or a device. On Windows that is any share but the one `from` is
 * on; elsewhere, `/net/`, which mounts whatever host is named.
 */
function reachesOut(from: string, target: string, paths: PlatformPath): boolean {
  if (paths.sep === '/') return /^(\/system\/volumes\/data)?\/net\//i.test(target)
  const { root } = paths.parse(target)
  // shortcut: a drive letter mapped to a share reads as a local drive; only a share the person
  // has already connected can be reached so. Ask Windows for the drive's type if that matters.
  return (
    /^\\\\[?.]\\/.test(root) ||
    (!/^[a-z]:\\$/i.test(root) &&
      root.toLowerCase() !== paths.parse(paths.resolve(from)).root.toLowerCase())
  )
}

/**
 * Where a pointer written in `base` leads, worked out without touching the disk. Throws for a
 * network or device path.
 */
export function pointedAt(
  folder: string,
  base: string,
  pointer: string,
  paths: PlatformPath = path,
): string {
  const target = paths.resolve(base, pointer)
  if (ownForm(pointer, paths) || reachesOut(folder, target, paths)) {
    throw new Error('A git pointer leads to a network or device path')
  }
  return target
}

/**
 * Where an absolute path leads. `from` is the folder that the caller is known to be in, whose
 * share, if it is on one, may be reached: never a path that a program only reported.
 */
export function resolvePlace(
  named: string,
  from: string,
  paths: PlatformPath = path,
  disk: Disk = DISK,
): Place {
  if (!paths.isAbsolute(named)) return { kind: 'refused', reached: named }
  const windows = paths.sep === '\\'
  const namesIn = (text: string): string[] =>
    text.split(paths.sep).filter((name) => name !== '' && name !== '.')
  let there = ''
  let names: string[] = []
  let reached = named
  let links = 0
  let directory = true
  let gone = false

  /**
   * Starts over from the root of an absolute path written in `base`; false when its text says it
   * reaches out. Windows works `..` out of the text; elsewhere the walk takes it as it comes.
   */
  const startAt = (base: string, text: string, rest: readonly string[]): boolean => {
    reached = paths.join(text, ...rest)
    if (ownForm(text, paths)) return false
    const target = windows ? paths.resolve(base, text) : text
    reached = paths.join(target, ...rest)
    if (reachesOut(from, target, paths)) return false
    there = paths.parse(target).root
    names = [...namesIn(target.slice(there.length)), ...rest]
    directory = true
    return true
  }

  try {
    if (!startAt('', named, [])) return { kind: 'refused', reached }
    for (let name = names.shift(); name !== undefined; name = names.shift()) {
      if (name === '..') {
        there = paths.dirname(there)
        directory = true
        continue
      }
      const next = paths.join(there, name)
      reached = paths.join(next, ...names)
      if (reachesOut(from, next, paths)) return { kind: 'refused', reached }
      const status = disk.lstat(next)
      if (status === null) {
        gone = true
        break
      }
      if (status.isSymbolicLink()) {
        links += 1
        if (links > MOST_LINKS) return { kind: 'refused', reached }
        const text = disk.readlink(next)
        if (windows || paths.isAbsolute(text)) {
          if (!startAt(there, text, names)) return { kind: 'refused', reached }
        } else names = [...namesIn(text), ...names]
        continue
      }
      directory = status.isDirectory()
      there = next
      // Nothing is inside a file, not even its `..`.
      if (!directory && names.length > 0) {
        gone = true
        break
      }
    }
    const found = { path: disk.realpath(there), walked: there, linked: links > 0 }
    return gone ? { kind: 'gone', ...found } : { kind: 'there', ...found, directory }
  } catch (error: unknown) {
    const code = codeOf(error)
    // Taken away while it was being looked at.
    return code === 'ENOENT' || code === 'ENOTDIR'
      ? { kind: 'gone', path: there, walked: there, linked: links > 0 }
      : { kind: 'unreadable', reached }
  }
}
