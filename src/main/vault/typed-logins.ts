import { ipcMain, type IpcMainEvent } from 'electron'
import type { TypedLogin } from './login-desk.ts'

/** A sign-in the site has not accepted yet is forgotten after this long. */
const KEEP = 60_000

/** Hears from the pages about sign-ins the person typed, and tells once the site let them in. */
export function hearTypedLogins(
  isPersonTyping: (page: number) => boolean,
  onLogin: (login: TypedLogin, page: number) => void,
): void {
  const typed = new Map<number, TypedLogin & { at: number }>()
  ipcMain.on(
    'page-login',
    (event: IpcMainEvent, raw: Record<keyof TypedLogin | 'isHint', unknown>) => {
      // The page's address comes from the browser, never from the message.
      const origin = event.senderFrame?.origin
      const isWeb = origin !== undefined && /^https?:/.test(origin)
      if (!isWeb || !isPersonTyping(event.sender.id)) return
      const { id } = event.sender
      const before = typed.get(id)
      // Something else sent right after a sign-in does not take its place.
      if (raw.isHint === true && before?.password && Date.now() - before.at < KEEP) return
      const typedBefore = before?.origin === origin ? before.username : ''
      typed.set(id, {
        origin,
        username: String(raw.username).slice(0, 320) || typedBefore,
        password: String(raw.password).slice(0, 1000),
        // Never offered by itself.
        at: raw.isHint === true ? 0 : Date.now(),
      })
    },
  )
  ipcMain.on('page-login-passed', (event) => {
    const login = typed.get(event.sender.id)
    if (!login) return
    typed.delete(event.sender.id)
    if (Date.now() - login.at < KEEP) onLogin(login, event.sender.id)
    // The password step may still come, and then without the email in sight.
    if (login.password === '') typed.set(event.sender.id, { ...login, at: 0 })
  })
}
