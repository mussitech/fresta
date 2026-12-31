import {
  completionOf,
  plainAddress,
  type Suggestion,
  type Visit,
  type VisitedBy,
} from '../shared/visits.ts'
import { keptAddress } from '../shared/bookmarks.ts'
import { readJson, writeJson } from './json-file.ts'

const DAY = 24 * 60 * 60_000
const KEEP = 90 * DAY
const MOST = 10_000
/** The most a screen shows at once: older ones are found by searching. */
const LISTED = 500
const SUGGESTED = 6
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
    const now = Date.now()
    const found = new Map<string, Suggestion & { score: number }>()
    const count = (page: Suggestion, weight: number): void => {
      if (!isMatch(page, words)) return
      const key = plainAddress(page.url)
      const start = completionOf(text.trim(), page) ? 100 : 0
      const score = Math.max(found.get(key)?.score ?? 0, start) + weight
      found.set(key, { url: page.url, title: page.title, score })
    }
    for (const visit of this.#visits) {
      const age = (now - visit.at) / DAY
      count(visit, (visit.agent === null ? 1 : AGENT_WEIGHT) / (1 + age / 7))
    }
    for (const bookmark of bookmarks) count(bookmark, BOOKMARK_WEIGHT)
    return [...found.values()]
      .sort((one, other) => other.score - one.score || one.url.length - other.url.length)
      .slice(0, SUGGESTED)
      .map(({ url, title }) => ({ url, title }))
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
