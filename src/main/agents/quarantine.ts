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
/** What the closing of one profile, and the quit, may each hold the browser. */
const CLOSING = 3000
/** So that the names of one call fit in what the system takes. */
const MOST_AT_ONCE = 500
const ZONE = '[ZoneTransfer]\r\nZoneId=3\r\n'
/** The zones of the internet and of restricted sites: one below them warns of nothing. */
const WARNS = /^ZoneId=[34]\s*$/m

/** Not written yet, in the order asked. `done` takes what went wrong, if anything did. */
interface Waiting {
  path: string
  /** The profile the file is of: only its closing waits for it. */
  owner: object | undefined
  done: (error?: unknown) => void
}

const waiting = new Set<Waiting>()
/** What the time to close ran out for. */
const late = new Set<string>()
let writing: Promise<void> | undefined
/** How long files that ended after their profile closed have held the browser, since the start. */
let heldSinceClosed = 0

/** Once: closing may have answered it already. */
function answer(one: Waiting, error?: unknown): void {
  if (waiting.delete(one)) one.done(error)
}

/** One call of the system at a time, for all that waits by then: many would start as many programs. */
function inTurn(path: string, owner?: object): Promise<void> {
  late.delete(path)
  const marked = new Promise<void>((resolve, reject) => {
    waiting.add({
      path,
      owner,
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
    // The system may refuse even to start: the queue goes on.
    await markBatch(batch).catch((error: unknown) => {
      for (const one of batch) answer(one, error)
    })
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
export function markDownload(path: string, owner?: object): Promise<void> {
  return inTurn(path, owner).catch((error: unknown) => {
    report('A download', error)
  })
}

export const isUnmarked = (path: string): boolean => late.has(path)

/** Writes these now, holding the browser, as far as `CLOSING` from when it begins. */
function writeNow(taken: readonly Waiting[]): void {
  for (const one of taken) waiting.delete(one)
  const deadline = Date.now() + CLOSING
  for (let from = 0; from < taken.length; from += MOST_AT_ONCE) {
    const batch = taken.slice(from, from + MOST_AT_ONCE)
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

/** For a profile that closes. What others wait for is left as it is. */
export function markWaitingNow(owner: object): void {
  writeNow([...waiting].filter((one) => one.owner === owner))
}

/** At quit, before the profiles close: every mark still waiting, whether a profile has it or not. */
export function markAllWaitingNow(): void {
  writeNow([...waiting])
}

/**
 * The same for one file that starts to wait as its profile is gone. Once those have held the browser
 * for the time to close, the rest are marked in turn: the quit writes what still waits.
 */
export function markDownloadNow(path: string): void {
  const from = Date.now()
  const error = markAllNow([path], from + CLOSING - heldSinceClosed).get(path)
  heldSinceClosed += Date.now() - from
  if (codeOf(error) === 'ETIMEDOUT') void markDownload(path)
  else if (error !== undefined) report('A download', error)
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

const xattrError = (code: unknown): Error => Object.assign(new Error('xattr failed'), { code })

const failedFor = (paths: readonly string[], code: unknown): Errors =>
  new Map(paths.map((path) => [path, xattrError(code)]))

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

/** Answers each file as soon as its mark is known, so that a written one is never late. */
async function markBatch(batch: readonly Waiting[]): Promise<void> {
  if (process.platform === 'win32') {
    for (const one of batch) {
      if (!waiting.has(one)) continue
      await markStream(one.path).then(
        () => {
          answer(one)
        },
        (error: unknown) => {
          answer(one, error)
        },
      )
    }
  } else if (process.platform === 'darwin') {
    // The one call writes what it can and fails for the rest, without saying which.
    const code = await runXattr(batch.map(({ path }) => path))
    for (const one of batch) {
      if (code === undefined) answer(one)
      // One by one, to learn which: a copy that has its mark is sent.
      else if (waiting.has(one)) {
        const own = batch.length === 1 ? code : await runXattr([one.path])
        answer(one, own === undefined ? undefined : xattrError(own))
      }
    }
  } else {
    for (const one of batch) answer(one)
  }
}

const runXattrNow = (paths: readonly string[], deadline: number): unknown => {
  const timeout = deadline - Date.now()
  if (timeout <= 0) return 'ETIMEDOUT'
  try {
    execFileSync(XATTR, attributeOf(paths), { stdio: 'ignore', timeout })
    return undefined
  } catch (error: unknown) {
    return codeOf(error)
  }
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
    const code = runXattrNow(paths, deadline)
    if (code === undefined) return errors
    if (code === 'ETIMEDOUT' || paths.length === 1) return failedFor(paths, code)
    // One bad file fails the call: one by one, while there is time.
    for (const path of paths) {
      const own = runXattrNow([path], deadline)
      if (own !== undefined) errors.set(path, xattrError(own))
    }
  }
  return errors
}
