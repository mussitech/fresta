/* Minimal ambient declarations for the four `chrome.*` types referenced by
 * `electron-chrome-extensions/dist/types/browser/impl.d.ts`. */
declare namespace chrome {
  namespace tabs {
    interface CreateProperties {
      windowId?: number
      index?: number
      url?: string
      active?: boolean
      pinned?: boolean
      openerTabId?: number
    }
    interface Tab {
      id?: number
      index?: number
      windowId?: number
      active?: boolean
      pinned?: boolean
      url?: string
      title?: string
      favIconUrl?: string
      status?: string
      incognito?: boolean
      width?: number
      height?: number
    }
  }
  namespace windows {
    interface CreateData {
      url?: string | string[]
      tabId?: number
      left?: number
      top?: number
      width?: number
      height?: number
      focused?: boolean
      incognito?: boolean
      type?: string
      state?: string
    }
  }
  namespace permissions {
    interface Permissions {
      permissions?: string[]
      origins?: string[]
    }
  }
}
