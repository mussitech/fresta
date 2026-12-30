import { contextBridge, ipcRenderer } from 'electron'
import type { AgentApp, BrowserApi, BrowserState, ImportPasswordsResult } from '../shared/types.ts'
import type { SeenPassword } from '../shared/logins.ts'
import type { ShareSource } from '../shared/permissions.ts'
import type { Bookmark } from '../shared/bookmarks.ts'
import type { DownloadItemInfo } from '../shared/downloads.ts'
import type { Suggestion, Visit } from '../shared/visits.ts'

const api: BrowserApi = {
  getState: () => ipcRenderer.invoke('get-state') as Promise<BrowserState>,
  run: (command) => ipcRenderer.invoke('run', command) as Promise<void>,
  preview: (tabId) => ipcRenderer.invoke('preview', tabId) as Promise<string>,
  icon: (tabId) => ipcRenderer.invoke('icon', tabId) as Promise<string>,
  history: (text, by) => ipcRenderer.invoke('history', text, by) as Promise<Visit[]>,
  bookmarks: () => ipcRenderer.invoke('bookmarks') as Promise<Bookmark[]>,
  downloads: () => ipcRenderer.invoke('downloads') as Promise<DownloadItemInfo[]>,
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
}

contextBridge.exposeInMainWorld('browser', api)
