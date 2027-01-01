import { writeSync } from 'node:fs'
import { app, dialog } from 'electron'
import { LANGUAGES, languageFrom } from '../shared/i18n/languages.ts'
import { HIDDEN, QUIET, STARTED_BY_AGENT } from './hidden.ts'

/**
 * Each of these takes away a wall between web pages and the computer. `--disable-setuid-sandbox`
 * is not one: Chromium then needs the other kind of sandbox, and does not start without it.
 */
const SANDBOX_OFF = [
  'no-sandbox',
  'no-zygote-sandbox',
  'single-process',
  'disable-gpu-sandbox',
  'disable-seccomp-filter-sandbox',
]

/** The launcher of the AppImage adds `--no-sandbox` by itself where the system refuses one. */
export const isSandboxOff = (): boolean =>
  SANDBOX_OFF.some((name) => app.commandLine.hasSwitch(name))

/** Says why, and ends. The settings stay unopened, so the language is the one of the system. */
export function refuseToRun(): void {
  writeSync(2, `Fresta does not run without its sandbox (${SANDBOX_OFF.join(', ')}).\n`)
  // Nobody asked for a window: tests, background agents and the agent that opened the browser.
  if (HIDDEN || QUIET || STARTED_BY_AGENT) {
    app.exit(1)
    return
  }
  // Before this, Linux only writes the message to the terminal.
  void app.whenReady().then(() => {
    const words = LANGUAGES[languageFrom(app.getLocale())].texts.sandbox
    dialog.showErrorBox(words.title, words.text)
    app.exit(1)
  })
}
