import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TypedLogin } from '../src/main/vault/login-desk.ts'
import {
  hearTypedLogins,
  type TypedLoginEvent,
  type TypedLoginFrame,
  type TypedLoginIpc,
  type TypedLoginSender,
} from '../src/main/vault/typed-logins.ts'

class FakeIpc implements TypedLoginIpc {
  readonly #listeners = new Map<string, ((event: TypedLoginEvent, ...args: unknown[]) => void)[]>()

  on(channel: string, listener: (event: TypedLoginEvent, ...args: unknown[]) => void): void {
    const list = this.#listeners.get(channel) ?? []
    list.push(listener)
    this.#listeners.set(channel, list)
  }

  emit(channel: string, event: TypedLoginEvent, ...args: unknown[]): void {
    for (const listener of this.#listeners.get(channel) ?? []) listener(event, ...args)
  }
}

class FakeSender implements TypedLoginSender {
  readonly id: number
  destroyedListenerCount = 0
  #destroyedListeners: (() => void)[] = []

  constructor(id: number) {
    this.id = id
  }

  once(_event: 'destroyed', listener: () => void): void {
    this.destroyedListenerCount++
    this.#destroyedListeners.push(listener)
  }

  destroy(): void {
    const listeners = this.#destroyedListeners
    this.#destroyedListeners = []
    for (const listener of listeners) listener()
  }
}

function frameOf(
  frameTreeNodeId: number,
  origin: string,
  opts: { detached?: boolean; destroyed?: boolean } = {},
): TypedLoginFrame {
  return {
    frameTreeNodeId,
    origin,
    detached: opts.detached ?? false,
    isDestroyed: () => opts.destroyed ?? false,
  }
}

void test('sibling iframe page-login-passed never triggers saving another frame login', () => {
  const ipc = new FakeIpc()
  const saved: { login: TypedLogin; page: number }[] = []
  hearTypedLogins(
    () => true,
    (login, page) => {
      saved.push({ login, page })
    },
    ipc,
  )

  const page = new FakeSender(10)
  const iframeA = frameOf(101, 'https://auth.example.test')
  const iframeBOtherOrigin = frameOf(102, 'https://widget.example.test')
  const iframeBSameOrigin = frameOf(103, 'https://auth.example.test')

  ipc.emit(
    'page-login',
    { sender: page, senderFrame: iframeA },
    { username: 'alice@example.test', password: 'wrong-password', isHint: false },
  )

  // Unrelated sibling iframes finishing load must never trigger saving iframe A's password.
  ipc.emit('page-login-passed', { sender: page, senderFrame: iframeBOtherOrigin })
  ipc.emit('page-login-passed', { sender: page, senderFrame: iframeBSameOrigin })
  assert.deepEqual(saved, [])

  // Matching (pageId, frameTreeNodeId, origin) triggers save with iframe A's origin.
  ipc.emit('page-login-passed', { sender: page, senderFrame: iframeA })
  assert.deepEqual(saved, [
    {
      page: 10,
      login: {
        origin: 'https://auth.example.test',
        username: 'alice@example.test',
        password: 'wrong-password',
      },
    },
  ])
})

void test('origin mismatch, sandboxed null, non-http, detached, or destroyed frames are rejected', () => {
  const ipc = new FakeIpc()
  const saved: { login: TypedLogin; page: number }[] = []
  hearTypedLogins(
    () => true,
    (login, page) => {
      saved.push({ login, page })
    },
    ipc,
  )

  const page = new FakeSender(20)
  const authFrame = frameOf(201, 'https://auth.example.test')
  const sameNodeDifferentOrigin = frameOf(201, 'https://other.example.test')

  ipc.emit(
    'page-login',
    { sender: page, senderFrame: authFrame },
    { username: 'bob@example.test', password: 'secret-value', isHint: false },
  )
  // Same frameTreeNodeId navigated to a different origin: must not trigger save and must drop the stale entry.
  ipc.emit('page-login-passed', { sender: page, senderFrame: sameNodeDifferentOrigin })
  assert.deepEqual(saved, [])
  ipc.emit('page-login-passed', { sender: page, senderFrame: authFrame })
  assert.deepEqual(saved, [])

  // Sandboxed ('null'), non-http(s), malformed, detached, destroyed, and null frames must all be ignored.
  const invalidFrames: (TypedLoginFrame | null)[] = [
    null,
    frameOf(202, 'null'),
    frameOf(203, 'data:text/html,hi'),
    frameOf(204, 'about:blank'),
    frameOf(205, 'http:'),
    frameOf(206, 'https:foo'),
    frameOf(207, 'http://'),
    frameOf(208, 'https://auth.example.test', { detached: true }),
    frameOf(209, 'https://auth.example.test', { destroyed: true }),
  ]
  for (const frame of invalidFrames) {
    ipc.emit(
      'page-login',
      { sender: page, senderFrame: frame },
      { username: 'x@example.test', password: 'secret', isHint: false },
    )
    ipc.emit('page-login-passed', { sender: page, senderFrame: frame })
  }
  assert.deepEqual(saved, [])
})

void test('two-step username carry is isolated per frame and origin', () => {
  const ipc = new FakeIpc()
  const saved: TypedLogin[] = []
  hearTypedLogins(
    () => true,
    (login) => {
      saved.push(login)
    },
    ipc,
  )

  const page = new FakeSender(30)
  const frameA = frameOf(301, 'https://auth.example.test')
  const frameB = frameOf(302, 'https://auth.example.test')

  ipc.emit(
    'page-login',
    { sender: page, senderFrame: frameA },
    { username: 'carol@example.test', password: '', isHint: true },
  )
  // Sibling frame on the same origin must not inherit frame A's typed username.
  ipc.emit(
    'page-login',
    { sender: page, senderFrame: frameB },
    { username: '', password: 'frame-b-password', isHint: false },
  )
  ipc.emit('page-login-passed', { sender: page, senderFrame: frameB })

  // Frame A's own password step inherits carol@example.test.
  ipc.emit(
    'page-login',
    { sender: page, senderFrame: frameA },
    { username: '', password: 'frame-a-password', isHint: false },
  )
  ipc.emit('page-login-passed', { sender: page, senderFrame: frameA })

  assert.deepEqual(saved, [
    { origin: 'https://auth.example.test', username: '', password: 'frame-b-password' },
    {
      origin: 'https://auth.example.test',
      username: 'carol@example.test',
      password: 'frame-a-password',
    },
  ])
})

void test('destroyed registers once per WebContents and clears pending frame state', () => {
  const ipc = new FakeIpc()
  const saved: TypedLogin[] = []
  hearTypedLogins(
    () => true,
    (login) => {
      saved.push(login)
    },
    ipc,
  )

  const page = new FakeSender(40)
  const frameA = frameOf(401, 'https://auth.example.test')
  const frameB = frameOf(402, 'https://other.example.test')

  ipc.emit(
    'page-login',
    { sender: page, senderFrame: frameA },
    { username: 'dan@example.test', password: 'pw1', isHint: false },
  )
  ipc.emit(
    'page-login',
    { sender: page, senderFrame: frameB },
    { username: 'eve@example.test', password: 'pw2', isHint: false },
  )
  assert.equal(page.destroyedListenerCount, 1)

  page.destroy()

  ipc.emit('page-login-passed', { sender: page, senderFrame: frameA })
  ipc.emit('page-login-passed', { sender: page, senderFrame: frameB })
  assert.deepEqual(saved, [])
})
