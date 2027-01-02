// Whether a folder is inside a linked git worktree, proved from both sides. Git is never run, and
// `commondir` is never read: a folder could write either to pass for part of another repository.
import { basename, dirname, join } from 'node:path'
import { readSmallFile } from './profile-rules.ts'
import { lstatOrNull } from './profiles.ts'
import { pointedAt, resolvePlace } from './real-path.ts'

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
 * The real path, or null when the pointer leads nowhere. Throws for a link on the way, and for
 * what is refused or cannot be read.
 */
function follow(path: string, from: string): string | null {
  const place = resolvePlace(path, from)
  if (!('linked' in place) || place.linked) {
    throw new Error('A git pointer cannot be followed')
  }
  return place.kind === 'there' ? place.path : null
}

function prove(root: string): Worktree | null {
  const pointer = lineOf(join(root, '.git'))
  if (!pointer?.startsWith('gitdir: ')) return null
  const gitDir = follow(pointedAt(root, root, pointer.slice('gitdir: '.length)), root)
  if (gitDir === null) return null
  const worktrees = dirname(gitDir)
  const dotGit = dirname(worktrees)
  if (basename(worktrees) !== 'worktrees' || basename(dotGit) !== '.git') return null
  const back = lineOf(join(gitDir, 'gitdir'))
  if (back === null) return null
  const named = pointedAt(root, gitDir, back)
  // The folders are compared, never the two `.git` files: a link there would make any two agree.
  if (basename(named) !== '.git' || follow(dirname(named), root) !== root) return null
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
