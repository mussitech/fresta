import { contextBridge, ipcRenderer } from 'electron'

type StateOf = (name: string) => PermissionState | null

/**
 * Runs in the page's own world, so it can use nothing from outside.
 * The methods are wrapped, not replaced: a site can tell a replaced one from the browser's own.
 */
function correctStates(stateOf: StateOf, onChange: (listener: () => void) => void): void {
  if (!window.isSecureContext) return
  const given: { status: PermissionStatus; name: string; state: PermissionState }[] = []

  // eslint-disable-next-line @typescript-eslint/unbound-method -- the proxy passes `this` on
  const { query } = Permissions.prototype
  Permissions.prototype.query = new Proxy(query, {
    apply: async (target, self: Permissions, args: [PermissionDescriptor]) => {
      const status = await Reflect.apply(target, self, args)
      const { name } = args[0]
      const state = stateOf(name)
      if (state === null) return status
      const entry = { status, name, state }
      Object.defineProperty(status, 'state', { configurable: true, get: () => entry.state })
      given.push(entry)
      return status
    },
  })

  const permission = Object.getOwnPropertyDescriptor(Notification, 'permission')
  if (permission?.get) {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- the proxy passes `this` on
    const get = new Proxy(permission.get, {
      apply: () => {
        const state = stateOf('notifications') ?? 'denied'
        return state === 'prompt' ? 'default' : state
      },
    })
    Object.defineProperty(Notification, 'permission', { ...permission, get })
  }

  onChange(() => {
    for (const entry of given) {
      const state = stateOf(entry.name)
      if (state === null || state === entry.state) continue
      entry.state = state
      entry.status.dispatchEvent(new Event('change'))
    }
  })
}

/**
 * Electron tells pages "denied" for what the person was not asked yet, and never says when that
 * changes. Sites that look before asking, as those for calls do, would take it for a no.
 */
export function tellPermissionStates(): void {
  const stateOf: StateOf = (name) =>
    ipcRenderer.sendSync('page-permission', name) as PermissionState | null
  const onChange = (listener: () => void): void => {
    ipcRenderer.on('permissions-changed', () => {
      listener()
    })
  }
  contextBridge.executeInMainWorld({ func: correctStates, args: [stateOf, onChange] })
}
