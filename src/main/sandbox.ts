import { writeSync } from 'node:fs'
import { app, dialog } from 'electron'
import { LANGUAGES, languageFrom } from '../shared/i18n/languages.ts'
import { SANDBOX_REFUSED } from '../shared/tools.ts'
import { HIDDEN, QUIET, STARTED_BY_AGENT } from './hidden.ts'

/**
 * Switches of Chromium that take away a wall between web content and the computer
 * (`sandbox/policy/switches.cc` and `content/public/common/content_switches.cc`, Chromium 156).
 * `--disable-setuid-sandbox`, `--disable-namespace-sandbox` and `--no-zygote` are not here: without
 * `--no-sandbox`, Chromium does not start when they leave it with no sandbox.
 */
const SANDBOX_OFF = [
  // No sandbox, or web content and the GPU's work inside the browser process, which has none.
  'no-sandbox',
  'single-process',
  'in-process-gpu',
  // One kind of process, or one layer of Linux, is left without it.
  'disable-gpu-sandbox',
  'disable-webnn-compiler-sandbox',
  'no-zygote-sandbox',
  'disable-seccomp-filter-sandbox',
  // Runs the named program in front of a process. On Linux the renderers and utilities then skip
  // the zygote, which is what puts them in a sandbox.
  'renderer-cmd-prefix',
  'utility-cmd-prefix',
  'gpu-launcher',
  'zygote-cmd-prefix',
]

/** The launcher of the AppImage adds `--no-sandbox` by itself where the system refuses one. */
function turnedOffBy(): string[] {
  const found = SANDBOX_OFF.filter((name) => app.commandLine.hasSwitch(name))
  // Linux: the GPU process then goes on without the sandbox that failed to start.
  if (app.commandLine.getSwitchValue('gpu-sandbox-failures-fatal') === 'no') {
    found.push('gpu-sandbox-failures-fatal=no')
  }
  return found
}

export const isSandboxOff = (): boolean => turnedOffBy().length > 0

/** Says why, and ends. The settings stay unopened, so the language is the one of the system. */
export function refuseToRun(): void {
  try {
    writeSync(2, `Fresta does not run without its sandbox (--${turnedOffBy().join(', --')}).\n`)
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
    dialog.showErrorBox(words.title, process.platform === 'linux' ? words.linux : words.text)
    app.exit(SANDBOX_REFUSED)
  })
}
