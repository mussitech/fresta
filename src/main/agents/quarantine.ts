/**
 * Marks a file as one that came from outside, as a browser marks its downloads, so that the system
 * warns before it runs it. Only for files from outside, never for what the browser writes for itself:
 * that is why the switch that marks all an app writes (LSFileQuarantineEnabled) stays off. The bytes
 * of the file do not change. Linux has no such mark.
 *
 * Electron marks its downloads only on Windows: on macOS Chromium leaves that to the switch.
 */
import { execFile, execFileSync } from 'node:child_process'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { codeOf } from '../error-code.ts'
import { AgentError } from './agent-error.ts'

const XATTR = '/usr/bin/xattr'
const LONGEST = 5000
/** What closing a profile or the browser waits, in all, for the marks still to be written. */
const CLOSING = 3000
/** So that the names of one call fit in what the system takes. */
const MOST_AT_ONCE = 500
const ZONE = '[ZoneTransfer]\r\nZoneId=3\r\n'
/** The zones of the internet and of restricted sites: one below them warns of nothing. */
const WARNS = /^ZoneId=[34]\s*$/m

/** Not written yet, in the order asked. `done` takes what went wrong, if anything did. */
interface Waiting {
  path: string
  done: (error?: unknown) => void
}

const waiting = new Set<Waiting>()
/** What the time to close ran out for. */
const late = new Set<string>()
let writing: Promise<void> | undefined

/** One call of the system at a time, for all that waits by then: many would start as many programs. */
function inTurn(path: string): Promise<void> {
  late.delete(path)
  const marked = new Promise<void>((resolve, reject) => {
    waiting.add({
      path,
      done: (error) => {
        if (error === undefined) resolve()
        else reject(asError(error))
      },
    })
  })
  writing ??= writeAll()
  return marked
}

async function writeAll(): Promise<void> {
  // Those asked together go together.
  await Promise.resolve()
  while (waiting.size > 0) {
    const batch = [...waiting].slice(0, MOST_AT_ONCE)
    const paths = batch.map(({ path }) => path)
    // The system may refuse even to start: the queue goes on.
    const errors = await markAll(paths).catch(
      (error: unknown) => new Map(paths.map((path) => [path, error])),
    )
    // Closing may have answered some of them meanwhile.
    for (const one of batch) if (waiting.delete(one)) one.done(errors.get(one.path))
  }
  writing = undefined
}

/** Once every mark asked so far is written: for the tests, which cannot see the queue. */
export const allMarked = (): Promise<unknown> => writing ?? Promise.resolve()

const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error('A mark was not written', { cause: error })

const report = (what: string, error: unknown): void => {
  console.error(`${what} was not marked as from outside:`, codeOf(error))
}

/**
 * A disk that cannot hold the mark does not lose the download: it is kept and handed over without
 * one, as Chromium does. One that `isUnmarked` names is not: closing could not wait for its mark.
 */
export function markDownload(path: string): Promise<void> {
  return inTurn(path).catch((error: unknown) => {
    report('A download', error)
  })
}

export const isUnmarked = (path: string): boolean => late.has(path)

/**
 * Writes, holding the browser, every mark still waiting, whoever asked: all within one limit, so
 * that closing several profiles waits no longer than closing one.
 */
export function markWaitingNow(): void {
  const all = [...waiting]
  waiting.clear()
  const deadline = Date.now() + CLOSING
  for (let from = 0; from < all.length; from += MOST_AT_ONCE) {
    const batch = all.slice(from, from + MOST_AT_ONCE)
    const errors = markAllNow(
      batch.map(({ path }) => path),
      deadline,
    )
    for (const { path, done } of batch) {
      const error = errors.get(path)
      if (codeOf(error) === 'ETIMEDOUT') late.add(path)
      done(error)
    }
  }
}

/** The same for one file that starts to wait as its profile is gone. */
export function markDownloadNow(path: string): void {
  const error = markAllNow([path], Date.now() + LONGEST).get(path)
  if (error !== undefined) report('A download', error)
}

/** For a copy, which is not sent without the mark: it can be made again. */
export function markAsFromOutside(path: string): Promise<void> {
  return inTurn(path).catch((error: unknown) => {
    report('A copy', error)
    // The error of the system names where the copy is.
    throw new AgentError(
      `"${basename(path)}" was not sent: the disk that holds the browser's data could not mark the copy as a file from outside. Tell the person.`,
    )
  })
}

const streamOf = (path: string): string => `${path}:Zone.Identifier`

const attributeOf = (paths: readonly string[]): string[] => {
  const now = Math.floor(Date.now() / 1000).toString(16)
  return ['-w', 'com.apple.quarantine', `0081;${now};Fresta;`, ...paths]
}

/** What went wrong, by file; nothing for those marked. */
type Errors = Map<string, unknown>

/** The one call writes what it can and fails for the rest, without saying which. */
const failedFor = (paths: readonly string[], code: unknown): Errors => {
  const error = Object.assign(new Error('xattr failed'), { code })
  return new Map(paths.map((path) => [path, error]))
}

/** What Chromium wrote says more, so it stays while it still warns. */
async function markStream(path: string): Promise<void> {
  // Writing the mark of a file that is gone would make an empty one.
  await stat(path)
  try {
    await writeFile(streamOf(path), ZONE, { flag: 'wx' })
  } catch (error: unknown) {
    if (codeOf(error) !== 'EEXIST') throw error
    if (!WARNS.test(await readFile(streamOf(path), 'utf8'))) await writeFile(streamOf(path), ZONE)
  }
}

function markStreamNow(path: string): void {
  statSync(path)
  try {
    writeFileSync(streamOf(path), ZONE, { flag: 'wx' })
  } catch (error: unknown) {
    if (codeOf(error) !== 'EEXIST') throw error
    if (!WARNS.test(readFileSync(streamOf(path), 'utf8'))) writeFileSync(streamOf(path), ZONE)
  }
}

const runXattr = (paths: readonly string[]): Promise<unknown> =>
  new Promise((resolve) => {
    execFile(XATTR, attributeOf(paths), { timeout: LONGEST }, (error) => {
      resolve(error === null ? undefined : error.code)
    })
  })

async function markAll(paths: readonly string[]): Promise<Errors> {
  const errors: Errors = new Map()
  if (process.platform === 'win32') {
    for (const path of paths) {
      await markStream(path).catch((error: unknown) => errors.set(path, error))
    }
  } else if (process.platform === 'darwin') {
    const code = await runXattr(paths)
    if (code === undefined) return errors
    if (paths.length === 1) return failedFor(paths, code)
    // One by one, to learn which: a copy that has its mark is sent.
    for (const path of paths) {
      const own = await runXattr([path])
      if (own !== undefined) errors.set(path, failedFor([path], own).get(path))
    }
  }
  return errors
}

/** `ETIMEDOUT` for what the deadline came before. A single write that never ends is not cut short. */
function markAllNow(paths: readonly string[], deadline: number): Errors {
  const errors: Errors = new Map()
  if (process.platform === 'win32') {
    for (const [index, path] of paths.entries()) {
      if (Date.now() >= deadline) {
        for (const [other, error] of failedFor(paths.slice(index), 'ETIMEDOUT')) {
          errors.set(other, error)
        }
        break
      }
      try {
        markStreamNow(path)
      } catch (error: unknown) {
        errors.set(path, error)
      }
    }
  } else if (process.platform === 'darwin') {
    const timeout = deadline - Date.now()
    if (timeout <= 0) return failedFor(paths, 'ETIMEDOUT')
    try {
      execFileSync(XATTR, attributeOf(paths), { stdio: 'ignore', timeout })
    } catch (error: unknown) {
      return failedFor(paths, codeOf(error))
    }
  }
  return errors
}
