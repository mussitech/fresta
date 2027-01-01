import { writeSync } from 'node:fs'
import { app, dialog } from 'electron'
import { LANGUAGES, languageFrom } from '../shared/i18n/languages.ts'
import { SANDBOX_REFUSED } from '../shared/tools.ts'
import { HIDDEN, QUIET, STARTED_BY_AGENT } from './hidden.ts'
import { sandboxOffBy } from './sandbox-rules.ts'

/** The launcher of the AppImage adds `--no-sandbox` by itself where the system refuses one. */
const turnedOffBy = (): string[] => sandboxOffBy(app.commandLine)

export const isSandboxOff = (): boolean => turnedOffBy().length > 0

/** Says why, and ends. The settings stay unopened, so the language is the one of the system. */
export function refuseToRun(): void {
  // Names from our own lists, never the text of the command line.
  const options = `--${turnedOffBy().join(', --')}`
  try {
    writeSync(2, `Fresta does not run without its sandbox (${options}).\n`)
  } catch {
    // A closed or full stderr must not keep the browser running.
  }
  // Nobody asked for a window: tests, background agents and the agent that opened the browser.
  if (HIDDEN || QUIET || STARTED_BY_AGENT) {
    app.exit(SANDBOX_REFUSED)
    return
  }
  // Before this, Linux only writes the message to the terminal.
  void app.whenReady().then(() => {
    const words = LANGUAGES[languageFrom(app.getLocale())].texts.sandbox
    dialog.showErrorBox(
      words.title,
      (process.platform === 'linux' ? words.linux : words.text)(options),
    )
    app.exit(SANDBOX_REFUSED)
  })
}
