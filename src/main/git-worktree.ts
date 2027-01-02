// Whether a folder is inside a linked git worktree, proved from both sides. Git is never run, and
// `commondir` is never read: a folder could write either to pass for part of another repository.
import { lstatSync, readFileSync, realpathSync, type Stats } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { codeOf } from './error-code.ts'

export interface Worktree {
  /** The top folder of the worktree. */
  readonly root: string
  /** The top folder of the main checkout. */
  readonly main: string
}

const LONGEST_POINTER = 8192

/** The status of what is at the path, not of where a link leads; null when nothing is there. */
function statusOf(path: string): Stats | null {
  try {
    return lstatSync(path)
  } catch (error: unknown) {
    if (codeOf(error) === 'ENOENT') return null
    throw error
  }
}

/** The one line of a small regular file; null for anything else. */
function lineOf(path: string): string | null {
  const status = statusOf(path)
  if (!status?.isFile() || status.size > LONGEST_POINTER) return null
  const line = readFileSync(path, 'utf8').replace(/\r?\n$/, '')
  return line === '' || line.includes('\n') ? null : line
}

/** The real path, or null when the pointer leads nowhere. */
function follow(path: string): string | null {
  try {
    return realpathSync.native(path)
  } catch (error: unknown) {
    if (codeOf(error) === 'ENOENT' || codeOf(error) === 'ENOTDIR') return null
    throw error
  }
}

function prove(root: string): Worktree | null {
  const pointer = lineOf(join(root, '.git'))
  if (!pointer?.startsWith('gitdir: ')) return null
  const gitDir = follow(resolve(root, pointer.slice('gitdir: '.length)))
  if (gitDir === null) return null
  const worktrees = dirname(gitDir)
  const dotGit = dirname(worktrees)
  if (basename(worktrees) !== 'worktrees' || basename(dotGit) !== '.git') return null
  const back = lineOf(join(gitDir, 'gitdir'))
  if (back === null) return null
  const named = resolve(gitDir, back)
  // The folders are compared, never the two `.git` files: a link there would make any two agree.
  if (basename(named) !== '.git' || follow(dirname(named)) !== root) return null
  return { root, main: dirname(dotGit) }
}

/**
 * The linked worktree that a real folder is in; null for an ordinary folder, which includes a
 * submodule and whatever fails the proof. The nearest `.git` decides, as it does for git. Throws
 * when the disk cannot be read.
 */
export function linkedWorktree(folder: string): Worktree | null {
  for (let root = folder; ; root = dirname(root)) {
    if (statusOf(join(root, '.git')) !== null) return prove(root)
    if (dirname(root) === root) return null
  }
}
