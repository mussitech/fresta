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
      // A .deb replaces this program: its path is the one from before the install.
      let file = autoUpdater instanceof DebUpdater ? process.execPath : process.env['APPIMAGE']
      autoUpdater.once('appimage-filename-updated', (path) => {
        file = path
      })
      if (!autoUpdater.install(true) || file === undefined) {
        giveUp()
        return
      }
      // Without the address this start came with: it is open already.
      const args = process.argv.slice(1).filter((arg) => parseWebUrl(arg) === null)
      app.relaunch({ execPath: file, args })
      app.quit()
      return
    }
    autoUpdater.once('error', giveUp)
    autoUpdater.quitAndInstall(true, true)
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
