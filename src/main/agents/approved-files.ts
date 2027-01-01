/**
 * Files an agent wants to send, and what keeps the yes of the person about those very files. A page
 * reads a file only when its form is sent, long after the yes: checking the file then is not possible,
 * and an open handle or a path can still end up with other content. So what was approved is copied at
 * once, from an open handle checked to be the file that was asked about, and the page gets the copy.
 */
import { constants, createWriteStream, rmSync, type BigIntStats } from 'node:fs'
import { mkdir, mkdtemp, open, realpath, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { AgentError } from './agent-error.ts'

export interface SentFile {
  readonly path: string
  /** Which file it was, and in what state. */
  readonly stamp: string
}

// A link put in its place is not followed, and a pipe does not make this wait. Windows has neither.
const AS_IT_IS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

const stampOf = ({ dev, ino, size, mtimeNs, ctimeNs }: BigIntStats): string =>
  [dev, ino, size, mtimeNs, ctimeNs].join(':')

const codeOf = (error: unknown): unknown =>
  typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined

/** The file behind a path an agent gave; says what is wrong before anyone is asked. */
export async function fileToSend(given: string): Promise<SentFile> {
  const refuse = (why: string): AgentError => new AgentError(`"${given}" ${why}`)
  const explain = (error: unknown): never => {
    const code = codeOf(error)
    throw refuse(
      code === 'EACCES' || code === 'EPERM'
        ? 'cannot be read: no access to it.'
        : 'does not exist: give the absolute path of a file.',
    )
  }
  const path = await realpath(given).catch(explain)
  const info = await stat(path, { bigint: true }).catch(explain)
  if (!info.isFile()) {
    throw refuse('is not a file (a folder cannot be sent): give the absolute path of a file.')
  }
  const handle = await open(path, AS_IT_IS).catch(explain)
  await handle.close()
  return { path, stamp: stampOf(info) }
}

const changed = (path: string): AgentError =>
  new AgentError(
    `"${path}" changed after the person was asked, so it was not sent. Call this again to ask about it as it is now.`,
  )

/** The copies of what the person approved, kept until the browser closes. */
export class ApprovedFiles {
  readonly #folder: string

  constructor(folder: string) {
    this.#folder = folder
    this.clear()
  }

  /** Copies in the same order; throws, sending nothing, if any file is not the one approved. */
  async copy(files: readonly SentFile[]): Promise<string[]> {
    await mkdir(this.#folder, { recursive: true, mode: 0o700 })
    const copies: string[] = []
    for (const { path, stamp } of files) {
      const handle = await open(path, AS_IT_IS).catch(() => {
        throw changed(path)
      })
      try {
        const isSame = async (): Promise<boolean> =>
          stampOf(await handle.stat({ bigint: true })) === stamp
        if (!(await isSame())) throw changed(path)
        const copy = join(await mkdtemp(join(this.#folder, 'f-')), basename(path))
        await pipeline(
          handle.createReadStream({ autoClose: false, start: 0 }),
          createWriteStream(copy, { flags: 'wx', mode: 0o600 }),
        )
        if (!(await isSame())) throw changed(path)
        copies.push(copy)
      } finally {
        await handle.close()
      }
    }
    return copies
  }

  clear(): void {
    try {
      rmSync(this.#folder, { recursive: true, force: true })
    } catch (error) {
      console.error('The copies of sent files were not removed:', codeOf(error))
    }
  }
}
