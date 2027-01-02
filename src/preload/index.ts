import { contextBridge, ipcRenderer } from 'electron'
import type {
  AgentApp,
  BookmarkUiAction,
  BrowserApi,
  BrowserState,
  ExtensionInfo,
  ImportPasswordsResult,
  InstallExtensionResult,
  TabGhostState,
} from '../shared/types.ts'
import type { ProjectRequest } from '../shared/project-rules.ts'
import type { SeenPassword } from '../shared/logins.ts'
import type { ShareSource } from '../shared/permissions.ts'
import type { Bookmark } from '../shared/bookmarks.ts'
import type { DownloadItemInfo } from '../shared/downloads.ts'
import type { Suggestion, Visit } from '../shared/visits.ts'

let hasTabGhost = false
let latestTabGhost: TabGhostState | null = null
const tabGhostListeners = new Set<(ghost: TabGhostState | null) => void>()

ipcRenderer.on('tab-ghost', (_event: unknown, ghost: TabGhostState | null): void => {
  hasTabGhost = true
  latestTabGhost = ghost
  for (const listener of [...tabGhostListeners]) {
    listener(ghost)
  }
})

const projects = <T>(request: ProjectRequest): Promise<T> =>
  ipcRenderer.invoke('project-rules', request)

const api: BrowserApi = {
  routing: (request) => ipcRenderer.invoke('agent-routing', request),
  projects: {
    list: () => projects({ type: 'list' }),
    pick: () => projects({ type: 'pick' }),
    add: (folders, profile, inside, replaces, startOver = false) =>
      projects({ type: 'add', folders, profile, inside, replaces, startOver }),
    change: (folder, patch) => projects({ type: 'change', folder, ...patch }),
    remove: (folder) => projects({ type: 'remove', folder }),
    useNewPlace: (folder, to, replaces) =>
      projects({ type: 'use-new-place', folder, to, replaces }),
    setNoProject: (profile, startOver = false) =>
      projects({ type: 'no-project', profile, startOver }),
    access: (profile) => projects({ type: 'access', profile }),
    copyAccess: (profile, current, defaults) =>
      projects({ type: 'copy-access', profile, current, defaults }),
  },
  getState: () => ipcRenderer.invoke('get-state') as Promise<BrowserState>,
  run: (command) => ipcRenderer.invoke('run', command) as Promise<unknown>,
  preview: (tabId) => ipcRenderer.invoke('preview', tabId) as Promise<string>,
  icon: (tabId) => ipcRenderer.invoke('icon', tabId) as Promise<string>,
  history: (text, by) => ipcRenderer.invoke('history', text, by) as Promise<Visit[]>,
  bookmarks: () => ipcRenderer.invoke('bookmarks') as Promise<Bookmark[]>,
  downloads: () => ipcRenderer.invoke('downloads') as Promise<DownloadItemInfo[]>,
  retryDownload: (id) => ipcRenderer.invoke('retry-download', id) as Promise<boolean>,
  extensions: () => ipcRenderer.invoke('extensions') as Promise<ExtensionInfo[]>,
  installExtension: (input) =>
    ipcRenderer.invoke('install-extension', input) as Promise<InstallExtensionResult>,
  loadUnpackedExtension: (dir) =>
    ipcRenderer.invoke('load-unpacked-extension', dir) as Promise<InstallExtensionResult | null>,
  suggest: (text) => ipcRenderer.invoke('suggest', text) as Promise<Suggestion[]>,
  shareSources: () => ipcRenderer.invoke('share-sources') as Promise<ShareSource[] | null>,
  agentApps: () => ipcRenderer.invoke('agent-apps') as Promise<AgentApp[]>,
  connectAgentApp: (id) => ipcRenderer.invoke('connect-agent-app', id) as Promise<void>,
  seePassword: (id) => ipcRenderer.invoke('see-password', id) as Promise<SeenPassword | null>,
  copyPassword: (id) => ipcRenderer.invoke('copy-password', id) as Promise<boolean>,
  importPasswords: () =>
    ipcRenderer.invoke('import-passwords') as Promise<ImportPasswordsResult | null>,
  onState: (listener) => {
    const handler = (_event: unknown, state: BrowserState): void => {
      listener(state)
    }
    ipcRenderer.on('state', handler)
    return () => ipcRenderer.off('state', handler)
  },
  onFocusAddress: (listener) => {
    const handler = (): void => {
      listener()
    }
    ipcRenderer.on('focus-address', handler)
    return () => ipcRenderer.off('focus-address', handler)
  },
  onAgentChime: (listener) => {
    const handler = (): void => {
      listener()
    }
    ipcRenderer.on('agent-chime', handler)
    return () => ipcRenderer.off('agent-chime', handler)
  },
  onBookmarkAction: (listener) => {
    const handler = (_event: unknown, action: BookmarkUiAction): void => {
      listener(action)
    }
    ipcRenderer.on('bookmark-action', handler)
    return () => ipcRenderer.off('bookmark-action', handler)
  },
  onTabGhost: (listener) => {
    tabGhostListeners.add(listener)
    if (hasTabGhost) listener(latestTabGhost)
    return () => {
      tabGhostListeners.delete(listener)
    }
  },
}

contextBridge.exposeInMainWorld('browser', api)
