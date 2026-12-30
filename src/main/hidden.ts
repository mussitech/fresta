import { app } from 'electron'

/** `--hidden` runs the browser without showing any window, for tests and background agents. */
export const HIDDEN = app.commandLine.hasSwitch('hidden')

/** An agent opened the browser: the window must not come to the front of the person's work. */
export const STARTED_BY_AGENT = app.commandLine.hasSwitch('started-by-agent')

/** For tests: what their agents ask must not reach the person at this computer. */
export const QUIET = app.commandLine.hasSwitch('quiet')
