import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { AppImageUpdater, autoUpdater, DebUpdater } from 'electron-updater'
import { parseWebUrl } from '../shared/address.ts'
import type { UpdateState } from '../shared/types.ts'

const FIRST_CHECK = 15_000
const EVERY = 6 * 60 * 60_000

/** Squirrel only installs what an Apple certificate signed, and public builds have none. */
const BY_HAND = process.platform === 'darwin'

/** Says where the releases are. A copy that someone built for themselves may not have it. */
const FEED = join(process.resourcesPath, 'app-update.yml')

/** A page may refuse to close, and then there is no quit: after this long the restart is forgotten. */
const QUIT_WAIT = 30_000

/**
 * Waits up to a minute for the old process ($1) to end, then becomes the new one (the rest).
 * Every inherited file is closed first: the new one must not keep a debugging port of the old
 * one, nor what holds its AppImage mounted.
 */
const RESTART = [
  'pid=$1',
  'shift',
  'for ((i = 0; i < 600; i++)); do kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done',
  'kill -0 "$pid" 2>/dev/null && exit 1',
  'for path in /proc/$$/fd/*; do fd=${path##*/}; ((fd > 2)) && exec {fd}>&-; done',
  'exec "$@"',
].join('\n')

/** Where the AppRun of an AppImage puts folders of its own mount, which goes away with it. */
const MOUNTED = ['PATH', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR']

function withoutMount(env: NodeJS.ProcessEnv, mount: string): NodeJS.ProcessEnv {
  const kept = Object.entries(env).flatMap(([name, value]): [string, string | undefined][] => {
    // The next AppImage sets these itself.
    if (['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD'].includes(name)) return []
    if (!MOUNTED.includes(name)) return [[name, value]]
    const dirs = value
      ?.split(':')
      .filter((dir) => dir !== mount && !dir.startsWith(`${mount}/`))
      .join(':')
    // An empty LD_LIBRARY_PATH would mean the working folder.
    return dirs ? [[name, dirs]] : []
  })
  return Object.fromEntries(kept)
}

/** What starts `file` once this process has ended. */
function restarter(file: string): () => void {
  // Without the address this start came with: it is open already.
  const args = process.argv.slice(1).filter((arg) => parseWebUrl(arg) === null)
  const mount = autoUpdater instanceof AppImageUpdater ? process.env['APPDIR'] : undefined
  const env = mount === undefined ? process.env : withoutMount(process.env, mount)
  const cwd =
    mount !== undefined && process.cwd().startsWith(mount) ? app.getPath('home') : undefined
  return () => {
    // Not `app.relaunch`: what it starts may not gain privileges, so it can neither ask for the
    // password of the next update nor use the setuid sandbox.
    // `-p`: neither BASH_ENV nor an exported function of the environment gets into the script.
    spawn('/bin/bash', ['-p', '-c', RESTART, 'restart', String(process.pid), file, ...args], {
      detached: true,
      stdio: 'ignore',
      env,
      cwd,
    }).unref()
  }
}

/**
 * The library says a .deb was installed when its repair with `apt-get` succeeds, which it also
 * does after a refused password, with the old version still there. dpkg knows without root.
 */
function isInstalled(version: string): boolean {
  try {
    const found = execFileSync(
      '/usr/bin/dpkg-query',
      ['--show', '--showformat=${db:Status-Status} ${Version}', 'fresta'],
      // The window waits for this answer.
      { encoding: 'utf8', timeout: 10_000 },
    )
    return found === `installed ${version}`
  } catch {
    return false
  }
}

/** Looks for a newer release, brings it here, and installs it when the person says so. */
export class Updates {
  state: UpdateState
  readonly #publish: () => void
  readonly #onError = (error: Error): void => {
    console.error('Update:', error.message)
  }
  #firstTimer: NodeJS.Timeout | undefined
  #intervalTimer: NodeJS.Timeout | undefined
  #disposed = false
  /** Opens the new version, once it is installed and this one still has to quit. */
  #restart: (() => void) | undefined
  /** Gives up on a restart whose quit did not happen. */
  #forgetRestart: NodeJS.Timeout | undefined

  constructor(publish: () => void) {
    this.#publish = publish
    this.state = { step: autoUpdater.isUpdaterActive() && existsSync(FEED) ? 'idle' : 'off' }
    autoUpdater.logger = null
    autoUpdater.autoDownload = !BY_HAND
    // Closing the browser must not end in a question for the administrator password.
    autoUpdater.autoInstallOnAppQuit = !(autoUpdater instanceof DebUpdater)
    // The library would send a number that is always the same for this computer.
    autoUpdater.requestHeaders = { 'x-user-staging-id': '0' }
    autoUpdater.on('error', this.#onError)
  }

  /** Checks by itself from now on, for as long as `isWanted` says so. */
  watch(isWanted: () => boolean): void {
    if (this.#disposed) return
    clearTimeout(this.#firstTimer)
    clearInterval(this.#intervalTimer)
    const check = (): void => {
      if (!this.#disposed && isWanted()) void this.check()
    }
    this.#firstTimer = setTimeout(check, FIRST_CHECK)
    this.#intervalTimer = setInterval(check, EVERY)
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    clearTimeout(this.#firstTimer)
    clearInterval(this.#intervalTimer)
    this.#firstTimer = undefined
    this.#intervalTimer = undefined
    autoUpdater.off('error', this.#onError)
  }

  async check(): Promise<void> {
    if (this.#isDisposed() || !['idle', 'latest', 'failed'].includes(this.state.step)) return
    this.#set({ step: 'checking' })
    try {
      const found = await autoUpdater.checkForUpdates()
      if (this.#isDisposed()) return
      if (!found?.isUpdateAvailable) {
        this.#set({ step: 'latest' })
        return
      }
      const { version } = found.updateInfo
      if (!BY_HAND) {
        this.#set({ step: 'downloading', version })
        await found.downloadPromise
        if (this.#isDisposed()) return
      }
      this.#set({ step: BY_HAND ? 'by-hand' : 'ready', version, isAnnounced: true })
    } catch {
      this.#set({ step: 'failed' })
    }
  }

  /** The card leaves; the settings still offer the update. */
  putAway(): void {
    if (this.#disposed) return
    if ('isAnnounced' in this.state) this.#set({ ...this.state, isAnnounced: false })
  }

  /** Closes the browser and opens the new version. */
  install(): void {
    if (this.#disposed || this.state.step !== 'ready') return
    const { version } = this.state
    const giveUp = (): void => {
      this.#set({ step: 'by-hand', version, isAnnounced: true })
    }
    if (autoUpdater instanceof AppImageUpdater || autoUpdater instanceof DebUpdater) {
      // Not `quitAndInstall`: the library would open the new version of an AppImage while this one
      // is still saving the tabs, and that of a .deb with the arguments of this start.
      if (this.#restart === undefined) {
        // A .deb replaces this program: its path is the one from before the install.
        let file = autoUpdater instanceof DebUpdater ? process.execPath : process.env['APPIMAGE']
        autoUpdater.once('appimage-filename-updated', (path) => {
          file = path
        })
        const installed =
          autoUpdater.install(true) &&
          (!(autoUpdater instanceof DebUpdater) || isInstalled(version))
        if (!installed || file === undefined) {
          giveUp()
          return
        }
        this.#restart = restarter(file)
      }
      this.#quitInto(this.#restart)
      return
    }
    autoUpdater.once('error', giveUp)
    autoUpdater.quitAndInstall(true, true)
  }

  /** Starts the new version only if this one really quits. */
  #quitInto(restart: () => void): void {
    app.off('quit', restart)
    app.once('quit', restart)
    // The time counts from the latest press.
    clearTimeout(this.#forgetRestart)
    this.#forgetRestart = setTimeout(() => app.off('quit', restart), QUIT_WAIT).unref()
    app.quit()
  }

  #isDisposed(): boolean {
    return this.#disposed
  }

  #set(state: UpdateState): void {
    if (this.#disposed) return
    this.state = state
    this.#publish()
  }
}
