import type { Certificate, WebContents } from 'electron'
import type { Bookmark } from '../shared/bookmarks.ts'
import type { DownloadItemInfo } from '../shared/downloads.ts'
import type { SeenPassword } from '../shared/logins.ts'
import type { ShareSource } from '../shared/permissions.ts'
import type {
  AgentApp,
  UiCommand,
  BrowserState,
  ExtensionInfo,
  ImportPasswordsResult,
  InstallExtensionResult,
} from '../shared/types.ts'
import type { Suggestion, Visit, VisitedBy } from '../shared/visits.ts'

export interface IpcFrameLike {
  readonly origin: string
}

export interface IpcSenderLike {
  readonly mainFrame: IpcFrameLike
}

export interface IpcInvokeEventLike<Sender extends IpcSenderLike = WebContents> {
  readonly sender: Sender
  readonly senderFrame: Sender['mainFrame'] | null
}

export interface IpcEventLike<Sender extends IpcSenderLike = WebContents> {
  readonly sender: Sender
  readonly senderFrame: Sender['mainFrame'] | null
  returnValue: unknown
}

export interface PreventableEventLike {
  preventDefault(): void
}

export interface IpcInvokeMap {
  'get-state': []
  preview: [tab: number]
  icon: [tab: number]
  history: [text: string, by: VisitedBy]
  suggest: [text: string]
  bookmarks: []
  downloads: []
  'retry-download': [id: unknown]
  extensions: []
  'install-extension': [input: unknown]
  'load-unpacked-extension': [dir?: unknown]
  'share-sources': []
  'agent-apps': []
  'connect-agent-app': [id: string]
  'see-password': [id: string]
  'copy-password': [id: string]
  'import-passwords': []
  run: [command: UiCommand]
  'project-rules': [request: unknown]
  'agent-routing': [request: unknown]
}

export type IpcInvokeChannel = keyof IpcInvokeMap

export interface IpcOnMap {
  'page-permission': [name: unknown]
  'page-login': [rawArg: unknown]
  'page-login-passed': []
  'page-login-field': [raw: unknown]
  'page-frame-box-result': [raw: unknown]
  'page-ancestor-scroll': []
  'page-frame-dismiss': []
}

export type IpcOnChannel = keyof IpcOnMap

export type CertificateErrorListener<
  Sender extends IpcSenderLike = WebContents,
  Cert = Certificate,
> = (
  event: PreventableEventLike,
  webContents: Sender,
  url: string,
  error: string,
  certificate: Cert,
  callback: (isTrusted: boolean) => void,
  isMainFrame: boolean,
) => void

export type WillQuitListener = (event: PreventableEventLike) => void

export type IpcHandleArgs<Sender extends IpcSenderLike = WebContents> = {
  [K in IpcInvokeChannel]: [
    channel: K,
    listener: (event: IpcInvokeEventLike<Sender>, ...args: IpcInvokeMap[K]) => unknown,
  ]
}[IpcInvokeChannel]

export type IpcOnArgs<Sender extends IpcSenderLike = WebContents> = {
  [K in IpcOnChannel]: [
    channel: K,
    listener: (event: IpcEventLike<Sender>, ...args: IpcOnMap[K]) => void,
  ]
}[IpcOnChannel]

export interface IpcMainTarget<Sender extends IpcSenderLike = WebContents> {
  handle(...args: IpcHandleArgs<Sender>): void
  removeHandler(channel: IpcInvokeChannel): void
  on(...args: IpcOnArgs<Sender>): unknown
  removeListener(...args: IpcOnArgs<Sender>): unknown
}

export interface AppEventsTarget<Sender extends IpcSenderLike = WebContents, Cert = Certificate> {
  on(event: 'certificate-error', listener: CertificateErrorListener<Sender, Cert>): unknown
  on(event: 'will-quit', listener: WillQuitListener): unknown
  removeListener(
    event: 'certificate-error',
    listener: CertificateErrorListener<Sender, Cert>,
  ): unknown
  removeListener(event: 'will-quit', listener: WillQuitListener): unknown
  quit(): void
}

export interface IpcRuntime<Sender extends IpcSenderLike = WebContents, Cert = Certificate> {
  readonly ipcMain: IpcMainTarget<Sender>
  readonly app: AppEventsTarget<Sender, Cert>
}

/**
 * Operations exposed to the browser's own screens, web-page preloads, and global Electron hooks.
 * Every sender-scoped call passes `sender` so multi-window and multi-profile hosts can resolve
 * the owning window or profile without re-registering IPC listeners.
 */
export interface IpcHost<
  Sender extends IpcSenderLike = WebContents,
  Cert = Certificate,
  State = BrowserState,
> {
  isUiSender: (sender: Sender) => boolean
  getState: (sender: Sender) => State
  preview: (sender: Sender, tab: number) => Promise<string>
  icon: (sender: Sender, tab: number) => string
  history: (sender: Sender, text: string, by: VisitedBy) => Visit[]
  suggest: (sender: Sender, text: string) => Suggestion[]
  bookmarks: (sender: Sender) => readonly Bookmark[]
  downloads: (sender: Sender) => DownloadItemInfo[]
  retryDownload: (sender: Sender, id: number) => boolean
  extensions: (sender: Sender) => ExtensionInfo[]
  installExtension: (
    sender: Sender,
    input: unknown,
  ) => InstallExtensionResult | Promise<InstallExtensionResult>
  loadUnpackedExtension: (sender: Sender, dir?: unknown) => Promise<InstallExtensionResult | null>
  shareSources: (sender: Sender) => Promise<ShareSource[] | null>
  agentApps: (sender: Sender) => AgentApp[]
  connectAgentApp: (sender: Sender, id: string) => Promise<void>
  seePassword: (sender: Sender, id: string) => Promise<SeenPassword | null>
  copyPassword: (sender: Sender, id: string) => Promise<boolean>
  importPasswords: (sender: Sender) => Promise<ImportPasswordsResult | null>
  run: (sender: Sender, command: UiCommand) => Promise<unknown>
  projectRules: (sender: Sender, request: unknown) => Promise<unknown>
  agentRouting: (sender: Sender, request: unknown) => Promise<unknown>
  handlePagePermission: (sender: Sender, origin: string, name: unknown) => PermissionState | null
  handlePageLogin: (
    sender: Sender,
    senderFrame: Sender['mainFrame'] | null,
    rawArg: unknown,
  ) => void
  handlePageLoginPassed: (sender: Sender, senderFrame: Sender['mainFrame'] | null) => void
  handleLoginField: (sender: Sender, senderFrame: Sender['mainFrame'] | null, raw: unknown) => void
  handleFrameBoxResult: (
    sender: Sender,
    senderFrame: Sender['mainFrame'] | null,
    raw: unknown,
  ) => void
  handleAncestorScroll: (sender: Sender, senderFrame: Sender['mainFrame'] | null) => void
  handleFrameDismiss: (sender: Sender, senderFrame: Sender['mainFrame'] | null) => void
  handleCertificateError: (
    webContents: Sender,
    url: string,
    error: string,
    certificate: Cert,
    isMainFrame: boolean,
  ) => boolean
  hasCopiedPasswords: () => boolean
  clearCopiedPasswords: () => Promise<void>
}

function assertFromUi<Sender extends IpcSenderLike, Cert, State>(
  host: IpcHost<Sender, Cert, State>,
  event: IpcInvokeEventLike<Sender>,
): void {
  if (
    !host.isUiSender(event.sender) ||
    event.senderFrame === null ||
    event.senderFrame !== event.sender.mainFrame
  ) {
    throw new Error('Only the browser UI may call this')
  }
}

/**
 * Registers all browser IPC handlers and global `app` listeners once and returns an idempotent
 * `dispose()` teardown function.
 */
export function registerIpc<
  Sender extends IpcSenderLike = WebContents,
  Cert = Certificate,
  State = BrowserState,
>(host: IpcHost<Sender, Cert, State>, runtime: IpcRuntime<Sender, Cert>): () => void {
  const { ipcMain, app } = runtime
  const cleanups: (() => void)[] = []
  let disposed = false
  const dispose = (): void => {
    if (disposed) return
    disposed = true
    for (let index = cleanups.length - 1; index >= 0; index--) cleanups[index]?.()
  }

  const handle = (...args: IpcHandleArgs<Sender>): void => {
    ipcMain.handle(...args)
    cleanups.push(() => {
      ipcMain.removeHandler(args[0])
    })
  }

  const on = (...args: IpcOnArgs<Sender>): void => {
    ipcMain.on(...args)
    cleanups.push(() => {
      ipcMain.removeListener(...args)
    })
  }

  try {
    handle('get-state', (event: IpcInvokeEventLike<Sender>) => {
      assertFromUi(host, event)
      return host.getState(event.sender)
    })
    handle('preview', (event: IpcInvokeEventLike<Sender>, tab: number) => {
      assertFromUi(host, event)
      return host.preview(event.sender, tab)
    })
    handle('icon', (event: IpcInvokeEventLike<Sender>, tab: number) => {
      assertFromUi(host, event)
      return host.icon(event.sender, tab)
    })
    handle('history', (event: IpcInvokeEventLike<Sender>, text: string, by: VisitedBy) => {
      assertFromUi(host, event)
      return host.history(event.sender, text, by)
    })
    handle('suggest', (event: IpcInvokeEventLike<Sender>, text: string) => {
      assertFromUi(host, event)
      return host.suggest(event.sender, text)
    })
    handle('bookmarks', (event: IpcInvokeEventLike<Sender>) => {
      assertFromUi(host, event)
      return host.bookmarks(event.sender)
    })
    handle('downloads', (event: IpcInvokeEventLike<Sender>) => {
      assertFromUi(host, event)
      return host.downloads(event.sender)
    })
    handle('retry-download', (event: IpcInvokeEventLike<Sender>, id: unknown) => {
      assertFromUi(host, event)
      if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) return false
      return host.retryDownload(event.sender, id)
    })
    handle('extensions', (event: IpcInvokeEventLike<Sender>) => {
      assertFromUi(host, event)
      return host.extensions(event.sender)
    })
    handle('install-extension', (event: IpcInvokeEventLike<Sender>, input: unknown) => {
      assertFromUi(host, event)
      return host.installExtension(event.sender, input)
    })
    handle('load-unpacked-extension', (event: IpcInvokeEventLike<Sender>, dir?: unknown) => {
      assertFromUi(host, event)
      return host.loadUnpackedExtension(event.sender, dir)
    })
    handle('share-sources', (event: IpcInvokeEventLike<Sender>) => {
      assertFromUi(host, event)
      return host.shareSources(event.sender)
    })
    handle('agent-apps', (event: IpcInvokeEventLike<Sender>) => {
      assertFromUi(host, event)
      return host.agentApps(event.sender)
    })
    handle('connect-agent-app', (event: IpcInvokeEventLike<Sender>, id: string) => {
      assertFromUi(host, event)
      return host.connectAgentApp(event.sender, id)
    })
    handle('see-password', (event: IpcInvokeEventLike<Sender>, id: string) => {
      assertFromUi(host, event)
      return host.seePassword(event.sender, id)
    })
    handle('copy-password', (event: IpcInvokeEventLike<Sender>, id: string) => {
      assertFromUi(host, event)
      return host.copyPassword(event.sender, id)
    })
    handle('import-passwords', (event: IpcInvokeEventLike<Sender>) => {
      assertFromUi(host, event)
      return host.importPasswords(event.sender)
    })
    handle('run', (event: IpcInvokeEventLike<Sender>, command: UiCommand) => {
      assertFromUi(host, event)
      return host.run(event.sender, command)
    })
    handle('project-rules', (event: IpcInvokeEventLike<Sender>, request: unknown) => {
      assertFromUi(host, event)
      return host.projectRules(event.sender, request)
    })
    handle('agent-routing', (event: IpcInvokeEventLike<Sender>, request: unknown) => {
      assertFromUi(host, event)
      return host.agentRouting(event.sender, request)
    })

    on('page-permission', (event: IpcEventLike<Sender>, name: unknown) => {
      let result: PermissionState | null = null
      try {
        result = host.handlePagePermission(event.sender, event.senderFrame?.origin ?? '', name)
      } finally {
        event.returnValue = result
      }
    })
    on('page-login', (event: IpcEventLike<Sender>, rawArg: unknown) => {
      host.handlePageLogin(event.sender, event.senderFrame, rawArg)
    })
    on('page-login-passed', (event: IpcEventLike<Sender>) => {
      host.handlePageLoginPassed(event.sender, event.senderFrame)
    })
    on('page-login-field', (event: IpcEventLike<Sender>, raw: unknown) => {
      host.handleLoginField(event.sender, event.senderFrame, raw)
    })
    on('page-frame-box-result', (event: IpcEventLike<Sender>, raw: unknown) => {
      host.handleFrameBoxResult(event.sender, event.senderFrame, raw)
    })
    on('page-ancestor-scroll', (event: IpcEventLike<Sender>) => {
      host.handleAncestorScroll(event.sender, event.senderFrame)
    })
    on('page-frame-dismiss', (event: IpcEventLike<Sender>) => {
      host.handleFrameDismiss(event.sender, event.senderFrame)
    })

    const onCertificateError: CertificateErrorListener<Sender, Cert> = (
      event,
      webContents,
      url,
      error,
      certificate,
      callback,
      isMainFrame,
    ) => {
      event.preventDefault()
      let allowed = false
      try {
        allowed = host.handleCertificateError(webContents, url, error, certificate, isMainFrame)
      } finally {
        callback(allowed)
      }
    }
    app.on('certificate-error', onCertificateError)
    cleanups.push(() => {
      app.removeListener('certificate-error', onCertificateError)
    })

    let quitState: 'idle' | 'clearing' | 'done' = 'idle'
    const onWillQuit: WillQuitListener = (event) => {
      if (quitState === 'done') return
      if (quitState === 'clearing') {
        event.preventDefault()
        return
      }
      if (!host.hasCopiedPasswords()) return
      event.preventDefault()
      quitState = 'clearing'
      void Promise.resolve()
        .then(() => host.clearCopiedPasswords())
        .catch((error: unknown) => {
          console.error('Could not clear copied password on quit:', error)
        })
        .finally(() => {
          quitState = 'done'
          if (!disposed) app.quit()
        })
    }
    app.on('will-quit', onWillQuit)
    cleanups.push(() => {
      app.removeListener('will-quit', onWillQuit)
    })
  } catch (error: unknown) {
    dispose()
    throw error
  }

  return dispose
}
