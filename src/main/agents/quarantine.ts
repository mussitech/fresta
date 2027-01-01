/**
 * Marks a file as one that came from outside, as a browser marks its downloads, so that the system
 * warns before it runs it. Only for files from outside, never for what the browser writes for itself:
 * that is why the switch that marks all an app writes (LSFileQuarantineEnabled) stays off. The bytes
 * of the file do not change. Linux has no such mark.
 *
 * Electron marks its downloads only on Windows: on macOS Chromium leaves that to the switch.
 */
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { codeOf } from '../error-code.ts'
import { AgentError } from './agent-error.ts'

/**
 * A disk that cannot hold the mark does not lose the download: it is kept and handed over without
 * one, as Chromium does.
 */
export function markDownload(path: string): void {
  try {
    mark(path)
  } catch (error: unknown) {
    console.error('A download was not marked as from outside:', codeOf(error))
  }
}

/** For a copy, which is not sent without the mark: it can be made again. */
export function markAsFromOutside(path: string): void {
  try {
    mark(path)
  } catch (error: unknown) {
    console.error('A copy was not marked as from outside:', codeOf(error))
    // The error of the system names where the copy is.
    throw new AgentError(
      `"${basename(path)}" was not sent: the disk that holds the browser's data could not mark the copy as a file from outside. Tell the person.`,
    )
  }
}

// shortcut: holds the browser for the few milliseconds it takes, so that no file is seen or handed
// out before its mark; make it wait without blocking if a slow disk ever shows.
function mark(path: string): void {
  if (process.platform === 'win32') {
    try {
      // The one Chromium wrote says more, so it stays.
      writeFileSync(`${path}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n', { flag: 'wx' })
    } catch (error: unknown) {
      if (codeOf(error) !== 'EEXIST') throw error
    }
  } else if (process.platform === 'darwin') {
    const now = Math.floor(Date.now() / 1000).toString(16)
    const args = ['-w', 'com.apple.quarantine', `0081;${now};Fresta;`, path]
    execFileSync('/usr/bin/xattr', args, { stdio: 'ignore', timeout: 5000 })
  }
}
