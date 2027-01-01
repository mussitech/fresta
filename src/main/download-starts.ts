/**
 * Who started each download. The one rule: it is fixed when the download starts, and never depends on
 * the page, the tab or the agent still being there when the file arrives.
 *
 * - A request of a page: whoever drove it when it was sent, an agent or the person. Tabs and pop-up
 *   windows are pages alike.
 * - No request seen (`blob:`, `data:`): whoever drives the live page the file comes from.
 * - No page: a Retry, or a request of a page that is gone. Of those, one that names an agent comes
 *   first. A Retry is the agent that got the file, while it is connected; else the person.
 * - None of these: unknown. It is never taken as the person's where agents must ask.
 *
 * Only the id of a page is kept: a destroyed one is never read.
 */
import { sanitizeDownloadUrl } from '../shared/downloads.ts'
import type { DownloadAgent, DownloadPage } from './downloads.ts'

/** Requests that can turn into a download: a page that goes there, a frame, an object, a link. */
const MAY_BE_DOWNLOADED: ReadonlySet<string> = new Set(['mainFrame', 'subFrame', 'object', 'other'])
// shortcut: the last ones only; an older request whose tab closed is unknown. Key by request if
// Electron ever tells which one a download comes from.
const MOST_KEPT = 500
/** A retry that has not started by now is not going to. */
const RETRY_WAITS = 5 * 60_000

/** A page as it is remembered: by its id, read while it was there. */
export interface Tab {
  readonly id: number
  isDestroyed: () => boolean
}

const tabOf = (page: DownloadPage): Tab => ({
  id: page.id,
  isDestroyed: () => page.isDestroyed(),
})

/** An agent and the tab it started the download in, or none: the person. */
export interface ByAgent {
  readonly agent: DownloadAgent
  readonly page: Tab | undefined
}

export type Start =
  | { by: 'person' }
  | { by: 'unknown' }
  | ({ by: 'agent'; isRetry: boolean; origin?: string } & ByAgent)

interface Request {
  url: string
  page: Tab
  agent: DownloadAgent | undefined
}

interface Retry {
  url: string
  from: ByAgent | undefined
  /** The site of the first time: a retry has none of its own. */
  origin: string
  until: number
}

/** What follows `#` does not ask for another file. */
const bare = (url: string): string => url.split('#', 1)[0] ?? ''

const byRequest = ({ agent, page }: Pick<Request, 'agent' | 'page'>): Start =>
  agent ? { by: 'agent', agent, page, isRetry: false } : { by: 'person' }

const byRetry = ({ from, origin }: Retry): Start =>
  from ? { by: 'agent', ...from, isRetry: true, origin } : { by: 'person' }

const take = <Item>(items: Item[], item: Item): Item => {
  items.splice(items.indexOf(item), 1)
  return item
}

export class DownloadStarts {
  #requests: Request[] = []
  /** One for each press, in order. */
  #retries: Retry[] = []

  requested(
    address: string,
    resourceType: string,
    page: DownloadPage,
    agent: DownloadAgent | undefined,
  ): void {
    const url = bare(sanitizeDownloadUrl(address))
    if (url === '' || !MAY_BE_DOWNLOADED.has(resourceType)) return
    this.#requests.push({ url, page: tabOf(page), agent })
    if (this.#requests.length > MOST_KEPT) this.#requests.shift()
  }

  retried(url: string, from: ByAgent | undefined, origin: string): void {
    this.#retries.push({ url: bare(url), from, origin, until: Date.now() + RETRY_WAITS })
    if (this.#retries.length > MOST_KEPT) this.#retries.shift()
  }

  /**
   * `chain` is the addresses of the download, the first one first. `page` is the live page it comes
   * from, and `driver` says who drives that now.
   */
  startOf(
    chain: readonly string[],
    page: DownloadPage | undefined,
    driver: (pageId: number) => DownloadAgent | undefined,
  ): Start {
    const addresses = chain.map(bare)
    const [first] = addresses
    if (page) {
      const tab = tabOf(page)
      const request = this.#requests.findLast((one) => one.url === first && one.page.id === tab.id)
      return byRequest(
        request ? take(this.#requests, request) : { agent: driver(tab.id), page: tab },
      )
    }
    this.#retries = this.#retries.filter(({ until }) => until >= Date.now())
    const retries = this.#retries.filter(({ url }) => addresses.includes(url))
    const gone = this.#requests.filter((one) => one.url === first && one.page.isDestroyed())
    const retryOfAgent = retries.find(({ from }) => from)
    if (retryOfAgent) return byRetry(take(this.#retries, retryOfAgent))
    const requestOfAgent = gone.find(({ agent }) => agent)
    if (requestOfAgent) return byRequest(take(this.#requests, requestOfAgent))
    const [retry] = retries
    if (retry) return byRetry(take(this.#retries, retry))
    const [request] = gone
    return request ? byRequest(take(this.#requests, request)) : { by: 'unknown' }
  }

  clear(): void {
    this.#requests = []
    this.#retries = []
  }
}
