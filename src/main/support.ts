import { arch, homedir, release } from 'node:os'
import { app, clipboard, dialog, shell } from 'electron'
import { cleanReport, emailTo, SUPPORT_EMAIL } from '../shared/support.ts'
import { HIDDEN, QUIET } from './hidden.ts'
import { texts } from './language.ts'

const about = (): string =>
  `Fresta ${app.getVersion()}, ${process.platform} ${release()} ${arch()}, Electron ${process.versions.electron}`

/** Opens a message in the person's own email program. Nothing is sent from here. */
export const writeToSupport = (): Promise<void> =>
  shell.openExternal(emailTo('Fresta', `\n\n\n${about()}`))

async function offerReport(error: Error): Promise<void> {
  const words = texts().crash
  const report = `${about()}\n\n${cleanReport(error.stack ?? error.message, homedir())}`
  const { response } = await dialog.showMessageBox({
    type: 'error',
    message: words.title,
    detail: `${words.text(SUPPORT_EMAIL)}\n\n${report}`,
    buttons: [words.email, words.copy, words.close],
    defaultId: 0,
    cancelId: 2,
  })
  if (response === 1) await clipboard.writeText(report)
  if (response === 0) {
    await shell.openExternal(emailTo('Fresta: error', `${words.whatHappened}\n\n\n${report}`))
  }
}

/** An error nobody expected: the person sees it, and may tell about it by email. */
export function watchForErrors(): void {
  const seen = new Set<string>()
  let isAsking = false
  process.on('uncaughtException', (error) => {
    console.error('Uncaught', error)
    // Tests and background agents must not open a window over the work of the person.
    if (QUIET) app.exit(1)
    if (HIDDEN || isAsking || seen.has(error.message)) return
    seen.add(error.message)
    isAsking = true
    app
      .whenReady()
      .then(() => offerReport(error))
      .catch((failure: unknown) => {
        console.error('The error could not be reported:', failure)
      })
      .finally(() => {
        isAsking = false
      })
  })
}
