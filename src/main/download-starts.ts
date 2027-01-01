/**
 * Who started each download. The one rule: it is fixed when the download starts, and never depends on
 * the page, the tab or the agent still being there when the file arrives.
 *
 * - A request of a page: whoever drove it when it was sent, an agent or the person. Tabs and pop-up
 *   windows are pages alike. A redirect does not ask again: one request id has one author.
 * - What answers the address an agent loads is the agent's, whoever pressed in the page meanwhile:
 *   `AgentLoads` says which request or download that is. A download that a person's gesture is
 *   behind never is.
 * - No request seen (`blob:`, `data:`, or a service worker answered it): whoever sends that address
 *   from the live page the file comes from, as above.
 * - No page and no site that started it: a Retry, which only the person presses. It is the agent that
 *   got the file, if it is still connected when the file comes; else the person.
 * - No page, but a site that started it: a page that is gone. A link or a script of it goes on without
 *   it, so such a request comes first. A navigation or a frame gets here only when the page closed as
 *   the download began. Of several, an agent's comes first, then an unknown one.
 * - None of these: unknown. It is never taken as the person's where agents must ask. So is what an
 *   agent that is no longer known drove, and a request that was dropped to keep the list short.
 * - A request that ended and did not become a download is forgotten soon after.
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
/** A download begins before its request ends, or just after: a small file is there at once. */
const ENDED_LASTS = 5000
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

/** Who drives a page, or sent a request. */
export type Author = { by: 'person' } | { by: 'agent'; agent: DownloadAgent } | { by: 'unknown' }

/**
 * `driver` is the agent that last drove a page, or none: the person. One that `find` no longer knows
 * was still an agent, so it is unknown and never the person.
 */
export function authorOf(
  driver: string | undefined,
  find: (id: string) => DownloadAgent | undefined,
): Author {
  if (driver === undefined) return { by: 'person' }
  const agent = find(driver)
  return agent ? { by: 'agent', agent } : { by: 'unknown' }
}

/** What follows `#` does not ask for another file. */
const bare = (url: string): string => url.split('#', 1)[0] ?? ''

interface Load {
  url: string
  agent: string
  /** Back, forward or reload: the page asked for again may carry the site that first asked for it. */
  isHistory: boolean
  /** The main frame's navigation: this load's, to a new document or inside one, or a page's own. */
  going?: 'new' | 'same' | 'page'
}

/** What Electron says of a navigation of the main frame. A page that starts one is its initiator. */
export interface Going {
  url: string
  isSameDocument: boolean
  initiator?: object | null
}

/**
 * The address an agent is loading in each tab. The rule, which hangs on no clock and no loading state:
 *
 * - It owns the first request, or with none seen the first download, of its address that no page
 *   started (no initiator). Back, forward and reload also own one that names the site which first
 *   asked for the page, until a page starts a navigation of its own.
 * - It is over then, when a new document or its own same-document navigation commits, when the
 *   person moves the tab with the browser's controls, at the agent's next load, and with the tab.
 * - Nothing else ends it. A load that was stopped or refused looks the same as one a service worker
 *   is about to answer with a download, so it stays the agent's.
 */
export class AgentLoads {
  readonly #loads = new Map<number, Load>()

  started(tab: number, url: string, agent: string, isHistory: boolean): void {
    if (URL.canParse(url)) this.#loads.set(tab, { url: new URL(url).href, agent, isHistory })
  }

  navigating(tab: number, { url, isSameDocument, initiator }: Going): void {
    const load = this.#loads.get(tab)
    if (!load) return
    if (initiator) {
      if (!isSameDocument) load.going = 'page'
      return
    }
    // Back may skip entries of a page: the browser says where it really goes.
    if (load.isHistory) load.url = url
    load.going = isSameDocument ? 'same' : 'new'
  }

  committed(tab: number, isSameDocument: boolean): void {
    const going = this.#loads.get(tab)?.going
    if (going !== undefined && (going === 'same') === isSameDocument) this.#loads.delete(tab)
  }

  /** The agent whose load asks for this. One load, one answer. */
  claim(tab: number, url: string, initiator: string | undefined): string | undefined {
    const load = this.#loads.get(tab)
    if (!load || bare(load.url) !== bare(url)) return undefined
    if (initiator && (!load.isHistory || load.going === 'page')) return undefined
    this.#loads.delete(tab)
    return load.agent
  }

  /** The tab is gone, or the person moved it. */
  closed(tab: number): void {
    this.#loads.delete(tab)
  }

  clear(): void {
    this.#loads.clear()
  }
}

/** An agent and the tab it started the download in, or none: the person. */
export interface ByAgent {
  readonly agent: DownloadAgent
  readonly page: Tab | undefined
}

/** What Electron says is behind a download. */
export interface Asking {
  /** The origin of the page that started it, empty for the browser itself. */
  initiator: string
  hasUserGesture: boolean
}

/** Who a download of a live page is from, when none of its requests was seen. */
export interface PageAuthors {
  /** The agent whose load this is, which takes it. */
  ofLoad: (pageId: number, url: string, initiator: string) => Author | undefined
  /** Who drives the page. */
  now: (pageId: number) => Author
}

export type Start =
  | { by: 'person' }
  | { by: 'unknown' }
  | ({ by: 'agent'; isRetry: boolean; origin?: string } & ByAgent)

interface Request {
  /** Electron's, which says when it ends. */
  id: number | undefined
  url: string
  page: Tab
  author: Author
  outlivesPage: boolean
  endedAt?: number
}

const isOld = ({ endedAt }: Pick<Request, 'endedAt'>): boolean =>
  endedAt !== undefined && Date.now() - endedAt > ENDED_LASTS

/** A page with requests there was no room left to remember. */
interface Overflow {
  tab: Tab
  /** Those not over yet. */
  pending: Set<number | undefined>
  /** When the last one ended. */
  endedAt: number
}

interface Retry {
  url: string
  from: ByAgent | undefined
  /** The site of the first time: a retry has none of its own. */
  origin: string
}

const byRequest = ({ author, page }: Pick<Request, 'author' | 'page'>): Start =>
  author.by === 'agent' ? { by: 'agent', agent: author.agent, page, isRetry: false } : author

/** Asked when the file comes: by then the agent may have left, and the press is the person's. */
const byRetry = ({ from, origin }: Retry): Start =>
  from?.agent.connected ? { by: 'agent', ...from, isRetry: true, origin } : { by: 'person' }

const firstToAnswer = (requests: readonly Request[]): Request | undefined =>
  requests.find(({ author }) => author.by === 'agent') ??
  requests.find(({ author }) => author.by === 'unknown') ??
  requests[0]

const take = <Item>(items: Item[], item: Item): Item => {
  items.splice(items.indexOf(item), 1)
  return item
}

export class DownloadStarts {
  #requests: Request[] = []
  /** One for each press, in order. */
  #retries: Retry[] = []
  /** Requests of agents dropped to keep the list short, which may still turn into a download. */
  #lost: Request[] = []
  /** What is not seen from these pages is unknown, until the requests forgotten are long over. */
  readonly #overflowed = new Map<number, Overflow>()

  requested(
    address: string,
    resourceType: string,
    page: DownloadPage,
    author: Author,
    id?: number,
  ): void {
    const url = bare(sanitizeDownloadUrl(address))
    if (url === '' || !MAY_BE_DOWNLOADED.has(resourceType)) return
    // A redirect: the author of the first address stays.
    if (id !== undefined && this.#knows(id)) return
    const outlivesPage = resourceType === OUTLIVES_ITS_PAGE
    this.#requests.push({ id, url, page: tabOf(page), author, outlivesPage })
    if (this.#requests.length > MOST_KEPT) this.#drop()
  }

  #knows(id: number): boolean {
    return (
      [...this.#requests, ...this.#lost].some((one) => one.id === id) ||
      [...this.#overflowed.values()].some(({ pending }) => pending.has(id))
    )
  }

  ended(id: number, pageId: number | undefined): void {
    const endedAt = Date.now()
    for (const request of [...this.#requests, ...this.#lost]) {
      // A request that ends after its tab closed does not say which page it was.
      if (request.id === id && (pageId === undefined || request.page.id === pageId)) {
        request.endedAt ??= endedAt
      }
    }
    for (const overflow of this.#overflowed.values()) {
      if (pageId !== undefined && overflow.tab.id !== pageId) continue
      if (overflow.pending.delete(id)) overflow.endedAt = endedAt
    }
  }

  #forgetOld(): void {
    this.#requests = this.#requests.filter((one) => !isOld(one))
    this.#lost = this.#lost.filter((one) => !isOld(one))
    for (const [pageId, overflow] of this.#overflowed) {
      if (overflow.pending.size === 0 && isOld(overflow)) this.#overflowed.delete(pageId)
    }
  }

  #drop(): void {
    this.#forgetOld()
    if (this.#requests.length <= MOST_KEPT) return
    const dropped = this.#requests.shift()
    if (!dropped || dropped.author.by === 'person') return
    if (this.#lost.length < MOST_KEPT) this.#lost.push(dropped)
    else this.#overflow(dropped)
  }

  #overflow({ id, page, endedAt }: Request): void {
    const overflow = this.#overflowed.get(page.id) ?? { tab: page, pending: new Set(), endedAt: 0 }
    if (endedAt === undefined) overflow.pending.add(id)
    else overflow.endedAt = Math.max(overflow.endedAt, endedAt)
    this.#overflowed.set(page.id, overflow)
  }

  retried(url: string, from: ByAgent | undefined, origin: string): void {
    this.#retries.push({ url: bare(url), from, origin })
    if (this.#retries.length > MOST_KEPT) this.#retries.shift()
  }

  /**
   * `chain` is the addresses of the download, the first one first. `page` is the live page it comes
   * from.
   */
  startOf(
    chain: readonly string[],
    { initiator, hasUserGesture }: Asking,
    page: DownloadPage | undefined,
    authors: PageAuthors,
  ): Start {
    this.#forgetOld()
    const addresses = chain.map(bare)
    const [first = ''] = addresses
    if (page) {
      const tab = tabOf(page)
      // Before the requests: an older one of the same address must not speak for the load.
      const loaded = hasUserGesture ? undefined : authors.ofLoad(tab.id, first, initiator)
      if (loaded) return byRequest({ author: loaded, page: tab })
      const request = this.#requests.findLast((one) => one.url === first && one.page.id === tab.id)
      if (request) return byRequest(take(this.#requests, request))
      const isLost = this.#lost.some((one) => one.url === first && one.page.id === tab.id)
      if (isLost || this.#overflowed.has(tab.id)) return { by: 'unknown' }
      return byRequest({ author: authors.now(tab.id), page: tab })
    }
    if (initiator === '') {
      // The last press: one before it that never started does not speak for it.
      const retry = this.#retries.findLast(({ url }) => addresses.includes(url))
      return retry ? byRetry(take(this.#retries, retry)) : { by: 'unknown' }
    }
    const gone = this.#requests.filter((one) => one.url === first && one.page.isDestroyed())
    const outliving = gone.filter((one) => one.outlivesPage)
    const request = firstToAnswer(outliving.length > 0 ? outliving : gone)
    // The dropped one may be an agent's, whatever is left of the others.
    const mayBeLost =
      this.#lost.some((one) => one.url === first) ||
      [...this.#overflowed.values()].some(({ tab }) => tab.isDestroyed())
    if (request?.author.by !== 'agent' && mayBeLost) return { by: 'unknown' }
    return request ? byRequest(take(this.#requests, request)) : { by: 'unknown' }
  }
}
