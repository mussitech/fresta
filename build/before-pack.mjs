import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

/** Builds the program that asks Windows Hello, with the compiler that comes with Windows. */
export default function beforePack({ electronPlatformName }) {
  if (electronPlatformName !== 'win32') return
  if (process.platform !== 'win32') {
    console.warn('Built outside Windows: this copy asks on screen instead of using Windows Hello.')
    return
  }
  const folder = join('dist', 'windows')
  mkdirSync(folder, { recursive: true })
  execFileSync(
    join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    [
      '/nologo',
      '/target:winexe',
      '/platform:x64',
      '/warnaserror',
      `/out:${join(folder, 'PersonCheck.exe')}`,
      join('build', 'windows', 'PersonCheck.cs'),
    ],
    { stdio: 'inherit' },
  )
}
