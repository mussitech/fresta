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
  | { action: 'pass' }
  | { action: 'refuse'; site: string; isDenied: boolean }
  | { action: 'ask'; site: string }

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

const addressOfItsOwn = /^(https?|file):/

/**
 * The resource types that can hold a page, besides the `mainFrame`: a frame, and an `<object>` or
 * `<embed>`. Their requests are judged as a frame that goes somewhere.
 */
const HOLDS_A_PAGE: ReadonlySet<string> = new Set(['subFrame', 'object'])

/** The address a frame counts by: that of a `blob:` one is the address inside it. */
const countsBy = (address: string): string =>
  address.startsWith('blob:') ? (URL.parse(address)?.origin ?? 'null') : address

/**
 * The address of who asks when the request names no site: a sandboxed or `data:` frame. A sandboxed
 * one counts by the address it came from. Only an `srcdoc` frame is what its parent wrote, so only
 * from it is the parent asked; nothing when it is not sure, as another site's name would then be
 * used.
 */
function addressOfAsker(
  frame: FrameLike | null | undefined,
  isNavigation: boolean,
): string | undefined {
  // A new frame has no address yet: it is the one above that sends it somewhere. An `about:blank`
  // one has a document already, which may be of anyone.
  let one = isNavigation && frame?.url === '' ? frame.parent : frame
  while (one?.url.startsWith('about:srcdoc')) one = one.parent
  if (!one) return undefined
  const address = countsBy(one.url)
  if (!addressOfItsOwn.test(address)) return undefined
  // A frame that loads a page names the document it leaves, and anyone above may have sent it:
  // sure only when all the way up is of here.
  for (let up = isNavigation ? one : null; up; up = up.parent) {
    if (up.url.startsWith('about:srcdoc')) continue
    const above = countsBy(up.url)
    if (!addressOfItsOwn.test(above) || isOutside(above)) return undefined
  }
  return address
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
  // A frame that goes back to the site of the tab, as after a sign-in or a payment elsewhere.
  if (resourceType === 'subFrame' && URL.parse(url)?.origin === tabOrigin) return pass
  const isNavigation = HOLDS_A_PAGE.has(resourceType)
  const from =
    initiatorOrigin === undefined || initiatorOrigin === 'null'
      ? addressOfAsker(request.frame, isNavigation)
      : initiatorOrigin
  if (from !== undefined && !isOutside(from)) return pass
  const site = from === undefined ? 'null' : (URL.parse(from)?.origin ?? 'null')
  const answer = site === 'null' ? false : known(site)
  if (answer === true) return pass
  // Only the site of the tab itself puts the question, and never in a tab of an agent.
  const mayAsk = answer === undefined && site === tabOrigin && !request.isAgentTab
  return mayAsk ? { action: 'ask', site } : { action: 'refuse', site, isDenied: answer === false }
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

export interface RefusedReach {
  site: string
  url: string
  /** Whether the person said no to the site. */
  isDenied: boolean
  /** Whether the tab has a session of its own, where no saved answer counts. */
  isOwnSession: boolean
}

/** Why it was refused and what can be done, which is not the same for every site and tab. */
function adviceOn({ site, isDenied, isOwnSession }: RefusedReach): string {
  if (site === 'null') {
    return (
      'A page with no site of its own, such as a data: frame, cannot be allowed, nor can a page ' +
      'that a sandboxed frame loads from the network, unless it and every page above it are local.'
    )
  }
  if (isOwnSession) {
    return (
      `This tab has a session of its own, where no yes given elsewhere for ${site} counts. ` +
      'Open the page in an ordinary tab, without "session".'
    )
  }
  if (isDenied) {
    return (
      `The person said no to ${site}. Only they can take it back, in Settings, Privacy, ` +
      'Site permissions.'
    )
  }
  const choice = site.startsWith('https://')
    ? '"Always here"'
    : '"This time", which lasts until Fresta closes'
  return (
    `The person has not allowed ${site}. If the page needs it, ask them to open that site in a ` +
    `tab of their own and choose ${choice}.`
  )
}

/** What agents were refused, to tell them with the answer to their next call. */
export class RefusedReaches {
  /** For each agent, what to do and for which reaches. */
  readonly #byAgent = new Map<string, Map<string, Set<string>>>()

  add(agent: string, reach: RefusedReach): void {
    const notes = this.#byAgent.get(agent) ?? new Map<string, Set<string>>()
    this.#byAgent.set(agent, notes)
    const advice = adviceOn(reach)
    const reaches = notes.get(advice) ?? new Set<string>()
    const kept = [...notes.values()].reduce((sum, one) => sum + one.size, 0)
    if (kept >= NOTES_KEPT) return
    const site = reach.site === 'null' ? 'a page with no site' : reach.site
    notes.set(advice, reaches.add(`${site} -> ${new URL(reach.url).host}`))
  }

  /** What to tell the agent, once; nothing when nothing was refused. */
  take(agent: string): string | undefined {
    const notes = this.#byAgent.get(agent)
    if (!notes) return undefined
    this.#byAgent.delete(agent)
    const said = [...notes].map(([advice, reaches]) => `${[...reaches].join(', ')}. ${advice}`)
    return `Fresta refused to let a site reach this computer or the local network: ${said.join(' ')}`
  }
}
