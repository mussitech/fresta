// Whether a folder is inside a linked git worktree, proved from both sides. Git is never run, and
// `commondir` is never read: a folder could write either to pass for part of another repository.
import { realpathSync } from 'node:fs'
import path, { basename, dirname, join, parse, sep, type PlatformPath } from 'node:path'
import { readSmallFile } from './profile-rules.ts'
import { lstatOrNull } from './profiles.ts'

export interface Worktree {
  /** The top folder of the worktree. */
  readonly root: string
  /** The top folder of the main checkout. */
  readonly main: string
}

const LONGEST_POINTER = 8192

/** The one line of a small regular file; null for anything else. */
function lineOf(file: string): string | null {
  const line = readSmallFile(file, LONGEST_POINTER)?.replace(/\r?\n$/, '')
  return line === undefined || line === '' || line.includes('\n') ? null : line
}

/**
 * Where a pointer written in `base` leads, worked out without touching the disk. Throws for a
 * network or device path: opening one reaches another computer, which Windows may sign in to as
 * the person. On Windows that is any share but the one `folder` is on; elsewhere, `/net/`, which
 * mounts whatever host is named.
 */
export function pointedAt(
  folder: string,
  base: string,
  pointer: string,
  paths: PlatformPath = path,
): string {
  const target = paths.resolve(base, pointer)
  const { root } = paths.parse(target)
  // shortcut: a drive letter mapped to a share reads as a local drive; only a share the person
  // has already connected can be reached so. Ask Windows for the drive's type if that matters.
  const refused =
    paths.sep === '/'
      ? /^(\/system\/volumes\/data)?\/net\//i.test(target)
      : /^\\\\[?.]\\/.test(root) ||
        (!/^[a-z]:\\$/i.test(root) && root.toLowerCase() !== paths.parse(folder).root.toLowerCase())
  if (refused) throw new Error('A git pointer leads to a network or device path')
  return target
}

/**
 * The deepest part of a path that is there, looked at from its root one name at a time, so that no
 * link is ever followed; null when a link or junction is on the way.
 */
export function thereWithoutLinks(path: string): string | null {
  let there = parse(path).root
  for (const name of path.slice(there.length).split(sep).filter(Boolean)) {
    const next = join(there, name)
    const status = lstatOrNull(next)
    if (status === null) break
    if (status.isSymbolicLink()) return null
    there = next
  }
  return there
}

/** The real path, or null when the pointer leads nowhere. Throws for a link on the way. */
function follow(path: string): string | null {
  const there = thereWithoutLinks(path)
  if (there === null) throw new Error('A link on the way of a git pointer')
  return there === path ? realpathSync.native(path) : null
}

function prove(root: string): Worktree | null {
  const pointer = lineOf(join(root, '.git'))
  if (!pointer?.startsWith('gitdir: ')) return null
  const gitDir = follow(pointedAt(root, root, pointer.slice('gitdir: '.length)))
  if (gitDir === null) return null
  const worktrees = dirname(gitDir)
  const dotGit = dirname(worktrees)
  if (basename(worktrees) !== 'worktrees' || basename(dotGit) !== '.git') return null
  const back = lineOf(join(gitDir, 'gitdir'))
  if (back === null) return null
  const named = pointedAt(root, gitDir, back)
  // The folders are compared, never the two `.git` files: a link there would make any two agree.
  if (basename(named) !== '.git' || follow(dirname(named)) !== root) return null
  return { root, main: dirname(dotGit) }
}

/**
 * The linked worktree that a real folder is in; null for an ordinary folder, which includes a
 * submodule and whatever fails the proof. The nearest `.git` decides, as it does for git. Throws
 * when the disk cannot be read, when a pointer is refused, and for a repository nested in a
 * worktree of another: which of the two the agent works on is in doubt.
 */
export function linkedWorktree(folder: string): Worktree | null {
  let nearest: Worktree | null | undefined
  for (let root = folder; ; root = dirname(root)) {
    if (lstatOrNull(join(root, '.git')) !== null) {
      const proven = prove(root)
      if (nearest === undefined) nearest = proven
      else if (proven !== null && proven.main !== nearest?.main) {
        throw new Error('A repository nested in a linked worktree')
      }
    }
    if (dirname(root) === root) return nearest ?? null
  }
}
