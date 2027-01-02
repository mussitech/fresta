import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'

const require = createRequire(import.meta.url)

function replaceExact(source: string, find: string, replacement: string, label: string): string {
  if (!source.includes(find)) {
    throw new Error(`Hardened extension preload patch failed (${label})`)
  }
  return source.replace(find, replacement)
}

function hardenExtensionPreload(source: string): string {
  let out = source
  out = replaceExact(
    out,
    `      let result;
      try {
        result = await import_electron2.ipcRenderer.invoke("crx-msg", extensionId, fnName, ...args);
      } catch (e) {
        console.error(e);
        result = void 0;
      }
      if (true) {
        console.log(fnName, "(result)", result);
      }
      if (callback) {
        callback(result);
      } else {
        return result;
      }`,
    `      let result;
      try {
        result = await import_electron2.ipcRenderer.invoke("crx-msg", extensionId, fnName, ...args);
      } catch (e) {
        console.error(e);
        if (callback) {
          callback(void 0);
          return;
        }
        throw e;
      }
      if (callback) {
        callback(result);
      } else {
        return result;
      }`,
    'invokeExtension-error-propagation',
  )
  out = replaceExact(
    out,
    `      invokeExtension(extensionId, "runtime.connectNative", {}, connectionId, application);`,
    `      invokeExtension(extensionId, "runtime.connectNative", {}, connectionId, application).catch(() => {
        disconnect();
      });`,
    'connectNative-catch',
  )
  out = replaceExact(
    out,
    `    function mainWorldScript() {
      const electron = globalThis.electron || electronContext;`,
    `    function mainWorldScript(bridge) {
      if (typeof location === "undefined" || location.protocol !== "chrome-extension:") return;
      const electron = bridge;`,
    'mainWorldScript-bridge-arg',
  )
  out = replaceExact(out, `      delete globalThis.electron;\n`, '', 'remove-delete-electron')
  out = replaceExact(
    out,
    `    if (!process.contextIsolated) {
      console.warn(\`injectExtensionAPIs: context isolation disabled in \${location.href}\`);
      mainWorldScript();
      return;
    }
    try {
      import_electron2.contextBridge.exposeInMainWorld("electron", electronContext);
      if ("executeInMainWorld" in import_electron2.contextBridge) {
        ;
        import_electron2.contextBridge.executeInMainWorld({
          func: mainWorldScript
        });
      } else {
        import_electron2.webFrame.executeJavaScript(\`(\${mainWorldScript}());\`);
      }
    } catch (error) {`,
    `    if (!process.contextIsolated) {
      mainWorldScript(electronContext);
      return;
    }
    try {
      import_electron2.contextBridge.executeInMainWorld({
        func: mainWorldScript,
        args: [electronContext]
      });
    } catch (error) {`,
    'no-exposeInMainWorld-electron',
  )
  out = replaceExact(
    out,
    `  if (process.type === "service-worker" || location.href.startsWith("chrome-extension://")) {
    injectExtensionAPIs();
  }`,
    `  const isExtensionOrigin = () => {
    if (typeof location !== "undefined") return location.protocol === "chrome-extension:";
    if (process.contextIsolated && import_electron2.contextBridge) {
      try {
        return import_electron2.contextBridge.executeInMainWorld({
          func: () => typeof location !== "undefined" && location.protocol === "chrome-extension:"
        }) === true;
      } catch {
        return false;
      }
    }
    return false;
  };
  if (isExtensionOrigin()) {
    injectExtensionAPIs();
  }`,
    'strict-chrome-extension-protocol',
  )
  if (out.includes('exposeInMainWorld("electron"') || out.includes('globalThis.electron')) {
    throw new Error('Hardened extension preload still references globalThis.electron')
  }
  return out
}

/** Writes the hardened extension API preload beside the bundled main entry in dev and builds. */
const copyExtensionPreload: Plugin = {
  name: 'copy-extension-preload',
  closeBundle() {
    const source = require.resolve('electron-chrome-extensions/preload')
    const target = resolve('out/main/chrome-extension-api.preload.js')
    mkdirSync(dirname(target), { recursive: true })
    const patched = hardenExtensionPreload(readFileSync(source, 'utf8'))
    writeFileSync(target, patched, 'utf8')
  },
}

/** The browser's own screens load nothing from outside. Live reload needs more, so only in builds. */
const policy: Plugin = {
  name: 'content-security-policy',
  apply: 'build',
  transformIndexHtml: () => [
    {
      tag: 'meta',
      attrs: {
        'http-equiv': 'Content-Security-Policy',
        content:
          "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; base-uri 'none'; form-action 'none'",
      },
      injectTo: 'head-prepend',
    },
  ],
}

export default defineConfig({
  main: {
    plugins: [copyExtensionPreload],
    build: {
      rolldownOptions: {
        input: {
          index: 'src/main/index.ts',
          connector: 'src/main/connector.ts',
          'route-worker': 'src/main/route-worker.ts',
        },
      },
    },
  },
  preload: {
    build: {
      rolldownOptions: {
        input: {
          index: 'src/preload/index.ts',
          page: 'src/preload/page.ts',
          extBrowserAlias: 'src/preload/ext-browser-alias.ts',
        },
      },
    },
  },
  renderer: { plugins: [react(), policy] },
})
