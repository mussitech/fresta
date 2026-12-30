import { isWebOrigin } from '../../shared/address.ts'
import type { TypedLogin } from './login-desk.ts'

/** A sign-in the site has not accepted yet is forgotten after this long. */
const KEEP = 60_000

export interface TypedLoginFrame {
  readonly frameTreeNodeId: number
  readonly origin: string
  readonly detached: boolean
  isDestroyed(): boolean
}

export interface TypedLoginSender {
  readonly id: number
  once(event: 'destroyed', listener: () => void): unknown
}

export interface TypedLoginEvent {
  readonly sender: TypedLoginSender
  readonly senderFrame: TypedLoginFrame | null
}

export interface TypedLoginIpc {
  on(channel: string, listener: (event: TypedLoginEvent, ...args: unknown[]) => void): unknown
}

interface StoredLogin extends TypedLogin {
  at: number
}

function isLiveWebFrame(frame: TypedLoginFrame | null | undefined): frame is TypedLoginFrame {
  return (
    frame !== null &&
    frame !== undefined &&
    !frame.isDestroyed() &&
    !frame.detached &&
    isWebOrigin(frame.origin)
  )
}

function parseRawLogin(
  value: unknown,
): { username: string; password: string; isHint: boolean } | null {
  if (typeof value !== 'object' || value === null) return null
  const username = 'username' in value && typeof value.username === 'string' ? value.username : ''
  const password = 'password' in value && typeof value.password === 'string' ? value.password : ''
  const isHint = 'isHint' in value && value.isHint === true
  return { username, password, isHint }
}

/** Hears from the pages about sign-ins the person typed, and tells once the site let them in. */
export function hearTypedLogins(
  isPersonTyping: (page: number) => boolean,
  onLogin: (login: TypedLogin, page: number) => void,
  ipc: TypedLoginIpc,
): void {
  const typed = new Map<number, Map<number, StoredLogin>>()
  const watched = new WeakSet<TypedLoginSender>()

  const watchPage = (sender: TypedLoginSender): void => {
    if (watched.has(sender)) return
    watched.add(sender)
    const pageId = sender.id
    sender.once('destroyed', () => {
      typed.delete(pageId)
    })
  }

  ipc.on('page-login', (event, rawArg) => {
    // The frame's address comes from the browser, never from the message.
    const frame = event.senderFrame
    if (!isLiveWebFrame(frame) || !isPersonTyping(event.sender.id)) return
    const raw = parseRawLogin(rawArg)
    if (!raw) return
    const pageId = event.sender.id
    const frameId = frame.frameTreeNodeId
    const { origin } = frame
    watchPage(event.sender)
    let frames = typed.get(pageId)
    if (!frames) {
      frames = new Map()
      typed.set(pageId, frames)
    }
    const before = frames.get(frameId)
    // Something else sent right after a sign-in does not take its place.
    if (
      raw.isHint &&
      before?.origin === origin &&
      before.password &&
      Date.now() - before.at < KEEP
    ) {
      return
    }
    const typedBefore = before?.origin === origin ? before.username : ''
    frames.set(frameId, {
      origin,
      username: raw.username.slice(0, 320) || typedBefore,
      password: raw.password.slice(0, 1000),
      // Never offered by itself.
      at: raw.isHint ? 0 : Date.now(),
    })
  })

  ipc.on('page-login-passed', (event) => {
    const frame = event.senderFrame
    if (!isLiveWebFrame(frame)) return
    const pageId = event.sender.id
    const frameId = frame.frameTreeNodeId
    const frames = typed.get(pageId)
    if (!frames) return
    const login = frames.get(frameId)
    if (!login) return
    frames.delete(frameId)
    if (frames.size === 0) typed.delete(pageId)
    if (login.origin !== frame.origin) return
    if (Date.now() - login.at < KEEP) {
      onLogin({ origin: login.origin, username: login.username, password: login.password }, pageId)
    }
    // The password step may still come, and then without the email in sight.
    if (login.password === '') {
      let kept = typed.get(pageId)
      if (!kept) {
        kept = new Map()
        typed.set(pageId, kept)
      }
      kept.set(frameId, { ...login, at: 0 })
    }
  })
}
