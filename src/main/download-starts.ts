/**
 * Who started each download. The one rule: it is fixed when the download starts, and never depends on
 * the page, the tab or the agent still being there when the file arrives.
 *
 * - A request of a page: whoever drove the tab when it was sent, an agent or the person.
 * - Retry: the agent that got it, while it is connected; else the person, who pressed it.
 * - No request seen (`blob:`, `data:`): whoever drives the live page the file comes from.
 * - None of these: unknown. It is never taken as the person's where agents must ask.
 */
import { sanitizeDownloadUrl } from '../shared/downloads.ts'
import type { DownloadAgent, DownloadPage } from './downloads.ts'

/** Requests that can turn into a download: a page that goes there, a frame, a download link. */
const MAY_BE_DOWNLOADED: ReadonlySet<string> = new Set(['mainFrame', 'subFrame', 'other'])
// shortcut: the last requests only; an older one whose tab closed is unknown. Key by request if
// Electron ever tells which one a download comes from.
const MOST_KEPT = 500
/** A retry that has not started by now is not going to. */
const RETRY_WAITS = 5 * 60_000

/** An agent and the tab it started the download in, or none: the person. */
export interface ByAgent {
  readonly agent: DownloadAgent
  readonly page: DownloadPage | undefined
}

export type Start =
  | { by: 'person' }
  | { by: 'unknown' }
  | ({ by: 'agent'; isRetry: boolean; origin?: string } & ByAgent)

interface Request {
  url: string
  page: DownloadPage
  agent: DownloadAgent | undefined
}

interface Retry {
  from: ByAgent | undefined
  /** The site of the first time: a retry has none of its own. */
  origin: string
  until: number
}

const byRequest = ({ agent, page }: Pick<Request, 'agent' | 'page'>): Start =>
  agent ? { by: 'agent', agent, page, isRetry: false } : { by: 'person' }

export class DownloadStarts {
  #requests: Request[] = []
  readonly #retries = new Map<string, Retry>()

  requested(
    address: string,
    resourceType: string,
    page: DownloadPage,
    agent: DownloadAgent | undefined,
  ): void {
    const url = sanitizeDownloadUrl(address)
    if (url === '' || !MAY_BE_DOWNLOADED.has(resourceType)) return
    this.#requests.push({ url, page, agent })
    if (this.#requests.length > MOST_KEPT) this.#requests.shift()
  }

  /** One per address: the last press says who wants it. */
  retried(url: string, from: ByAgent | undefined, origin: string): void {
    this.#retries.set(url, { from, origin, until: Date.now() + RETRY_WAITS })
  }

  /**
   * `chain` is the addresses of the download, the first one first. `driver` says who drives its page
   * now.
   */
  startOf(
    chain: readonly string[],
    page: DownloadPage | undefined,
    driver: (pageId: number) => DownloadAgent | undefined,
  ): Start {
    const [first] = chain
    if (page) {
      const index = this.#requests.findLastIndex(
        (request) => request.url === first && request.page.id === page.id,
      )
      const [request] = index === -1 ? [] : this.#requests.splice(index, 1)
      return byRequest(request ?? { agent: driver(page.id), page })
    }
    for (const url of chain) {
      const retry = this.#retries.get(url)
      if (!retry) continue
      this.#retries.delete(url)
      if (retry.until < Date.now()) continue
      const { from, origin } = retry
      return from ? { by: 'agent', ...from, isRetry: true, origin } : { by: 'person' }
    }
    // Only a page that is gone can have sent it. Of two such, the agent's: it is the one to ask.
    const gone = this.#requests.filter(
      (request) => request.url === first && request.page.isDestroyed(),
    )
    const request = gone.find(({ agent }) => agent) ?? gone[0]
    if (!request) return { by: 'unknown' }
    this.#requests.splice(this.#requests.indexOf(request), 1)
    return byRequest(request)
  }

  clear(): void {
    this.#requests = []
    this.#retries.clear()
  }
}
