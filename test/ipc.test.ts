import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  registerIpc,
  type AppEventsTarget,
  type CertificateErrorListener,
  type IpcEventLike,
  type IpcFrameLike,
  type IpcHandleArgs,
  type IpcHost,
  type IpcInvokeChannel,
  type IpcInvokeEventLike,
  type IpcMainTarget,
  type IpcOnArgs,
  type IpcOnChannel,
  type IpcSenderLike,
  type WillQuitListener,
} from '../src/main/ipc.ts'

type FakeFrame = IpcFrameLike & { readonly id: string }
type FakeSender = IpcSenderLike & { readonly id: number; readonly mainFrame: FakeFrame }
type FakeCert = { readonly fingerprint: string }
type PageListener = (event: IpcEventLike<FakeSender>, arg?: unknown) => void
type Invoker = (event: IpcInvokeEventLike<FakeSender>, arg?: unknown) => unknown
type AppArg =
  | ['certificate-error', CertificateErrorListener<FakeSender, FakeCert>]
  | ['will-quit', WillQuitListener]

function wrapHandler(args: IpcHandleArgs<FakeSender>): Invoker {
  switch (args[0]) {
    case 'get-state':
    case 'bookmarks':
    case 'downloads':
    case 'extensions':
    case 'share-sources':
    case 'agent-apps':
    case 'import-passwords':
      return (ev) => args[1](ev)
    case 'preview':
    case 'icon':
      return (ev) => args[1](ev, 1)
    case 'history':
      return (ev) => args[1](ev, '', 'all')
    case 'suggest':
    case 'connect-agent-app':
    case 'see-password':
    case 'copy-password':
      return (ev) => args[1](ev, 'x')
    case 'retry-download':
    case 'project-rules':
    case 'agent-routing':
    case 'install-extension':
    case 'load-unpacked-extension':
      return (ev, arg) => args[1](ev, arg)
    case 'run':
      return (ev) => args[1](ev, { type: 'new-tab' })
  }
}

class FakeIpcMain implements IpcMainTarget<FakeSender> {
  readonly handlers = new Map<IpcInvokeChannel, Invoker>()
  readonly listeners = new Map<IpcOnChannel, Set<PageListener>>()

  handle(...args: IpcHandleArgs<FakeSender>): void {
    assert.equal(this.handlers.has(args[0]), false, `duplicate handler for ${args[0]}`)
    this.handlers.set(args[0], wrapHandler(args))
  }
  removeHandler(channel: IpcInvokeChannel): void {
    this.handlers.delete(channel)
  }
  on(...[channel, listener]: IpcOnArgs<FakeSender>): void {
    this.listeners.set(channel, (this.listeners.get(channel) ?? new Set()).add(listener))
  }
  removeListener(...[channel, listener]: IpcOnArgs<FakeSender>): void {
    const set = this.listeners.get(channel)
    set?.delete(listener)
    if (set?.size === 0) this.listeners.delete(channel)
  }
  invoke(channel: IpcInvokeChannel, ev: IpcInvokeEventLike<FakeSender>, arg?: unknown): unknown {
    const fn = this.handlers.get(channel)
    assert.ok(fn !== undefined, `missing handler for ${channel}`)
    return fn(ev, arg)
  }
  emit(ch: IpcOnChannel, ev: IpcEventLike<FakeSender>, arg?: unknown): void {
    for (const listener of this.listeners.get(ch) ?? []) listener(ev, arg)
  }
}

class FakeApp implements AppEventsTarget<FakeSender, FakeCert> {
  readonly certListeners = new Set<CertificateErrorListener<FakeSender, FakeCert>>()
  readonly willQuitListeners = new Set<WillQuitListener>()
  quitCalls = 0
  quitReemitsWillQuit = false
  failOnQuit = false
  lastCert: { prevented: boolean; trusted: boolean | null } = { prevented: false, trusted: null }

  on(...args: AppArg): void {
    if (this.failOnQuit && args[0] === 'will-quit') throw new Error('fail will-quit')
    if (args[0] === 'certificate-error') this.certListeners.add(args[1])
    else this.willQuitListeners.add(args[1])
  }
  removeListener(...args: AppArg): void {
    if (args[0] === 'certificate-error') this.certListeners.delete(args[1])
    else this.willQuitListeners.delete(args[1])
  }
  quit(): void {
    this.quitCalls++
    assert.ok(this.quitCalls <= 5, 'infinite quit loop detected')
    if (this.quitReemitsWillQuit) this.emitWillQuit()
  }
  emitCertificateError(webContents: FakeSender, url: string): typeof this.lastCert {
    this.lastCert = { prevented: false, trusted: null }
    const ev = { preventDefault: () => void (this.lastCert.prevented = true) }
    const cb = (trusted: boolean): void => void (this.lastCert.trusted = trusted)
    for (const fn of this.certListeners) {
      fn(ev, webContents, url, 'ERR_CERT', { fingerprint: 'a' }, cb, true)
    }
    return this.lastCert
  }
  emitWillQuit(): boolean {
    let prevented = false
    for (const fn of this.willQuitListeners) fn({ preventDefault: () => void (prevented = true) })
    return prevented
  }
}

const makeSender = (id: number, origin = 'https://example.test'): FakeSender => ({
  id,
  mainFrame: { id: `main-${id}`, origin },
})

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

function makeHost(
  uiSenders: Set<FakeSender>,
  seen: FakeSender[] = [],
  overrides: Partial<IpcHost<FakeSender, FakeCert, Record<string, never>>> = {},
): IpcHost<FakeSender, FakeCert, Record<string, never>> {
  const t = <T>(sender: FakeSender, value: T): T => (seen.push(sender), value)
  const noop = (): void => undefined
  const asyncNull = (s: FakeSender): Promise<null> => t(s, Promise.resolve(null))
  const emptyList = (s: FakeSender): never[] => t(s, [])
  return {
    isUiSender: (s) => uiSenders.has(s),
    getState: (s) => t(s, {}),
    preview: (s) => t(s, Promise.resolve('')),
    icon: (s) => t(s, ''),
    history: emptyList,
    suggest: emptyList,
    bookmarks: emptyList,
    downloads: emptyList,
    retryDownload: (s) => t(s, true),
    extensions: emptyList,
    installExtension: (s) => t(s, { ok: false, error: 'disabled' }),
    loadUnpackedExtension: asyncNull,
    shareSources: asyncNull,
    agentApps: emptyList,
    connectAgentApp: (s) => t(s, Promise.resolve()),
    seePassword: asyncNull,
    copyPassword: (s) => t(s, Promise.resolve(false)),
    importPasswords: asyncNull,
    run: (s) => t(s, Promise.resolve()),
    projectRules: asyncNull,
    agentRouting: asyncNull,
    handlePagePermission: () => null,
    handlePageLogin: noop,
    handlePageLoginPassed: noop,
    handleLoginField: noop,
    handleFrameBoxResult: noop,
    handleAncestorScroll: noop,
    handleFrameDismiss: noop,
    handleCertificateError: () => false,
    hasCopiedPasswords: () => false,
    clearCopiedPasswords: () => Promise.resolve(),
    ...overrides,
  }
}

void test('all 20 UI invoke channels enforce main-frame UI sender auth and forward sender', () => {
  const ipc = new FakeIpcMain()
  const app = new FakeApp()
  const ui = makeSender(1)
  const page = makeSender(2)
  const seen: FakeSender[] = []
  const dispose = registerIpc(makeHost(new Set([ui]), seen), { ipcMain: ipc, app })
  for (const ch of ipc.handlers.keys()) {
    assert.throws(
      () => ipc.invoke(ch, { sender: page, senderFrame: page.mainFrame }, 7),
      /Only the browser UI may call this/,
    )
  }
  for (const badFrame of [{ id: 'sub', origin: 'https://x' }, null]) {
    assert.throws(
      () => ipc.invoke('get-state', { sender: ui, senderFrame: badFrame }),
      /Only the browser UI may call this/,
    )
  }
  const uiEv = { sender: ui, senderFrame: ui.mainFrame }
  for (const badId of [0, 1.5, '1']) {
    assert.equal(ipc.invoke('retry-download', uiEv, badId), false)
  }
  assert.equal(seen.length, 0)
  for (const ch of ipc.handlers.keys()) ipc.invoke(ch, uiEv, ch === 'retry-download' ? 7 : 'x')
  assert.equal(seen.length, 20)
  assert.ok(seen.every((sender) => sender === ui))
  dispose()
})

void test('page channels route sender/frame, page-permission resets returnValue, and certificate-error fails closed', () => {
  const ipc = new FakeIpcMain()
  const app = new FakeApp()
  const page = makeSender(9, 'https://site.test')
  let shouldThrow = false
  const calls: unknown[][] = []
  const log =
    (tag: string) =>
    (...a: unknown[]) =>
      void calls.push([tag, ...a])
  const dispose = registerIpc(
    makeHost(new Set(), [], {
      handlePagePermission: (sender, origin, name) => {
        assert.equal(sender, page)
        if (shouldThrow) throw new Error('boom')
        return origin === 'https://site.test' && name === 'camera' ? 'granted' : null
      },
      handlePageLogin: log('login'),
      handlePageLoginPassed: log('passed'),
      handleLoginField: log('field'),
      handleFrameBoxResult: log('box'),
      handleAncestorScroll: log('scroll'),
      handleFrameDismiss: log('dismiss'),
      handleCertificateError: () => {
        if (shouldThrow) throw new Error('cert boom')
        return true
      },
    }),
    { ipcMain: ipc, app },
  )

  const ev = (frame: FakeFrame | null, rv?: unknown): IpcEventLike<FakeSender> => ({
    sender: page,
    senderFrame: frame,
    returnValue: rv,
  })
  const pageEv = ev(page.mainFrame)
  ipc.emit('page-login', pageEv, { u: 1 })
  ipc.emit('page-login-passed', pageEv)
  ipc.emit('page-login-field', pageEv, null)
  ipc.emit('page-frame-box-result', pageEv, { reqId: 1 })
  ipc.emit('page-ancestor-scroll', pageEv)
  ipc.emit('page-frame-dismiss', pageEv)
  assert.deepEqual(calls, [
    ['login', page, page.mainFrame, { u: 1 }],
    ['passed', page, page.mainFrame],
    ['field', page, page.mainFrame, null],
    ['box', page, page.mainFrame, { reqId: 1 }],
    ['scroll', page, page.mainFrame],
    ['dismiss', page, page.mainFrame],
  ])

  ipc.emit('page-permission', pageEv, 'camera')
  const noFrame = ev(null, 'x')
  ipc.emit('page-permission', noFrame, 'camera')
  assert.deepEqual([pageEv.returnValue, noFrame.returnValue], ['granted', null])

  shouldThrow = true
  const errEv = ev(page.mainFrame, 'stale')
  assert.throws(() => {
    ipc.emit('page-permission', errEv, 'camera')
  }, /boom/)
  assert.equal(errEv.returnValue, null)
  assert.throws(() => app.emitCertificateError(page, 'https://bad.test'), /cert boom/)
  assert.deepEqual(app.lastCert, { prevented: true, trusted: false })

  shouldThrow = false
  assert.deepEqual(app.emitCertificateError(page, 'https://ok.test'), {
    prevented: true,
    trusted: true,
  })
  dispose()
})

void test('will-quit guards concurrent quit, sync throws, and rejections without deadlock or loops', async (t) => {
  t.mock.method(console, 'error', () => undefined)
  const app = new FakeApp()
  let clearCalls = 0
  const { promise, resolve } = Promise.withResolvers<undefined>()
  const dispose = registerIpc(
    makeHost(new Set(), [], {
      hasCopiedPasswords: () => true,
      clearCopiedPasswords: async () => {
        clearCalls++
        await promise
      },
    }),
    { ipcMain: new FakeIpcMain(), app },
  )
  assert.deepEqual([app.emitWillQuit(), app.emitWillQuit()], [true, true])
  await flush()
  assert.deepEqual([clearCalls, app.quitCalls], [1, 0])
  resolve(undefined)
  await flush()
  assert.deepEqual([app.quitCalls, app.emitWillQuit()], [1, false])
  dispose()

  for (const mode of ['sync-throw', 'reject'] as const) {
    const errApp = new FakeApp()
    errApp.quitReemitsWillQuit = true
    let calls = 0
    const stop = registerIpc(
      makeHost(new Set(), [], {
        hasCopiedPasswords: () => true,
        clearCopiedPasswords: () => {
          calls++
          if (mode === 'sync-throw') throw new Error('clipboard locked')
          return Promise.reject(new Error('clear failed'))
        },
      }),
      { ipcMain: new FakeIpcMain(), app: errApp },
    )
    assert.equal(errApp.emitWillQuit(), true)
    await flush()
    assert.deepEqual([calls, errApp.quitCalls, errApp.emitWillQuit()], [1, 1, false])
    stop()
  }
})

void test('dispose is idempotent and mid-registration failure rolls back all registered listeners', () => {
  const ipc = new FakeIpcMain()
  const app = new FakeApp()
  const host = makeHost(new Set())
  const counts = (): number[] => [
    ipc.handlers.size,
    [...ipc.listeners.values()].reduce((sum, set) => sum + set.size, 0),
    app.certListeners.size,
    app.willQuitListeners.size,
  ]
  const first = registerIpc(host, { ipcMain: ipc, app })
  assert.deepEqual(counts(), [20, 7, 1, 1])
  first()
  assert.deepEqual(counts(), [0, 0, 0, 0])
  const second = registerIpc(host, { ipcMain: ipc, app })
  first()
  assert.deepEqual(counts(), [20, 7, 1, 1])
  second()
  app.failOnQuit = true
  assert.throws(() => registerIpc(host, { ipcMain: ipc, app }), /fail will-quit/)
  assert.deepEqual(counts(), [0, 0, 0, 0])
})
