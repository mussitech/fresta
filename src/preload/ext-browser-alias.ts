import { contextBridge } from 'electron'

/** Exposes `globalThis.browser` as an alias of `globalThis.chrome` in extension contexts. */
function aliasBrowserToChrome(): void {
  if (typeof location === 'undefined' || location.protocol !== 'chrome-extension:') return
  const root: unknown = globalThis
  if (typeof root !== 'object' || root === null || !('chrome' in root)) return
  const chromeApi: unknown = root.chrome
  if (typeof chromeApi !== 'object' || chromeApi === null) return
  const runtimeHolder: { runtime?: unknown } = chromeApi
  const runtime = runtimeHolder.runtime
  if (typeof runtime !== 'object' || runtime === null) return
  const idHolder: { id?: unknown } = runtime
  if (typeof idHolder.id !== 'string' || idHolder.id === '') return
  try {
    Object.defineProperty(globalThis, 'browser', {
      value: chromeApi,
      configurable: true,
      writable: true,
      enumerable: true,
    })
  } catch {
    // Some contexts already provide a non-configurable globalThis.browser.
  }
}

if (typeof location === 'undefined' || location.protocol === 'chrome-extension:') {
  if (process.contextIsolated) {
    try {
      contextBridge.executeInMainWorld({ func: aliasBrowserToChrome })
    } catch {
      aliasBrowserToChrome()
    }
  } else {
    aliasBrowserToChrome()
  }
}
