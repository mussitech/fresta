import { plainAddress, type Suggestion, type Visit, type VisitedBy } from '../shared/visits.ts'
import { brandNameOf } from '../shared/address.ts'
import { signInStepOf } from '../shared/sign-in-pages.ts'
import { keptAddress } from '../shared/bookmarks.ts'
import { readJson, writeJson } from './json-file.ts'

const DAY = 24 * 60 * 60_000
const KEEP = 90 * DAY
const MOST = 10_000
/** The most a screen shows at once: older ones are found by searching. */
const LISTED = 500
const SUGGESTED = 6
/** The most lines of one site while other sites match too. */
const PER_SITE = 3
const SAVE_AFTER = 1000
/** Where agents go says little about where the person wants to go. */
const AGENT_WEIGHT = 0.2
/** A bookmark counts as this many visits of today. */
const BOOKMARK_WEIGHT = 5

const wordsOf = (text: string): string[] => text.toLowerCase().split(/\s+/).filter(Boolean)
const isMatch = ({ url, title }: Suggestion, words: string[]): boolean => {
  const text = `${url} ${title}`.toLowerCase()
  return words.every((word) => text.includes(word))
}

/** An address that matches what was typed, with all that was counted for it. */
interface Page extends Suggestion {
  /** 100 when what is typed is how the address starts. */
  start: number
  weight: number
  isBookmarked: boolean
}

interface Line extends Suggestion {
  site: string
  isNamedRoot: boolean
  start: number
  weight: number
  score: number
}

// Of an address as `keptAddress` writes it: parsing 10,000 of them at each key is too slow.
const PARTS = /^https?:\/\/(?:www\.)?([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/i

/** One line for each site and title; a page with no title joins one of its address. Best first. */
function linesOf(pages: Iterable<Page>, typed: string): Line[] {
  const candidates: (Line & { address: string })[] = []
  for (const { url, title, start, weight, isBookmarked } of pages) {
    const [, site = '', path = '', query = '', hash = ''] = PARTS.exec(url) ?? []
    const step = signInStepOf(path, query, hash)
    // A bookmark was chosen by the person; so is an address that they are typing.
    const isTyped = typed.includes('/') && start > 0
    if (!isBookmarked && (step === 'passing' || (step === 'plain' && !isTyped))) continue
    const isNamedRoot =
      path === '/' &&
      query === '' &&
      (site.startsWith(typed) || brandNameOf(site).startsWith(typed))
    const address = `${site}${path.replace(/\/$/, '')}`
    const score = start + weight
    candidates.push({ url, title, site, address, isNamedRoot, start, weight, score })
  }
  // A site that was typed by name stands for its own lines.
  candidates.sort(
    (one, other) =>
      Number(other.isNamedRoot) - Number(one.isNamedRoot) ||
      Number(other.title !== '') - Number(one.title !== '') ||
      other.score - one.score ||
      one.url.length - other.url.length,
  )
  const lines: Line[] = []
  const titled = new Map<string, Line>()
  const addressed = new Map<string, Line>()
  for (const candidate of candidates) {
    const { site, title, address } = candidate
    const name = `${site}\n${title.toLowerCase()}`
    const line = title === '' ? addressed.get(address) : titled.get(name)
    if (line) {
      // Their visits add up; that the address starts as typed counts once.
      line.start = Math.max(line.start, candidate.start)
      line.weight += candidate.weight
      line.score = line.start + line.weight
    } else {
      lines.push(candidate)
      if (title !== '') titled.set(name, candidate)
      if (!addressed.has(address)) addressed.set(address, candidate)
    }
  }
  const best = new Map<string, number>()
  for (const { site, score } of lines) best.set(site, Math.max(best.get(site) ?? 0, score))
  // The site itself goes above its inner pages.
  for (const line of lines) if (line.isNamedRoot) line.score = best.get(line.site) ?? line.score
  return lines.sort((one, other) => other.score - one.score || one.url.length - other.url.length)
}

/** The best lines, where one site leaves room for the others. */
function varied(lines: Line[]): Line[] {
  const ofSite = new Map<string, number>()
  const chosen = new Set<Line>()
  for (const line of lines) {
    const count = ofSite.get(line.site) ?? 0
    if (count >= PER_SITE || chosen.size === SUGGESTED) continue
    ofSite.set(line.site, count + 1)
    chosen.add(line)
  }
  for (const line of lines) if (chosen.size < SUGGESTED) chosen.add(line)
  return lines.filter((line) => chosen.has(line))
}

/** The pages that were opened, the newest last. */
export class History {
  readonly #path: string
  readonly #onChange: () => void
  #visits: Visit[] = []
  #timer: NodeJS.Timeout | undefined
  #disposed = false
  /** Grows with each change, so that a screen knows when to ask again. */
  version = 0

  constructor(path: string, onChange: () => void) {
    this.#path = path
    this.#onChange = onChange
    const visits = readJson(path)
    const oldest = Date.now() - KEEP
    if (Array.isArray(visits)) this.#visits = (visits as Visit[]).filter(({ at }) => at > oldest)
  }

  add(address: string, title: string, agent: string | null): void {
    if (this.#disposed) return
    const url = keptAddress(address)
    if (url === null) return
    const last = this.#visits.findLast((visit) => visit.agent === agent)
    // Reloading, or moving inside a page, is not another visit.
    if (last && last.url.split('#')[0] === url.split('#')[0]) {
      Object.assign(last, { at: Date.now(), title: title || last.title })
      this.#visits = [...this.#visits.filter((visit) => visit !== last), last]
    } else {
      const id = (this.#visits.reduce((most, visit) => Math.max(most, visit.id), 0) || 0) + 1
      this.#visits = [...this.#visits, { id, url, title, at: Date.now(), agent }].slice(-MOST)
    }
    this.#changed()
  }

  /** Pages say their title only after they opened. */
  setTitle(url: string, title: string, agent: string | null): void {
    if (this.#disposed) return
    const visit = this.#visits.findLast((one) => one.agent === agent && one.url === url)
    if (!visit || visit.title === title) return
    visit.title = title
    this.#changed()
  }

  /** The newest first. */
  list(text: string, by: VisitedBy): Visit[] {
    const words = wordsOf(text)
    return this.#visits
      .filter((visit) => by === 'all' || (visit.agent === null) === (by === 'person'))
      .filter((visit) => isMatch(visit, words))
      .slice(-LISTED)
      .reverse()
  }

  /** Where the person most likely wants to go: often, lately, and starting with what they typed. */
  suggest(text: string, bookmarks: readonly Suggestion[] = []): Suggestion[] {
    const words = wordsOf(text)
    if (words.length === 0) return []
    const typed = text.trim().toLowerCase()
    const now = Date.now()
    const found = new Map<string, Page>()
    const count = (page: Suggestion, weight: number, isBookmark: boolean): void => {
      if (!isMatch(page, words)) return
      const key = plainAddress(page.url)
      const known = found.get(key)
      found.set(key, {
        url: page.url,
        title: page.title || (known?.title ?? ''),
        start: key.toLowerCase().startsWith(typed) ? 100 : 0,
        weight: (known?.weight ?? 0) + weight,
        isBookmarked: isBookmark || (known?.isBookmarked ?? false),
      })
    }
    for (const visit of this.#visits) {
      const age = (now - visit.at) / DAY
      count(visit, (visit.agent === null ? 1 : AGENT_WEIGHT) / (1 + age / 7), false)
    }
    for (const bookmark of bookmarks) count(bookmark, BOOKMARK_WEIGHT, true)
    return varied(linesOf(found.values(), typed)).map(({ url, title }) => ({ url, title }))
  }

  /** Answers with the address that was there. */
  remove(id: number): string | undefined {
    if (this.#disposed) return undefined
    const url = this.#visits.find((visit) => visit.id === id)?.url
    this.#visits = this.#visits.filter((visit) => visit.id !== id)
    this.#changed()
    return url
  }

  clear(): void {
    if (this.#disposed) return
    this.#visits = []
    this.#changed()
    this.save()
  }

  save(): void {
    if (this.#disposed || this.#timer === undefined) return
    clearTimeout(this.#timer)
    this.#timer = undefined
    writeJson(this.#path, this.#visits)
  }

  dispose(): void {
    if (this.#disposed) return
    try {
      this.save()
    } finally {
      this.#disposed = true
      if (this.#timer !== undefined) {
        clearTimeout(this.#timer)
        this.#timer = undefined
      }
    }
  }

  #changed(): void {
    if (this.#disposed) return
    this.version++
    this.#timer ??= setTimeout(() => {
      this.save()
    }, SAVE_AFTER)
    this.#onChange()
  }
}
