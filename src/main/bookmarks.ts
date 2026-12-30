import { keptAddress, type Bookmark } from '../shared/bookmarks.ts'
import { readJson, writeJson } from './json-file.ts'

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '')

function parse(value: unknown): Bookmark[] {
  if (!Array.isArray(value)) return []
  return (value as unknown[]).flatMap((entry) => {
    const raw: { url?: unknown; title?: unknown; icon?: unknown } =
      typeof entry === 'object' && entry !== null ? entry : {}
    const url = keptAddress(textOf(raw.url))
    return url === null ? [] : [{ url, title: textOf(raw.title), icon: textOf(raw.icon) }]
  })
}

/** The pages the person marked, in the order they did it. */
export class Bookmarks {
  readonly #path: string
  readonly #onChange: () => void
  #list: Bookmark[]
  /** Grows with each change, so that a screen knows when to ask again. */
  version = 0

  constructor(path: string, onChange: () => void) {
    this.#path = path
    this.#onChange = onChange
    this.#list = parse(readJson(path))
  }

  get list(): readonly Bookmark[] {
    return this.#list
  }

  /** Marks the page, or takes the mark away. */
  toggle(page: Bookmark): void {
    const url = keptAddress(page.url)
    if (url === null) return
    if (this.#list.some((one) => one.url === url)) this.remove(url)
    else this.#save([...this.#list, { ...page, url }])
  }

  rename(url: string, title: string): void {
    const name = title.trim()
    if (name === '') return
    this.#save(this.#list.map((one) => (one.url === url ? { ...one, title: name } : one)))
  }

  remove(url: string): void {
    this.#save(this.#list.filter((one) => one.url !== url))
  }

  #save(list: Bookmark[]): void {
    this.#list = list
    this.version++
    writeJson(this.#path, list)
    this.#onChange()
  }
}
