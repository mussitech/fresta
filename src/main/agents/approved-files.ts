/**
 * Files an agent wants to send. What leaves is the content that was approved: by the person, or by the
 * download it came in. A page reads a file only when its form is sent, long after that, and the file
 * may change meanwhile, so a private copy is made, hashing what is copied: one for each question,
 * which the card shows and the page is given.
 *
 * Only content is compared. Dates do not tell it: on macOS opening a file moves its ctime (the system
 * writes an attribute on it), and any program can put the mtime back. Not seen: what is written to a
 * file before its hash is first taken, as by a program that writes over a download while it is being
 * saved or right after. Files are read in pieces, so that a big one freezes no window.
 */
import { createHash } from 'node:crypto'
import { constants, rmSync } from 'node:fs'
import { mkdir, mkdtemp, open, realpath, rm, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { codeOf } from '../error-code.ts'
import { AgentError } from './agent-error.ts'
import { markAsFromOutside } from './quarantine.ts'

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

/** The browser's data folder, of which an agent sends only what it downloaded, as it arrived. */
export interface OwnData {
  readonly folder: string
  readonly arrivalStamp: (path: string) => Promise<string | undefined>
}

/** `path` with its links followed, as far as there is something there. */
const followed = (path: string): Promise<string> =>
  realpath(path).catch(() => (dirname(path) === path ? path : followed(dirname(path))))

/**
 * Whether `path` is `folder` or in it. Folders are told apart by what they are, not by their names:
 * another case, spelling of an accent or way there (a link, a macOS firmlink) does not get past.
 */
async function isWithin(path: string, folder: string): Promise<boolean> {
  const own = await stat(folder, { bigint: true })
  for (let at = path; ; at = dirname(at)) {
    const info = await stat(at, { bigint: true }).catch(() => undefined)
    if (info?.dev === own.dev && info.ino === own.ino) return true
    if (dirname(at) === at) return false
  }
}

/** The real file behind a path an agent gave; says what is wrong before anyone is asked. */
export async function fileToSend(given: string, own: OwnData): Promise<string> {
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
  // Before anything is said of what is there, or not, in the browser's own folder.
  const found = await followed(given)
  if (await isWithin(found, own.folder)) {
    const arrived = await own.arrivalStamp(found)
    if (arrived === undefined || arrived !== (await contentStamp(found).catch(() => undefined))) {
      throw refuse('cannot be sent: it is in the folder where the browser keeps its own data.')
    }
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

  /**
   * Copies in the same order; throws, leaving no copy, if any file is not the content approved.
   * One that the person may open from the card `isShown` is marked as the system marks downloads.
   */
  copy(files: readonly SentFile[], { isShown = false } = {}): Promise<string[]> {
    const stamps = new Map(files.map(({ path, stamp }) => [path, stamp]))
    return this.#into(
      files.map(({ path }) => path),
      async (path, copy) => {
        if ((await contentStamp(path, copy)) !== stamps.get(path)) throw changed(path)
        if (isShown) await markAsFromOutside(copy)
        return copy
      },
    )
  }

  async discard(copies: readonly string[]): Promise<void> {
    await this.#remove(copies.map((copy) => dirname(copy)))
  }

  /** Each file gets a folder of its own, so that its name stays. None stays if one fails. */
  async #into(
    paths: readonly string[],
    make: (path: string, copy: string) => Promise<string>,
  ): Promise<string[]> {
    await mkdir(this.#folder, { recursive: true, mode: 0o700 })
    const folders: string[] = []
    try {
      const made: string[] = []
      for (const path of paths) {
        const folder = await mkdtemp(join(this.#folder, 'f-'))
        folders.push(folder)
        made.push(await make(path, join(folder, basename(path))))
      }
      return made
    } catch (error) {
      await this.#remove(folders)
      throw error
    }
  }

  async #remove(folders: readonly string[]): Promise<void> {
    await Promise.all(
      folders.map((folder) =>
        // Windows keeps a file open for a moment after who read it is done.
        rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(
          (left: unknown) => {
            console.error('A copy of a file that was not sent was not removed:', codeOf(left))
          },
        ),
      ),
    )
  }

  clear(): void {
    try {
      rmSync(this.#folder, { recursive: true, force: true })
    } catch (error) {
      console.error('The copies of sent files were not removed:', codeOf(error))
    }
  }
}
