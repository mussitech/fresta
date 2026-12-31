import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, dialog, systemPreferences, type BrowserWindow } from 'electron'
import { texts } from '../language.ts'

/** What the system said about the person. `unknown` is a system that has no way to ask. */
type Answer = 'confirmed' | 'refused' | 'unknown'

/** With it the accounts of the person cannot be read, so tests have nothing to protect. */
const HAS_TEST_KEYCHAIN =
  process.platform === 'darwin' && app.commandLine.hasSwitch('use-mock-keychain')

/** How a program ended, or null when it did not run to its end. */
const exitCodeOf = (program: string, args: string[]): Promise<number | null> =>
  new Promise((done) => {
    const child = execFile(program, args, () => {
      done(child.exitCode)
    })
  })

async function askMac(account: string): Promise<Answer> {
  if (!systemPreferences.canPromptTouchID()) return 'unknown'
  return systemPreferences.promptTouchID(texts().personCheck.reason(account)).then(
    () => 'confirmed',
    () => 'refused',
  )
}

/** Windows Hello: face, fingerprint or PIN. See build/windows/PersonCheck.cs. */
async function askWindows(window: BrowserWindow, account: string): Promise<Answer> {
  const program = join(process.resourcesPath, 'PersonCheck.exe')
  if (!existsSync(program)) return 'unknown'
  const handle = window.getNativeWindowHandle()
  const id = handle.length === 8 ? handle.readBigUInt64LE() : handle.readUInt32LE()
  const code = await exitCodeOf(program, [String(id), texts().personCheck.question(account)])
  if (code === 0) return 'confirmed'
  return code === 2 ? 'unknown' : 'refused'
}

/** polkit: the password of the person, or their fingerprint. Only the .deb brings the rule it needs. */
async function askLinux(): Promise<Answer> {
  const action = 'tech.mussi.fresta.see-password'
  if (!existsSync(`/usr/share/polkit-1/actions/tech.mussi.fresta.policy`)) return 'unknown'
  // The time it started tells this process from a later one with the same number.
  const stat = readFileSync('/proc/self/stat', 'utf8')
  const started = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? ''
  const self = [process.pid, started, process.getuid?.()].join(',')
  const code = await exitCodeOf('pkcheck', [
    '--action-id',
    action,
    '--process',
    self,
    '--allow-user-interaction',
  ])
  if (code === 0) return 'confirmed'
  // 1 and 3 are a "no". Anything else is a desktop that cannot ask.
  return code === 1 || code === 3 ? 'refused' : 'unknown'
}

function askSystem(window: BrowserWindow, account: string): Promise<Answer> {
  if (process.platform === 'darwin') return askMac(account)
  return process.platform === 'win32' ? askWindows(window, account) : askLinux()
}

/** Whether whoever is at the computer is its owner, as far as the system can tell. */
export async function isOwner(window: BrowserWindow, account: string): Promise<boolean> {
  if (window.isDestroyed()) return false
  if (HAS_TEST_KEYCHAIN) return true
  const answer = await askSystem(window, account)
  if (answer !== 'unknown') return answer === 'confirmed'
  if (window.isDestroyed()) return false
  const words = texts().personCheck
  const { response } = await dialog.showMessageBox(window, {
    type: 'warning',
    message: words.question(account),
    detail: words.unprotected,
    buttons: [words.go, texts().common.cancel],
    defaultId: 1,
    cancelId: 1,
  })
  return response === 0
}
