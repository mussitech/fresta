/**
 * Marks a file as one that came from outside, as a browser marks its downloads, so that the system
 * warns before it runs it. A copy has none of the marks of the file it was made from.
 */
import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'

export async function markAsFromOutside(path: string): Promise<void> {
  if (process.platform === 'win32') {
    await writeFile(`${path}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n')
  } else if (process.platform === 'darwin') {
    const now = Math.floor(Date.now() / 1000).toString(16)
    const mark = ['-w', 'com.apple.quarantine', `0081;${now};Fresta;`, path]
    await promisify(execFile)('/usr/bin/xattr', mark)
  }
}
