/**
 * Says when a site from outside reaches into this computer or its network, which Chromium would ask
 * about and Electron turns off. It keeps common sites from probing the network; it is not a wall.
 */
import { isLocalNetworkHost } from '../shared/address.ts'

/** The frame that asks, and the ones it is in. */
export interface FrameLike {
  readonly url: string
  readonly parent: FrameLike | null
}

export interface LocalNetworkRequest {
  url: string
  resourceType: string
  /** The site that asks; 'null' for a sandboxed or `data:` frame, nothing for the browser's own. */
  initiatorOrigin: string | undefined
  /** Whether a page asks, and not the browser itself or a worker that tabs share. */
  hasPage: boolean
  frame: FrameLike | null | undefined
  /** The site of the tab, when the page that asks is a tab or a pop-up of this profile. */
  tabOrigin: string | undefined
  isAgentTab: boolean
}

export type LocalNetworkVerdict =
  { action: 'pass' } | { action: 'refuse'; site: string } | { action: 'ask'; site: string }

/** Whether `url` is an address of this computer or its network. */
export function isToLocalNetwork(url: string): boolean {
  const parsed = URL.parse(url)
  return (
    parsed !== null &&
    /^(https?|wss?):$/.test(parsed.protocol) &&
    isLocalNetworkHost(parsed.hostname)
  )
}

/** Whether what is at `address` is outside: a page of the web that is not of the local network. */
function isOutside(address: string): boolean {
  const parsed = URL.parse(address)
  if (parsed === null) return true
  // What is not of the web, such as `file:` or a screen of the browser, is of this computer.
  return /^https?:$/.test(parsed.protocol) && !isLocalNetworkHost(parsed.hostname)
}

/** Whether a page outside points at `url`, of this computer or its network. */
export function isFromOutsideIn(pageAddress: string, url: string): boolean {
  return isToLocalNetwork(url) && isOutside(pageAddress)
}

/** The nearest frame, from this one up, that says where it came from. */
function addressAbove(frame: FrameLike | null | undefined): string | undefined {
  for (let one = frame; one; one = one.parent) {
    if (/^(https?|file):/.test(one.url)) return one.url
  }
  return undefined
}

/**
 * Whether the request goes, is refused, or waits for the person. `known` is what was answered about
 * a site already.
 */
export function localNetworkVerdict(
  request: LocalNetworkRequest,
  known: (site: string) => boolean | undefined,
): LocalNetworkVerdict {
  const { url, resourceType, initiatorOrigin, hasPage, tabOrigin } = request
  const pass = { action: 'pass' } as const
  // A page that the tab goes to, and whatever stays outside.
  if (resourceType === 'mainFrame' || !isToLocalNetwork(url)) return pass
  if (initiatorOrigin === undefined && !hasPage) return pass
  const from =
    initiatorOrigin === undefined || initiatorOrigin === 'null'
      ? addressAbove(request.frame)
      : initiatorOrigin
  if (from !== undefined && !isOutside(from)) return pass
  const site = from === undefined ? 'null' : (URL.parse(from)?.origin ?? 'null')
  const answer = site === 'null' ? false : known(site)
  if (answer === true) return pass
  // Only the site of the tab itself puts the question, and never in a tab of an agent.
  const mayAsk = answer === undefined && site === tabOrigin && !request.isAgentTab
  return { action: mayAsk ? 'ask' : 'refuse', site }
}

/**
 * Whether a page outside loads ahead of time something of the local network, as with speculation
 * rules: Chromium calls that a page of the tab, which it is not, and says so only in a header.
 */
export function isLoadedAhead(
  url: string,
  headers: Readonly<Record<string, string>>,
  pageAddress: string,
): boolean {
  const isAhead = Object.entries(headers).some(
    ([name, value]) => name.toLowerCase() === 'sec-purpose' && value.includes('prefetch'),
  )
  return isAhead && isFromOutsideIn(pageAddress, url)
}

/**
 * The browser's own requests, such as the picture of a site, name nobody who asked: one that began
 * outside may not be sent on into the local network.
 */
export class OwnRequests {
  readonly #outside = new Set<number>()

  /** Whether this step of the request goes on. */
  step(id: number, url: string): boolean {
    if (!isToLocalNetwork(url)) {
      this.#outside.add(id)
      return true
    }
    return !this.#outside.has(id)
  }

  ended(id: number): void {
    this.#outside.delete(id)
  }
}

const NOTES_KEPT = 5

/** What agents were refused, to tell them with the answer to their next call. */
export class RefusedReaches {
  readonly #byAgent = new Map<string, Set<string>>()

  add(agent: string, site: string, url: string): void {
    const reaches = this.#byAgent.get(agent) ?? new Set<string>()
    if (reaches.size < NOTES_KEPT) {
      reaches.add(`${site === 'null' ? 'a page with no site' : site} -> ${new URL(url).host}`)
    }
    this.#byAgent.set(agent, reaches)
  }

  /** What to tell the agent, once; nothing when nothing was refused. */
  take(agent: string): string | undefined {
    const reaches = this.#byAgent.get(agent)
    if (!reaches) return undefined
    this.#byAgent.delete(agent)
    return (
      `Fresta refused to let a site reach this computer or the local network: ${[...reaches].join(', ')}. ` +
      'The person has not allowed that site. If the page needs it, ask them to open the site in a tab ' +
      'of their own and choose "Always here".'
    )
  }
}
