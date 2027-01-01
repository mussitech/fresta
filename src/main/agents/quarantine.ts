/**
 * Marks a file as one that came from outside, as a browser marks its downloads, so that the system
 * warns before it runs it. A copy has none of the marks of the file it was made from.
 */
import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { promisify } from 'node:util'
import { codeOf } from '../error-code.ts'
import { AgentError } from './agent-error.ts'

export async function markAsFromOutside(path: string): Promise<void> {
  await mark(path).catch((error: unknown) => {
    console.error('A copy was not marked as from outside:', codeOf(error))
    // The error of the system names where the copy is.
    throw new AgentError(
      `"${basename(path)}" was not sent: the disk that holds the browser's data could not mark the copy as a file from outside. Tell the person.`,
    )
  })
}

async function mark(path: string): Promise<void> {
  if (process.platform === 'win32') {
    await writeFile(`${path}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n')
  } else if (process.platform === 'darwin') {
    const now = Math.floor(Date.now() / 1000).toString(16)
    const args = ['-w', 'com.apple.quarantine', `0081;${now};Fresta;`, path]
    await promisify(execFile)('/usr/bin/xattr', args)
  }
}
