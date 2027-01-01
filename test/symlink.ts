import { symlinkSync } from 'node:fs'

/** Creates a file symlink, returning false ONLY on Windows when SeCreateSymbolicLinkPrivilege is absent. */
export function trySymlinkFile(target: string, linkPath: string): boolean {
  try {
    symlinkSync(target, linkPath)
    return true
  } catch (error: unknown) {
    if (
      process.platform === 'win32' &&
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'EPERM'
    ) {
      return false
    }
    throw error
  }
}
