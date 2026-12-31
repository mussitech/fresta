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
  type IpcInvokeMap,
  type IpcMainTarget,
  type IpcOnArgs,
  type IpcOnChannel,
  type IpcOnMap,
  type IpcSenderLike,
  type PreventableEventLike,
  type WillQuitListener,
} from '../src/main/ipc.ts'
import { parseSettings } from '../src/shared/settings.ts'
import type { BrowserState } from '../src/shared/types.ts'

interface FakeFrame extends IpcFrameLike {
  readonly id: string
}

interface FakeSender extends IpcSenderLike {
  readonly id: number
  readonly mainFrame: FakeFrame
}

interface FakeCert {
  readonly fingerprint: string
}

type InvokeListener<K extends IpcInvokeChannel> = (
  event: IpcInvokeEventLike<FakeSender>,
  ...args: IpcInvokeMap[K]
) => unknown

type InvokeCall = {
  [K in IpcInvokeChannel]: [
    channel: K,
    event: IpcInvokeEventLike<FakeSender>,
    ...args: IpcInvokeMap[K],
  ]
}[IpcInvokeChannel]

type PageListener = (event: IpcEventLike<FakeSender>, arg?: unknown) => void

const EMPTY_STATE: BrowserState = {
  tabs: [],
  activeId: null,
  settings: parseSettings({}),
  language: 'en',
  settingsTab: null,
  prompt: null,
  siteRules: [],
  logins: [],
  sites: [],
  accountsOpen: false,
  loginPrompt: null,
  loginDraft: null,
  agents: [],
  suggestions: null,
  fill: null,
  find: null,
  siteInfo: null,
  menuOpen: false,
  historyVersion: 0,
  bookmarksVersion: 0,
  bookmarkItems: [],
  openBookmarkFolder: null,
  bookmarkEditor: null,
  downloadsVersion: 0,
  downloadsSummary: { active: 0, progress: null, count: 0, unseen: 0, latestCompletedAt: null },
  downloadsOpen: false,
  extensionsVersion: 0,
  extensionActions: [],
  panelOpen: false,
  isFullScreen: false,
  update: { step: 'off' },
  clockWarning: null,
  hudBounds: null,
}

class FakeIpcMain implements IpcMainTarget<FakeSender> {
  readonly #handlers: { [K in IpcInvokeChannel]?: InvokeListener<K> } = {}
  readonly #listeners = new Map<IpcOnChannel, Set<PageListener>>()

  handle(...args: IpcHandleArgs<FakeSender>): void {
    const channel = args[0]
    assert.equal(this.#handlers[channel], undefined, `duplicate handler for ${channel}`)
    switch (args[0]) {
      case 'get-state':
        this.#handlers['get-state'] = args[1]
        return
      case 'preview':
        this.#handlers.preview = args[1]
        return
      case 'icon':
        this.#handlers.icon = args[1]
        return
      case 'history':
        this.#handlers.history = args[1]
        return
      case 'suggest':
        this.#handlers.suggest = args[1]
        return
      case 'bookmarks':
        this.#handlers.bookmarks = args[1]
        return
      case 'downloads':
        this.#handlers.downloads = args[1]
        return
      case 'retry-download':
        this.#handlers['retry-download'] = args[1]
        return
      case 'extensions':
        this.#handlers.extensions = args[1]
        return
      case 'install-extension':
        this.#handlers['install-extension'] = args[1]
        return
      case 'load-unpacked-extension':
        this.#handlers['load-unpacked-extension'] = args[1]
        return
      case 'share-sources':
        this.#handlers['share-sources'] = args[1]
        return
      case 'agent-apps':
        this.#handlers['agent-apps'] = args[1]
        return
      case 'connect-agent-app':
        this.#handlers['connect-agent-app'] = args[1]
        return
      case 'see-password':
        this.#handlers['see-password'] = args[1]
        return
      case 'copy-password':
        this.#handlers['copy-password'] = args[1]
        return
      case 'import-passwords':
        this.#handlers['import-passwords'] = args[1]
        return
      case 'run':
        this.#handlers.run = args[1]
        return
    }
  }

  removeHandler(channel: IpcInvokeChannel): void {
    Reflect.deleteProperty(this.#handlers, channel)
  }

  on(...args: IpcOnArgs<FakeSender>): void {
    const [channel, listener] = args
    const set = this.#listeners.get(channel) ?? new Set()
    set.add(listener)
    this.#listeners.set(channel, set)
  }

  removeListener(...args: IpcOnArgs<FakeSender>): void {
    const [channel, listener] = args
    const set = this.#listeners.get(channel)
    if (!set) return
    set.delete(listener)
    if (set.size === 0) this.#listeners.delete(channel)
  }

  get handlerCount(): number {
    return Object.keys(this.#handlers).length
  }

  get listenerCount(): number {
    let total = 0
    for (const set of this.#listeners.values()) total += set.size
    return total
  }

  invoke(...args: InvokeCall): unknown {
    switch (args[0]) {
      case 'get-state':
        return requireHandler(this.#handlers['get-state'], args[0])(args[1])
      case 'preview':
        return requireHandler(this.#handlers.preview, args[0])(args[1], args[2])
      case 'icon':
        return requireHandler(this.#handlers.icon, args[0])(args[1], args[2])
      case 'history':
        return requireHandler(this.#handlers.history, args[0])(args[1], args[2], args[3])
      case 'suggest':
        return requireHandler(this.#handlers.suggest, args[0])(args[1], args[2])
      case 'bookmarks':
        return requireHandler(this.#handlers.bookmarks, args[0])(args[1])
      case 'downloads':
        return requireHandler(this.#handlers.downloads, args[0])(args[1])
      case 'retry-download':
        return requireHandler(this.#handlers['retry-download'], args[0])(args[1], args[2])
      case 'extensions':
        return requireHandler(this.#handlers.extensions, args[0])(args[1])
      case 'install-extension':
        return requireHandler(this.#handlers['install-extension'], args[0])(args[1], args[2])
      case 'load-unpacked-extension':
        return requireHandler(this.#handlers['load-unpacked-extension'], args[0])(args[1], args[2])
      case 'share-sources':
        return requireHandler(this.#handlers['share-sources'], args[0])(args[1])
      case 'agent-apps':
        return requireHandler(this.#handlers['agent-apps'], args[0])(args[1])
      case 'connect-agent-app':
        return requireHandler(this.#handlers['connect-agent-app'], args[0])(args[1], args[2])
      case 'see-password':
        return requireHandler(this.#handlers['see-password'], args[0])(args[1], args[2])
      case 'copy-password':
        return requireHandler(this.#handlers['copy-password'], args[0])(args[1], args[2])
      case 'import-passwords':
        return requireHandler(this.#handlers['import-passwords'], args[0])(args[1])
      case 'run':
        return requireHandler(this.#handlers.run, args[0])(args[1], args[2])
    }
  }

  emit<K extends IpcOnChannel>(
    channel: K,
    event: IpcEventLike<FakeSender>,
    ...args: IpcOnMap[K]
  ): void {
    for (const listener of this.#listeners.get(channel) ?? []) listener(event, args[0])
  }
}

function requireHandler<T>(handler: T | undefined, channel: string): T {
  assert.ok(handler !== undefined, `missing handler for ${channel}`)
  return handler
}

class FakeApp implements AppEventsTarget<FakeSender, FakeCert> {
  readonly certListeners = new Set<CertificateErrorListener<FakeSender, FakeCert>>()
  readonly willQuitListeners = new Set<WillQuitListener>()
  quitCalls = 0

  on(
    ...args:
      | [event: 'certificate-error', listener: CertificateErrorListener<FakeSender, FakeCert>]
      | [event: 'will-quit', listener: WillQuitListener]
  ): void {
    if (args[0] === 'certificate-error') this.certListeners.add(args[1])
    else this.willQuitListeners.add(args[1])
  }

  removeListener(
    ...args:
      | [event: 'certificate-error', listener: CertificateErrorListener<FakeSender, FakeCert>]
      | [event: 'will-quit', listener: WillQuitListener]
  ): void {
    if (args[0] === 'certificate-error') this.certListeners.delete(args[1])
    else this.willQuitListeners.delete(args[1])
  }

  quit(): void {
    this.quitCalls++
  }

  emitCertificateError(
    webContents: FakeSender,
    url: string,
    error: string,
    certificate: FakeCert,
    isMainFrame: boolean,
  ): { prevented: boolean; trusted: boolean | null } {
    let prevented = false
    let trusted: boolean | null = null
    const event: PreventableEventLike = {
      preventDefault: () => {
        prevented = true
      },
    }
    for (const listener of this.certListeners) {
      listener(
        event,
        webContents,
        url,
        error,
        certificate,
        (isTrusted) => {
          trusted = isTrusted
        },
        isMainFrame,
      )
    }
    return { prevented, trusted }
  }

  emitWillQuit(): boolean {
    let prevented = false
    const event: PreventableEventLike = {
      preventDefault: () => {
        prevented = true
      },
    }
    for (const listener of this.willQuitListeners) listener(event)
    return prevented
  }
}

const makeSender = (id: number, origin = 'https://example.test'): FakeSender => ({
  id,
  mainFrame: { id: `main-${id}`, origin },
})

function makeHost(
  uiSenders: Set<FakeSender>,
  seenSenders: FakeSender[] = [],
  overrides: Partial<IpcHost<FakeSender, FakeCert>> = {},
): IpcHost<FakeSender, FakeCert> {
  const track = <T>(sender: FakeSender, value: T): T => {
    seenSenders.push(sender)
    return value
  }
  return {
    isUiSender: (sender) => uiSenders.has(sender),
    getState: (sender) => track(sender, EMPTY_STATE),
    preview: (sender) => track(sender, Promise.resolve('')),
    icon: (sender) => track(sender, ''),
    history: (sender) => track(sender, []),
    suggest: (sender) => track(sender, []),
    bookmarks: (sender) => track(sender, []),
    downloads: (sender) => track(sender, []),
    retryDownload: (sender) => track(sender, true),
    extensions: (sender) => track(sender, []),
    installExtension: (sender) => track(sender, { ok: false, error: 'disabled' }),
    loadUnpackedExtension: (sender) => track(sender, Promise.resolve(null)),
    shareSources: (sender) => track(sender, Promise.resolve(null)),
    agentApps: (sender) => track(sender, []),
    connectAgentApp: (sender) => track(sender, Promise.resolve()),
    seePassword: (sender) => track(sender, Promise.resolve(null)),
    copyPassword: (sender) => track(sender, Promise.resolve(false)),
    importPasswords: (sender) => track(sender, Promise.resolve(null)),
    run: (sender) => track(sender, Promise.resolve()),
    handlePagePermission: () => null,
    handlePageLogin: () => undefined,
    handlePageLoginPassed: () => undefined,
    handleLoginField: () => undefined,
    handleFrameBoxResult: () => undefined,
    handleAncestorScroll: () => undefined,
    handleFrameDismiss: () => undefined,
    handleCertificateError: () => false,
    hasCopiedPasswords: () => false,
    clearCopiedPasswords: () => Promise.resolve(),
    ...overrides,
  }
}

void test('all 18 UI invoke channels enforce main-frame UI sender authorization and forward sender', () => {
  const ipc = new FakeIpcMain()
  const app = new FakeApp()
  const ui = makeSender(1)
  const webPage = makeSender(2)
  const subframe: FakeFrame = { id: 'sub-1', origin: 'https://evil.test' }
  const seenSenders: FakeSender[] = []

  const dispose = registerIpc(makeHost(new Set([ui]), seenSenders), { ipcMain: ipc, app })
  assert.equal(ipc.handlerCount, 18)
  assert.equal(ipc.listenerCount, 7)

  const invokeAll = (event: IpcInvokeEventLike<FakeSender>): (() => unknown)[] => [
    () => ipc.invoke('get-state', event),
    () => ipc.invoke('preview', event, 1),
    () => ipc.invoke('icon', event, 1),
    () => ipc.invoke('history', event, '', 'all'),
    () => ipc.invoke('suggest', event, ''),
    () => ipc.invoke('bookmarks', event),
    () => ipc.invoke('downloads', event),
    () => ipc.invoke('retry-download', event, 7),
    () => ipc.invoke('extensions', event),
    () => ipc.invoke('install-extension', event, 'x'),
    () => ipc.invoke('load-unpacked-extension', event),
    () => ipc.invoke('share-sources', event),
    () => ipc.invoke('agent-apps', event),
    () => ipc.invoke('connect-agent-app', event, 'a'),
    () => ipc.invoke('see-password', event, 'id'),
    () => ipc.invoke('copy-password', event, 'id'),
    () => ipc.invoke('import-passwords', event),
    () => ipc.invoke('run', event, { type: 'new-tab' }),
  ]

  for (const call of invokeAll({ sender: webPage, senderFrame: webPage.mainFrame })) {
    assert.throws(call, /Only the browser UI may call this/)
  }
  assert.throws(
    () => ipc.invoke('get-state', { sender: ui, senderFrame: subframe }),
    /Only the browser UI may call this/,
  )
  assert.throws(
    () => ipc.invoke('get-state', { sender: ui, senderFrame: null }),
    /Only the browser UI may call this/,
  )
  assert.equal(seenSenders.length, 0)

  const uiEvent = { sender: ui, senderFrame: ui.mainFrame }
  assert.equal(ipc.invoke('retry-download', uiEvent, 0), false)
  assert.equal(ipc.invoke('retry-download', uiEvent, 1.5), false)
  assert.equal(ipc.invoke('retry-download', uiEvent, '1'), false)
  assert.equal(seenSenders.length, 0)

  for (const call of invokeAll(uiEvent)) call()
  assert.equal(seenSenders.length, 18)
  assert.ok(seenSenders.every((sender) => sender === ui))
  dispose()
})

void test('page channels route sender and frame, page-permission sets returnValue on error, and certificate-error fails closed', () => {
  const ipc = new FakeIpcMain()
  const app = new FakeApp()
  const page = makeSender(9, 'https://site.test')
  let shouldThrow = false
  const forwarded: string[] = []

  const dispose = registerIpc(
    makeHost(new Set(), [], {
      handlePagePermission: (sender, origin, name) => {
        assert.equal(sender, page)
        if (shouldThrow) throw new Error('boom')
        return origin === 'https://site.test' && name === 'camera' ? 'granted' : null
      },
      handlePageLogin: (sender, frame, raw) => {
        assert.equal(sender, page)
        assert.equal(frame, page.mainFrame)
        assert.deepEqual(raw, { username: 'u' })
        forwarded.push('page-login')
      },
      handlePageLoginPassed: (sender, frame) => {
        assert.equal(sender, page)
        assert.equal(frame, page.mainFrame)
        forwarded.push('page-login-passed')
      },
      handleLoginField: (sender, frame, raw) => {
        assert.equal(sender, page)
        assert.equal(frame, page.mainFrame)
        assert.equal(raw, null)
        forwarded.push('page-login-field')
      },
      handleFrameBoxResult: (sender, frame, raw) => {
        assert.equal(sender, page)
        assert.equal(frame, page.mainFrame)
        assert.deepEqual(raw, { reqId: 1 })
        forwarded.push('page-frame-box-result')
      },
      handleAncestorScroll: (sender, frame) => {
        assert.equal(sender, page)
        assert.equal(frame, page.mainFrame)
        forwarded.push('page-ancestor-scroll')
      },
      handleFrameDismiss: (sender, frame) => {
        assert.equal(sender, page)
        assert.equal(frame, page.mainFrame)
        forwarded.push('page-frame-dismiss')
      },
      handleCertificateError: () => {
        if (shouldThrow) throw new Error('cert boom')
        return true
      },
    }),
    { ipcMain: ipc, app },
  )

  const pageEvent: IpcEventLike<FakeSender> = {
    sender: page,
    senderFrame: page.mainFrame,
    returnValue: undefined,
  }
  ipc.emit('page-login', pageEvent, { username: 'u' })
  ipc.emit('page-login-passed', pageEvent)
  ipc.emit('page-login-field', pageEvent, null)
  ipc.emit('page-frame-box-result', pageEvent, { reqId: 1 })
  ipc.emit('page-ancestor-scroll', pageEvent)
  ipc.emit('page-frame-dismiss', pageEvent)
  assert.deepEqual(forwarded, [
    'page-login',
    'page-login-passed',
    'page-login-field',
    'page-frame-box-result',
    'page-ancestor-scroll',
    'page-frame-dismiss',
  ])

  ipc.emit('page-permission', pageEvent, 'camera')
  assert.equal(pageEvent.returnValue, 'granted')

  const noFrameEvent: IpcEventLike<FakeSender> = {
    sender: page,
    senderFrame: null,
    returnValue: undefined,
  }
  ipc.emit('page-permission', noFrameEvent, 'camera')
  assert.equal(noFrameEvent.returnValue, null)

  shouldThrow = true
  const errEvent: IpcEventLike<FakeSender> = {
    sender: page,
    senderFrame: page.mainFrame,
    returnValue: 'stale',
  }
  assert.throws(() => {
    ipc.emit('page-permission', errEvent, 'camera')
  }, /boom/)
  assert.equal(errEvent.returnValue, null)

  let trustedOnError: boolean | null = null
  let preventedOnError = false
  assert.throws(() => {
    for (const listener of app.certListeners) {
      listener(
        {
          preventDefault: () => {
            preventedOnError = true
          },
        },
        page,
        'https://bad.test',
        'ERR_CERT_AUTHORITY_INVALID',
        { fingerprint: 'sha256/abc' },
        (trusted) => {
          trustedOnError = trusted
        },
        true,
      )
    }
  }, /cert boom/)
  assert.equal(preventedOnError, true)
  assert.equal(trustedOnError, false)

  shouldThrow = false
  const allowed = app.emitCertificateError(
    page,
    'https://ok.test',
    'ERR_CERT_AUTHORITY_INVALID',
    { fingerprint: 'sha256/abc' },
    true,
  )
  assert.deepEqual(allowed, { prevented: true, trusted: true })
  dispose()
})

void test('will-quit prevents exit until copied passwords clear and guards concurrent quit', async () => {
  const ipc = new FakeIpcMain()
  const app = new FakeApp()
  let hasCopied = true
  let clearCalls = 0
  const { promise: clearPromise, resolve: finishClear } = Promise.withResolvers<undefined>()

  const dispose = registerIpc(
    makeHost(new Set(), [], {
      hasCopiedPasswords: () => hasCopied,
      clearCopiedPasswords: async () => {
        clearCalls++
        hasCopied = false
        await clearPromise
      },
    }),
    { ipcMain: ipc, app },
  )

  assert.equal(app.emitWillQuit(), true)
  assert.equal(clearCalls, 1)
  assert.equal(app.quitCalls, 0)

  // Re-entrant will-quit while clearing must still prevent exit without double-clearing.
  assert.equal(app.emitWillQuit(), true)
  assert.equal(clearCalls, 1)
  assert.equal(app.quitCalls, 0)

  finishClear(undefined)
  await clearPromise
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(app.quitCalls, 1)

  assert.equal(app.emitWillQuit(), false)
  dispose()
})

void test('dispose removes all registered handlers and listeners and is idempotent', () => {
  const ipc = new FakeIpcMain()
  const app = new FakeApp()
  const host = makeHost(new Set())

  const disposeFirst = registerIpc(host, { ipcMain: ipc, app })
  assert.equal(ipc.handlerCount, 18)
  assert.equal(ipc.listenerCount, 7)
  assert.equal(app.certListeners.size, 1)
  assert.equal(app.willQuitListeners.size, 1)

  disposeFirst()
  assert.equal(ipc.handlerCount, 0)
  assert.equal(ipc.listenerCount, 0)
  assert.equal(app.certListeners.size, 0)
  assert.equal(app.willQuitListeners.size, 0)

  // Re-registering and calling stale disposeFirst again must not tear down the active registration.
  const disposeSecond = registerIpc(host, { ipcMain: ipc, app })
  disposeFirst()
  assert.equal(ipc.handlerCount, 18)
  assert.equal(ipc.listenerCount, 7)
  assert.equal(app.certListeners.size, 1)
  assert.equal(app.willQuitListeners.size, 1)

  disposeSecond()
  assert.equal(ipc.handlerCount, 0)
  assert.equal(ipc.listenerCount, 0)
  assert.equal(app.certListeners.size, 0)
  assert.equal(app.willQuitListeners.size, 0)
})
