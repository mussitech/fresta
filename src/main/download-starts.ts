/**
 * Who started each download. The one rule: it is fixed when the download starts, and never depends on
 * the page, the tab or the agent still being there when the file arrives.
 *
 * A request has the author who drove its page when it was sent, an agent or the person, and who drives
 * it later changes nothing. Tabs and pop-up windows are pages alike. A redirect does not ask again:
 * one request id has one author. A download takes one request, which speaks for no other, but for the
 * one case in 2.
 *
 * Of several requests that fit, the newest gives the author; but the person's may still be waiting for
 * its file, so it comes before a newer one of an agent's. Which file a request brings is not told: once
 * the person's gives a file its author, the agent's that fit are the person's too, and wait for its
 * request as well.
 *
 * A download of a live page is of the first of these that can tell:
 *
 * 1. Unknown, when a request of that tab was dropped to keep the list short and none of the person's
 *    from the starter the download names is left.
 * 2. A request from that starter: the person's, or else one asked for as a download and not as a page.
 *    The person's always comes first. While the address an agent sent the tab to has no request, the
 *    person's is not used up: the file may be what that move brings, with the person's still to come.
 *    So an agent's file can be the person's, also each later one asked for while their request is open.
 * 3. The agent whose move of the tab it answers, whoever pressed in the page since: `AgentMoves`.
 * 4. Any other request of its page and address.
 * 5. Whoever drives the page as it arrives: no request is seen for `blob:`, `data:`, or what a service
 *    worker answers.
 *
 * With no live page:
 *
 * - No page and no site that started it: a Retry, which only the person presses. It is the agent that
 *   got the file, if it is still connected when the file comes; else the person.
 * - No page otherwise: a page that is gone, and its requests of that address, as above.
 * - None of these: unknown. It is never taken as the person's where agents must ask. So is what an
 *   agent that is no longer known drove, and, where none of the person's fits, what a closed tab with
 *   a dropped request may have sent.
 * - A request that ended and did not become a download is forgotten soon after.
 *
 * Only the id of a page is kept: a destroyed one is never read.
 */
import { sanitizeDownloadUrl } from '../shared/downloads.ts'
import type { DownloadAgent, DownloadPage } from './downloads.ts'

/** Requests that can turn into a download: a page that goes there, a frame, an object, a link. */
const MAY_BE_DOWNLOADED: ReadonlySet<string> = new Set(['mainFrame', 'subFrame', 'object', 'other'])
// shortcut: the last ones of each tab only; past that, what is not the person's is unknown. Key by
// request if Electron ever tells which one a download comes from.
const MOST_KEPT = 500
/** A download begins before its request ends, or a few milliseconds after. */
const ENDED_LASTS = 1000
/**
 * What Electron calls the request of a download: of a link or a script that downloads, or the Download
 * of a viewer. It goes on after the page is gone.
 */
const AS_DOWNLOAD = 'other'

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
 *   change this. Nothing a page does ends it or uses it up. A request of the person's still comes
 *   first (`startOf`, step 2), so it can take what the move brings.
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

  /** Whether the address the agent sent the tab to has yet to be asked of the network. */
  awaits(tab: number, url: string): boolean {
    return this.#moves.get(tab)?.awaited === url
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

/** What says who a download of a live page is from, beside its requests. */
export interface PageAuthors {
  /** The agent whose move of the page this download may answer. */
  ofMove: (pageId: number, url: string, asking: Asking) => Author | undefined
  /** Whether what that move asked for is still on its way, with no request seen. */
  awaits: (pageId: number, url: string) => boolean
  /** Who drives the page. */
  now: (pageId: number) => Author
}

export type Start =
  | { by: 'person' }
  | { by: 'unknown' }
  | ({ by: 'agent'; isRetry: boolean; origin?: string } & ByAgent)

interface Request {
  /**
   * Electron's ids of the requests not over yet that this one may stand for: its own, and those of the
   * person's taken before it.
   */
  pending: Set<number | undefined>
  url: string
  page: Tab
  author: Author
  isDownload: boolean
  /** The origin of the page that sent it, empty for the browser itself. */
  initiator: string
  /** When the last of `pending` ended. */
  endedAt?: number | undefined
}

const isOld = ({ endedAt }: Pick<Request, 'endedAt'>): boolean =>
  endedAt !== undefined && Date.now() - endedAt > ENDED_LASTS

/** A page with requests there was no room left to remember, of the person's or not. */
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

const isPersons = ({ author }: Request): boolean => author.by === 'person'

const answering = (requests: readonly Request[]): Request | undefined =>
  requests.findLast(isPersons) ?? requests.at(-1)

/** The file of the person may be the one still to come of `fitting`. */
const shareWithPerson = (taken: Request, fitting: readonly Request[]): void => {
  if (!isPersons(taken)) return
  for (const other of fitting) {
    other.author = taken.author
    for (const id of taken.pending) other.pending.add(id)
    const endedAt = Math.max(other.endedAt ?? 0, taken.endedAt ?? 0)
    other.endedAt = other.pending.size === 0 ? endedAt : undefined
  }
}

const take = <Item>(items: Item[], item: Item): Item => {
  items.splice(items.indexOf(item), 1)
  return item
}

export class DownloadStarts {
  #requests: Request[] = []
  /** One for each press, in order. */
  #retries: Retry[] = []
  /** What is not the person's from these pages is unknown, until what was dropped is long over. */
  readonly #overflowed = new Map<number, Overflow>()

  requested(
    address: string,
    resourceType: string,
    page: DownloadPage,
    author: Author,
    id?: number,
    initiator = '',
  ): void {
    const url = bare(sanitizeDownloadUrl(address))
    if (url === '' || !MAY_BE_DOWNLOADED.has(resourceType)) return
    this.#forgetOld()
    // A redirect: the author of the first address stays.
    if (id !== undefined && this.#knows(id)) return
    const isDownload = resourceType === AS_DOWNLOAD
    const pending = new Set([id])
    this.#requests.push({ pending, url, page: tabOf(page), author, isDownload, initiator })
    this.#trim(page.id)
  }

  #knows(id: number): boolean {
    return (
      this.#requests.some(({ pending }) => pending.has(id)) ||
      [...this.#overflowed.values()].some(({ pending }) => pending.has(id))
    )
  }

  ended(id: number, pageId: number | undefined): void {
    const endedAt = Date.now()
    for (const request of this.#requests) {
      // A request that ends after its tab closed does not say which page it was.
      if (pageId !== undefined && request.page.id !== pageId) continue
      if (request.pending.delete(id) && request.pending.size === 0) request.endedAt = endedAt
    }
    for (const overflow of this.#overflowed.values()) {
      if (pageId !== undefined && overflow.tab.id !== pageId) continue
      if (overflow.pending.delete(id)) overflow.endedAt = endedAt
    }
  }

  #forgetOld(): void {
    this.#requests = this.#requests.filter((one) => !isOld(one))
    for (const [pageId, overflow] of this.#overflowed) {
      if (overflow.pending.size === 0 && isOld(overflow)) this.#overflowed.delete(pageId)
    }
  }

  /** The limit is of each tab, so no other one can push a request of this one out. */
  #trim(pageId: number): void {
    const ofPage = this.#requests.filter((one) => one.page.id === pageId)
    const [oldest] = ofPage
    if (!oldest || ofPage.length <= MOST_KEPT) return
    const { pending, page, endedAt = 0 } = take(this.#requests, oldest)
    const overflow = this.#overflowed.get(pageId) ?? { tab: page, pending: new Set(), endedAt: 0 }
    for (const id of pending) overflow.pending.add(id)
    overflow.endedAt = Math.max(overflow.endedAt, endedAt)
    this.#overflowed.set(pageId, overflow)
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
      const seen = this.#requests.filter((one) => one.url === first && one.page.id === tab.id)
      const named = seen.filter((one) => one.initiator === initiator)
      // 1. The dropped one may have been the person's, or have spoken for this file.
      if (this.#overflowed.has(tab.id) && !named.some(isPersons)) return { by: 'unknown' }
      // 2. Before the move: what the person asks in a tab an agent sent there is theirs. A page can
      // send a decoy, so it is from the starter the download names, if any.
      const own = named.findLast(isPersons) ?? named.findLast((one) => one.isDownload)
      if (own) {
        shareWithPerson(own, seen)
        // While the agent's address is awaited, this file may be what that move brings, such as a
        // worker's answer, with the person's still to come: their request is not used up.
        if (!isPersons(own) || !authors.awaits(tab.id, first)) take(this.#requests, own)
        return byRequest(own)
      }
      // 3. Before the other requests: one of the same address must not speak for what the agent asked.
      const moved = authors.ofMove(tab.id, first, { initiator, hasUserGesture })
      if (moved) {
        // Its request, if one was seen, is used up with it.
        const answered = seen.find(({ author }) => author.by === moved.by)
        if (answered) take(this.#requests, answered)
        return byRequest({ author: moved, page: tab })
      }
      // 4. Spent, also beside a decoy of it: kept, it would take the person's next file from there.
      const request = answering(seen)
      if (request) {
        shareWithPerson(request, seen)
        return byRequest(take(this.#requests, request))
      }
      // 5.
      return byRequest({ author: authors.now(tab.id), page: tab })
    }
    if (initiator === '') {
      // The last press: one before it that never started does not speak for it.
      const retry = this.#retries.findLast(({ url }) => addresses.includes(url))
      if (retry) return byRetry(take(this.#retries, retry))
    }
    const gone = this.#requests.filter((one) => one.url === first && one.page.isDestroyed())
    const request = answering(gone)
    // The dropped one may be an agent's, whatever is left of the others.
    const mayBeLost = [...this.#overflowed.values()].some(({ tab }) => tab.isDestroyed())
    if (request?.author.by !== 'person' && mayBeLost) return { by: 'unknown' }
    if (!request) return { by: 'unknown' }
    shareWithPerson(request, gone)
    return byRequest(take(this.#requests, request))
  }
}
