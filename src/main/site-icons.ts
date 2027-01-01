import type { Event as ElectronEvent, WebContents } from 'electron'
import { isFromOutsideIn } from './local-network.ts'

const MAX_BYTES = 256 * 1024
const TIMEOUT = 10_000
/** Of a picture kept in a file, as text. */
const MAX_KEPT = 32 * 1024

/** Reads up to a limit: a page chooses the address, so the answer can be anything. */
async function readImage(page: WebContents, url: string): Promise<string | null> {
  const options = { signal: AbortSignal.timeout(TIMEOUT) }
  const response = await (url.startsWith('data:') ? fetch(url) : page.session.fetch(url, options))
  const type = response.headers.get('content-type')?.split(';')[0]?.trim() ?? ''
  if (!response.ok || !response.body || !/^image\/[\w.+-]+$/.test(type)) return null
  const parts: Uint8Array[] = []
  let size = 0
  for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += part.length
    if (size > MAX_BYTES) return null
    parts.push(part)
  }
  return `data:${type};base64,${Buffer.concat(parts).toString('base64')}`
}

/** The small pictures sites have for themselves, one per tab. */
export class SiteIcons {
  readonly #onChange: () => void
  readonly #icons = new Map<number, { version: number; origin: string; image: string }>()
  #version = 0
  #disposed = false

  constructor(onChange: () => void) {
    this.#onChange = onChange
  }

  /** Changes with the picture; 0 when there is none. */
  versionOf(tab: number): number {
    return this.#icons.get(tab)?.version ?? 0
  }

  imageOf(tab: number): string {
    return this.#icons.get(tab)?.image ?? ''
  }

  /** The picture for keeping in a file; empty when it is too big for that. */
  keptOf(tab: number): string {
    const image = this.imageOf(tab)
    return image.length > MAX_KEPT ? '' : image
  }

  /** The picture from last time, until the page is there. */
  restore(tab: number, url: string, image: string): void {
    if (this.#disposed || image === '') return
    this.#icons.set(tab, { version: ++this.#version, origin: new URL(url).origin, image })
  }

  /** Drops the cached favicon for a closed tab. */
  forget(tab: number): void {
    this.#icons.delete(tab)
  }

  /**
   * Watches favicon and navigation events for `tab` and returns an idempotent unwatch callback
   * that detaches listeners without discarding the cached icon (for live tab transfer).
   */
  watch(tab: number, page: WebContents): () => void {
    if (this.#disposed) return () => undefined
    const onFavicon = (_event: ElectronEvent, urls: string[]): void => {
      if (this.#disposed) return
      const url = urls.find((one) => /^(https?|data):/i.test(one))
      // The browser fetches it by itself: a page may not send it into this computer or its network.
      // By the origin, not the address: a `blob:` page of a site outside is outside.
      const { origin } = page.mainFrame
      if (url === undefined || isFromOutsideIn(origin, url)) return
      readImage(page, url)
        .then((image) => {
          if (
            this.#disposed ||
            image === null ||
            page.isDestroyed() ||
            page.mainFrame.origin !== origin
          ) {
            return
          }
          this.#icons.set(tab, { version: ++this.#version, origin, image })
          this.#onChange()
        })
        .catch(() => {
          // A site without its picture is still a site.
        })
    }
    const onNavigate = (): void => {
      if (this.#icons.get(tab)?.origin !== page.mainFrame.origin) this.#icons.delete(tab)
    }
    const onDestroyed = (): void => {
      this.#icons.delete(tab)
    }
    page.on('page-favicon-updated', onFavicon)
    page.on('did-navigate', onNavigate)
    page.on('destroyed', onDestroyed)
    return () => {
      if (page.isDestroyed()) return
      page.off('page-favicon-updated', onFavicon)
      page.off('did-navigate', onNavigate)
      page.off('destroyed', onDestroyed)
    }
  }

  dispose(): void {
    this.#disposed = true
    this.#icons.clear()
  }
}
