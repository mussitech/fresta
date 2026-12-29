import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'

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
          "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'",
      },
      injectTo: 'head-prepend',
    },
  ],
}

export default defineConfig({
  main: {
    build: {
      rolldownOptions: {
        input: { index: 'src/main/index.ts', connector: 'src/main/connector.ts' },
      },
    },
  },
  preload: {
    build: {
      rolldownOptions: { input: { index: 'src/preload/index.ts', page: 'src/preload/page.ts' } },
    },
  },
  renderer: { plugins: [react(), policy] },
})
