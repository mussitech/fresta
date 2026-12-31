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
export class TypedLogins {
  readonly #isPersonTyping: (page: number) => boolean
  readonly #onLogin: (login: TypedLogin, page: number) => void
  readonly #typed = new Map<number, Map<number, StoredLogin>>()
  readonly #watched = new WeakSet<TypedLoginSender>()
  #disposed = false

  constructor(
    isPersonTyping: (page: number) => boolean,
    onLogin: (login: TypedLogin, page: number) => void,
  ) {
    this.#isPersonTyping = isPersonTyping
    this.#onLogin = onLogin
  }

  handlePageLogin(event: TypedLoginEvent, rawArg: unknown): void {
    if (this.#disposed) return
    // The frame's address comes from the browser, never from the message.
    const frame = event.senderFrame
    if (!isLiveWebFrame(frame) || !this.#isPersonTyping(event.sender.id)) return
    const raw = parseRawLogin(rawArg)
    if (!raw) return
    const pageId = event.sender.id
    const frameId = frame.frameTreeNodeId
    const { origin } = frame
    this.#watchPage(event.sender)
    let frames = this.#typed.get(pageId)
    if (!frames) {
      frames = new Map()
      this.#typed.set(pageId, frames)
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
  }

  handlePageLoginPassed(event: TypedLoginEvent): void {
    if (this.#disposed) return
    const frame = event.senderFrame
    if (!isLiveWebFrame(frame)) return
    const pageId = event.sender.id
    const frameId = frame.frameTreeNodeId
    const frames = this.#typed.get(pageId)
    if (!frames) return
    const login = frames.get(frameId)
    if (!login) return
    frames.delete(frameId)
    if (frames.size === 0) this.#typed.delete(pageId)
    if (login.origin !== frame.origin) return
    if (Date.now() - login.at < KEEP) {
      this.#onLogin(
        { origin: login.origin, username: login.username, password: login.password },
        pageId,
      )
    }
    // The password step may still come, and then without the email in sight.
    if (login.password === '') {
      let kept = this.#typed.get(pageId)
      if (!kept) {
        kept = new Map()
        this.#typed.set(pageId, kept)
      }
      kept.set(frameId, { ...login, at: 0 })
    }
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    this.#typed.clear()
  }

  #watchPage(sender: TypedLoginSender): void {
    if (this.#disposed || this.#watched.has(sender)) return
    this.#watched.add(sender)
    const pageId = sender.id
    sender.once('destroyed', () => {
      this.#typed.delete(pageId)
    })
  }
}
