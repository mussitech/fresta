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
const ZONE = '[ZoneTransfer]\r\nZoneId=3\r\n'
/** The zones of the internet and of restricted sites: one below them warns of nothing. */
const WARNS = /^ZoneId=[34]\s*$/m

let last: Promise<unknown> = Promise.resolve()

/** One at a time, in the order asked: many at once would start as many programs. */
function inTurn(path: string): Promise<void> {
  const marked = last.then(() => mark(path))
  last = marked.catch(() => undefined)
  return marked
}

/** Once every mark asked so far is written: for the tests, which cannot see the queue. */
export const allMarked = (): Promise<unknown> => last

const report = (what: string, error: unknown): void => {
  console.error(`${what} was not marked as from outside:`, codeOf(error))
}

/**
 * A disk that cannot hold the mark does not lose the download: it is kept and handed over without
 * one, as Chromium does.
 */
export function markDownload(path: string): Promise<void> {
  return inTurn(path).catch((error: unknown) => {
    report('A download', error)
  })
}

/** The same, holding the browser: only for one still waiting as its profile closes. */
export function markDownloadNow(path: string): void {
  try {
    markNow(path)
  } catch (error: unknown) {
    report('A download', error)
  }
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

const attributeOf = (path: string): string[] => {
  const now = Math.floor(Date.now() / 1000).toString(16)
  return ['-w', 'com.apple.quarantine', `0081;${now};Fresta;`, path]
}

/** What Chromium wrote says more, so it stays while it still warns. */
async function mark(path: string): Promise<void> {
  if (process.platform === 'win32') {
    // Writing the mark of a file that is gone would make an empty one.
    await stat(path)
    try {
      await writeFile(streamOf(path), ZONE, { flag: 'wx' })
    } catch (error: unknown) {
      if (codeOf(error) !== 'EEXIST') throw error
      if (!WARNS.test(await readFile(streamOf(path), 'utf8'))) {
        await writeFile(streamOf(path), ZONE)
      }
    }
  } else if (process.platform === 'darwin') {
    await new Promise<void>((resolve, reject) => {
      execFile(XATTR, attributeOf(path), { timeout: LONGEST }, (error) => {
        if (error === null) resolve()
        else reject(Object.assign(new Error('xattr failed'), { code: error.code }))
      })
    })
  }
}

function markNow(path: string): void {
  if (process.platform === 'win32') {
    statSync(path)
    try {
      writeFileSync(streamOf(path), ZONE, { flag: 'wx' })
    } catch (error: unknown) {
      if (codeOf(error) !== 'EEXIST') throw error
      if (!WARNS.test(readFileSync(streamOf(path), 'utf8'))) writeFileSync(streamOf(path), ZONE)
    }
  } else if (process.platform === 'darwin') {
    execFileSync(XATTR, attributeOf(path), { stdio: 'ignore', timeout: LONGEST })
  }
}
