/**
 * Who started each download. The one rule: it is fixed when the download starts, and never depends on
 * the page, the tab or the agent still being there when the file arrives.
 *
 * - A request of a page: whoever drove it when it was sent, an agent or the person. Tabs and pop-up
 *   windows are pages alike.
 * - No request seen (`blob:`, `data:`): whoever drives the live page the file comes from.
 * - No page and no site that started it: a Retry, which only the person presses. It is the agent that
 *   got the file, while it is connected; else the person.
 * - No page, but a site that started it: a page that is gone. A navigation and a frame die with their
 *   page, so only a link or a script of it gets here. Of two such requests, an agent's comes first.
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
/** What Electron calls a download a page asks for by itself: it goes on after the page is gone. */
const OUTLIVES_ITS_PAGE = 'other'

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
  outlivesPage: boolean
}

interface Retry {
  url: string
  from: ByAgent | undefined
  /** The site of the first time: a retry has none of its own. */
  origin: string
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
    const outlivesPage = resourceType === OUTLIVES_ITS_PAGE
    this.#requests.push({ url, page: tabOf(page), agent, outlivesPage })
    if (this.#requests.length > MOST_KEPT) this.#requests.shift()
  }

  retried(url: string, from: ByAgent | undefined, origin: string): void {
    this.#retries.push({ url: bare(url), from, origin })
    if (this.#retries.length > MOST_KEPT) this.#retries.shift()
  }

  /**
   * `chain` is the addresses of the download, the first one first; `initiator` the origin of what
   * started it, empty for the browser itself. `page` is the live page it comes from, and `driver` says
   * who drives that now.
   */
  startOf(
    chain: readonly string[],
    initiator: string,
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
    if (initiator === '') {
      // The last press: one before it that never started does not speak for it.
      const retry = this.#retries.findLast(({ url }) => addresses.includes(url))
      return retry ? byRetry(take(this.#retries, retry)) : { by: 'unknown' }
    }
    const gone = this.#requests.filter(
      (one) => one.url === first && one.outlivesPage && one.page.isDestroyed(),
    )
    const request = gone.find(({ agent }) => agent) ?? gone[0]
    return request ? byRequest(take(this.#requests, request)) : { by: 'unknown' }
  }

  clear(): void {
    this.#requests = []
    this.#retries = []
  }
}
