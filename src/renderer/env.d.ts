/// <reference types="vite/client" />
import type { BrowserApi } from '../shared/types.ts'

declare global {
  interface Window {
    browser: BrowserApi
  }
}
