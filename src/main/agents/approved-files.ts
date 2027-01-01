/**
 * Files an agent wants to send. What leaves is the content that was approved: by the person, or by the
 * download it came in. A page reads a file only when its form is sent, long after that, so the content
 * is hashed when approved and copied right after, hashing what is copied: the page gets the copy only
 * when both are the same.
 *
 * Only content is compared. Dates do not tell it: on macOS opening a file moves its ctime (the system
 * writes an attribute on it), and any program can put the mtime back. Not seen: what is written to a
 * file before its hash is first taken, as by a program that writes over a download while it is being
 * saved or right after. Files are read in pieces, so that a big one freezes no window.
 */
import { createHash } from 'node:crypto'
import { constants, rmSync } from 'node:fs'
import { mkdir, mkdtemp, open, realpath, rm, stat } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { codeOf } from '../error-code.ts'
import { AgentError } from './agent-error.ts'

export interface SentFile {
  readonly path: string
  /** The hash of the content that was approved. */
  readonly stamp: string
}

// A link put in its place is not followed, and a pipe does not make this wait. Windows has neither.
const AS_IT_IS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
const PIECE = 1 << 20

const changed = (path: string): AgentError =>
  new AgentError(
    `"${path}" changed, so it was not sent. Call this again to ask about it as it is now.`,
  )

/** The real file behind a path an agent gave; says what is wrong before anyone is asked. */
export async function fileToSend(given: string): Promise<string> {
  const refuse = (why: string): AgentError => new AgentError(`"${given}" ${why}`)
  const explain = (error: unknown): never => {
    const code = codeOf(error)
    throw refuse(
      code === 'EACCES' || code === 'EPERM'
        ? 'cannot be read: no access to it.'
        : 'does not exist: give the absolute path of a file.',
    )
  }
  // A relative one would be found from the folder of the browser, not from the agent's.
  if (!isAbsolute(given)) {
    throw refuse('is not an absolute path: give the absolute path of a file.')
  }
  const path = await realpath(given).catch(explain)
  const info = await stat(path).catch(explain)
  if (!info.isFile()) {
    throw refuse('is not a file (a folder cannot be sent): give the absolute path of a file.')
  }
  const handle = await open(path, AS_IT_IS).catch(explain)
  await handle.close()
  return path
}

/** The hash of what the file holds now, written to `copy` too when one is given. */
export async function contentStamp(path: string, copy?: string): Promise<string> {
  const source = await open(path, AS_IT_IS).catch(() => {
    throw changed(path)
  })
  try {
    if (!(await source.stat()).isFile()) throw changed(path)
    const target = copy === undefined ? undefined : await open(copy, 'wx', 0o600)
    try {
      const hash = createHash('sha256')
      const buffer = Buffer.alloc(PIECE)
      for (;;) {
        const { bytesRead } = await source.read(buffer, 0, PIECE, null)
        if (bytesRead === 0) return hash.digest('hex')
        const piece = buffer.subarray(0, bytesRead)
        hash.update(piece)
        await target?.writeFile(piece)
      }
    } finally {
      await target?.close()
    }
  } finally {
    await source.close()
  }
}

/** The copies of what was approved, kept until the browser closes. */
export class ApprovedFiles {
  readonly #folder: string

  constructor(folder: string) {
    this.#folder = folder
    this.clear()
  }

  /** Copies in the same order; throws, leaving no copy, if any file is not the content approved. */
  async copy(files: readonly SentFile[]): Promise<string[]> {
    await mkdir(this.#folder, { recursive: true, mode: 0o700 })
    const folders: string[] = []
    try {
      const copies: string[] = []
      for (const { path, stamp } of files) {
        const folder = await mkdtemp(join(this.#folder, 'f-'))
        folders.push(folder)
        const copy = join(folder, basename(path))
        if ((await contentStamp(path, copy)) !== stamp) throw changed(path)
        copies.push(copy)
      }
      return copies
    } catch (error) {
      await Promise.all(
        folders.map((folder) =>
          rm(folder, { recursive: true, force: true }).catch((left: unknown) => {
            console.error('A copy of a file that was not sent was not removed:', codeOf(left))
          }),
        ),
      )
      throw error
    }
  }

  clear(): void {
    try {
      rmSync(this.#folder, { recursive: true, force: true })
    } catch (error) {
      console.error('The copies of sent files were not removed:', codeOf(error))
    }
  }
}
