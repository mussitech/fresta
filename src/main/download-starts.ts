/**
 * Who started each download. The one rule: it is fixed when the download starts, and never depends on
 * the page, the tab or the agent still being there when the file arrives.
 *
 * - A request of a page: whoever drove it when it was sent, an agent or the person. Tabs and pop-up
 *   windows are pages alike. A redirect does not ask again: one request id has one author.
 * - In a tab that an agent was the last to send somewhere from the browser's side, what answers that
 *   move is the agent's, whoever pressed in the page since: `AgentMoves`.
 * - No request seen (`blob:`, `data:`, or a service worker answered it): whoever sends that address
 *   from the live page the file comes from, as above.
 * - A load that a service worker answers sends none: it is from whoever drove the page when it began.
 * - An agent's load of an address with no request sent yet takes the person's requests of it in that
 *   tab, as they cannot be told apart. Whatever else an agent does there leaves them as they are.
 * - Several requests of one page for one address: an agent's comes first, then an unknown one.
 * - No page and no site that started it: a Retry, which only the person presses. It is the agent that
 *   got the file, if it is still connected when the file comes; else the person.
 * - No page otherwise: a page that is gone. A link or a script of it goes on without it, so such a
 *   request comes first. A navigation or a frame gets here only when the page closed as the download
 *   began. Of several, an agent's comes first, then an unknown one.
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
// shortcut: past this an agent's oldest load makes its tab unknown until closed; expire by frame if a
// real tab ever gets there.
const MOST_LOADS = 2000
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

interface Move {
  agent: string
  isHistory: boolean
  /** The addresses the browser itself began to load since the move. */
  loaded: Set<string>
  /** The one of the main frame whose request is not sent yet. */
  awaited: string | undefined
}

/**
 * The tabs that an agent was the last to send somewhere from the browser's side: by an address, Back,
 * Forward or Reload.
 *
 * - A page that starts a download is named by it. What answers an address never is, so in such a tab
 *   a download that names none and has no gesture behind it is the agent's.
 * - After Back, Forward or Reload the answer may name the site that first asked for the page. It is
 *   the agent's too if its first address is one the browser itself began to load since then.
 * - Only the person's own move from the browser's side, the agent's next one and the end of the tab
 *   change this. Nothing a page does ends it or uses it up, so none can take the agent's file.
 */
export class AgentMoves {
  readonly #moves = new Map<number, Move>()

  byAgent(tab: number, agent: string, isHistory: boolean): void {
    this.#moves.set(tab, { agent, isHistory, loaded: new Set(), awaited: undefined })
  }

  /** A new document begins to load in the tab, in any frame, by the browser itself or by a page. */
  began(tab: number, address: string, isBrowsers: boolean, isMainFrame: boolean): void {
    const move = this.#moves.get(tab)
    if (!move) return
    const url = bare(sanitizeDownloadUrl(address))
    if (isBrowsers && url !== '') move.loaded.add(url)
    if (isMainFrame) move.awaited = isBrowsers ? url : undefined
  }

  /**
   * The agent whose move this request of the main frame is: kept with the request, which outlives the
   * tab.
   */
  sentBy(tab: number, address: string): string | undefined {
    const move = this.#moves.get(tab)
    if (!move || move.awaited !== bare(sanitizeDownloadUrl(address))) return undefined
    move.awaited = undefined
    return move.agent
  }

  /** The agent whose move this download may answer. `url` is its first address. */
  ownerOf(tab: number, url: string, { initiator, hasUserGesture }: Asking): string | undefined {
    const move = this.#moves.get(tab)
    if (!move || hasUserGesture) return undefined
    const isAnswer = initiator === '' || (move.isHistory && move.loaded.has(url))
    return isAnswer ? move.agent : undefined
  }

  /** The tab is gone, or the person moved it. */
  forget(tab: number): void {
    this.#moves.delete(tab)
  }

  clear(): void {
    this.#moves.clear()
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
  /** The agent whose move of the page this download may answer. */
  ofMove: (pageId: number, url: string, asking: Asking) => Author | undefined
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

/** A document that began to load in a tab, which a service worker may answer with no request. */
interface Load {
  url: string
  page: Tab
  author: Author
  /** Its request was seen, which stands for it from then on. */
  isSent: boolean
}

const keyOf = (page: number, url: string): string => `${page} ${url}`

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

const firstToAnswer = <Item extends { author: Author }>(
  requests: readonly Item[],
): Item | undefined =>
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
  /** By page and address. An agent's stays over a later one of the person's. */
  readonly #loads = new Map<string, Load>()
  /** What is not seen from these pages is unknown, until the requests forgotten are long over. */
  readonly #overflowed = new Map<number, Overflow>()

  /**
   * A new document begins to load in a tab, in any frame. `isPersonsMove` says that a control of the
   * person asked for it in the main frame: what began before it is over.
   */
  began(address: string, page: Tab, author: Author, isPersonsMove: boolean): void {
    if (isPersonsMove) {
      for (const [key, load] of this.#loads) if (load.page.id === page.id) this.#loads.delete(key)
    }
    const url = bare(sanitizeDownloadUrl(address))
    if (url === '') return
    const key = keyOf(page.id, url)
    const before = this.#loads.get(key)
    if (author.by === 'person' && before && before.author.by !== 'person') return
    this.#loads.delete(key)
    this.#loads.set(key, { url, page, author, isSent: false })
    if (author.by !== 'person') {
      for (const request of this.#requests) {
        const isSame = request.url === url && request.page.id === page.id
        if (isSame && request.author.by === 'person') request.author = author
      }
    }
    if (this.#loads.size > MOST_LOADS) this.#dropLoad()
  }

  /** The person's go first: what no longer says so is from who drives the page. */
  #dropLoad(): void {
    const all = [...this.#loads]
    const dropped = all.find(([, { author }]) => author.by === 'person') ?? all[0]
    if (!dropped) return
    const [key, { author, page }] = dropped
    this.#loads.delete(key)
    if (author.by !== 'person') this.#overflow({ id: undefined, page })
  }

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
    const load = this.#loads.get(keyOf(page.id, url))
    let from = author
    if (load && author.by !== 'person') load.isSent = true
    else if (load && !load.isSent) from = load.author
    this.#requests.push({ id, url, page: tabOf(page), author: from, outlivesPage })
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

  #overflow({ id, page, endedAt }: Pick<Request, 'id' | 'page' | 'endedAt'>): void {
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
      // Before the requests: one of the same address must not speak for what the agent asked.
      const moved = authors.ofMove(tab.id, first, { initiator, hasUserGesture })
      const seen = this.#requests.filter((one) => one.url === first && one.page.id === tab.id)
      if (moved) {
        // Its request, if one was seen, is used up with it.
        const own = seen.find(({ author }) => author.by === moved.by)
        if (own) take(this.#requests, own)
        return byRequest({ author: moved, page: tab })
      }
      const request = firstToAnswer(seen)
      if (request) {
        // Beside others of its address, an agent's is not used up: a page's decoy would leave the
        // agent's file to the person's.
        const stays = request.author.by === 'agent' && seen.length > 1
        return byRequest(stays ? request : take(this.#requests, request))
      }
      const isLost = this.#lost.some((one) => one.url === first && one.page.id === tab.id)
      if (isLost || this.#overflowed.has(tab.id)) return { by: 'unknown' }
      const load = this.#loads.get(keyOf(tab.id, first))
      return byRequest(load ?? { author: authors.now(tab.id), page: tab })
    }
    if (initiator === '') {
      // The last press: one before it that never started does not speak for it.
      const retry = this.#retries.findLast(({ url }) => addresses.includes(url))
      if (retry) return byRetry(take(this.#retries, retry))
    }
    const gone = this.#requests.filter((one) => one.url === first && one.page.isDestroyed())
    const outliving = gone.filter((one) => one.outlivesPage)
    const loads = [...this.#loads.values()].filter(
      (one) => one.url === first && !one.isSent && one.page.isDestroyed(),
    )
    const found = firstToAnswer([...(outliving.length > 0 ? outliving : gone), ...loads])
    // The dropped one may be an agent's, whatever is left of the others.
    const mayBeLost =
      this.#lost.some((one) => one.url === first) ||
      [...this.#overflowed.values()].some(({ tab }) => tab.isDestroyed())
    if (found?.author.by !== 'agent' && mayBeLost) return { by: 'unknown' }
    if (!found) return { by: 'unknown' }
    if ('isSent' in found) this.#loads.delete(keyOf(found.page.id, found.url))
    else take(this.#requests, found)
    return byRequest(found)
  }
}
