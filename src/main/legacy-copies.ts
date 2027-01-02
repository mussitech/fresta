import { closeSync, fsyncSync, openSync, readFileSync, rmSync, type Stats } from 'node:fs'
import { join } from 'node:path'
import { isRecord } from '../shared/is-record.ts'
import type { BrowserCommand } from '../shared/types.ts'
import { codeOf } from './error-code.ts'
import { readJson } from './json-file.ts'
import {
  LEGACY_PROFILE_FILES,
  lstatOrNull,
  MIGRATION_MARKER_NAME,
  sha256,
  tryFsyncDir,
  writeFileAtomic,
} from './profiles.ts'

/** In the profile: the names whose old copy is never removed without the person asking. */
export const KEPT_COPIES_NAME = '.legacy-kept'

const isList = (value: unknown): boolean => Array.isArray(value)

/** What each store takes from its file: any other content it replaces with an empty one. */
const SHAPES: Readonly<Partial<Record<string, (content: unknown) => boolean>>> = {
  'settings.json': isRecord,
  'tabs.json': (value) => isRecord(value) && (isList(value['windows']) || isList(value['tabs'])),
  'history.json': isList,
  'bookmarks.json': (value) => isList(value) || (isRecord(value) && isList(value['items'])),
  'downloads.json': isList,
  'permissions.json': isList,
  'extensions-state.json': isRecord,
}

/** What the person erased, in the terms of the old files. */
export type Erasure =
  /** All that is in these files. */
  | { readonly kind: 'clear'; readonly files: readonly string[] }
  /** Part of what is in this file. */
  | { readonly kind: 'remove'; readonly file: string }
  /** Where the tabs have been, or only one page of it. */
  | { readonly kind: 'past'; readonly url?: string }

/** What a command of the person erases. `url` is the page of a single visit. */
export function erasuresOf(command: BrowserCommand['type'], url?: string): Erasure[] {
  const remove = (file: string): Erasure => ({ kind: 'remove', file })
  switch (command) {
    case 'clear-data':
      return [{ kind: 'clear', files: ['history.json', 'permissions.json'] }, { kind: 'past' }]
    case 'clear-history':
      return [{ kind: 'clear', files: ['history.json'] }, { kind: 'past' }]
    case 'remove-visit':
      return url === undefined ? [] : [remove('history.json'), { kind: 'past', url }]
    case 'remove-login':
    case 'remove-agent-permission':
    case 'clear-set-aside-passwords':
      return [remove('accounts')]
    case 'remove-download':
    case 'clear-downloads':
      return [remove('downloads.json')]
    case 'forget-permission':
      return [remove('permissions.json')]
    case 'remove-bookmark':
    case 'delete-bookmark-item':
    case 'toggle-bookmark':
      return [remove('bookmarks.json')]
    case 'remove-extension':
      return [remove('extensions-state.json')]
    case 'remove-ad-block-allow':
    case 'toggle-ad-block-site':
      return [remove('settings.json')]
    default:
      return []
  }
}

/** A file and what an interrupted write of it leaves, the latter first. */
const withLeftover = (name: string): string[] => [`${name}.tmp`, name]

const regularFile = (path: string): Stats | null => {
  const info = lstatOrNull(path)
  return info?.isFile() === true ? info : null
}

/** Writes to the disk what the system may still hold in memory. */
function syncFile(path: string): void {
  // Windows only flushes a file that is open for writing.
  const fd = openSync(path, 'r+')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** The tabs of a saved session, without the pages they can go back or forward to. */
const withoutPast =
  (url: string | undefined) =>
  (key: string, value: unknown): unknown => {
    if ((key !== 'back' && key !== 'forward') || !Array.isArray(value)) return value
    if (url === undefined) return []
    return value.filter(
      (page: unknown) =>
        typeof page !== 'object' ||
        page === null ||
        !('url' in page) ||
        typeof page.url !== 'string' ||
        pageOf(page.url) !== pageOf(url),
    )
  }

/** What is in the text; undefined when it is damaged. */
const parsedOf = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** The history takes addresses that differ only after `#` for the same visit. */
const pageOf = (url: string): string | undefined => url.split('#')[0]

/**
 * Clearing data, apart from the window so that a test can run it. What the browser keeps itself
 * goes first: clearing the site data can take a minute, and the person may quit meanwhile. It goes
 * again after that, with what was added in between.
 */
export async function clearBrowsingData(
  records: readonly (() => void)[],
  siteData: (keep: (error: unknown) => void) => Promise<void>,
): Promise<void> {
  // Said at the end: the rest is erased all the same.
  const left: unknown[] = []
  const keep = (error: unknown): void => {
    left.push(error)
  }
  const forget = (): void => {
    for (const erase of records) {
      try {
        erase()
      } catch (error) {
        keep(error)
      }
    }
  }
  forget()
  await siteData(keep).catch(keep)
  forget()
  if (left.length > 0) throw new AggregateError(left, 'Not everything was erased')
}

/** Removing an account, apart from the window so that a test can run it. */
export async function removeLogin(
  vault: { remove(id: string): Promise<void> },
  id: string,
  erased: (command: 'remove-login') => void,
): Promise<void> {
  await vault.remove(id)
  erased('remove-login')
}

export interface LegacyCopiesOptions {
  /** The migration ran in this start: the copies stay until the next one. */
  readonly migratedNow: boolean
  readonly removeFile?: (path: string) => void
  readonly readText?: (path: string) => string
}

/**
 * The files v1.0.3 left in the user data folder, which the migration copied into the default
 * profile. On its own, the browser removes only what is proven to be such a copy. What the person
 * erases goes even without that proof, where nothing else would be lost with it.
 */
export class LegacyCopies {
  readonly #userDataDir: string
  readonly #profileDir: string
  readonly #migratedNow: boolean
  readonly #removeFile: (path: string) => void
  readonly #readText: (path: string) => string
  readonly #kept: Set<string>
  /** Said once in a run: every removal of one item would say it again. */
  readonly #told = new Set<string>()

  /** Create it before the profile's stores open: they replace a damaged file with an empty one. */
  constructor(userDataDir: string, profileDir: string, options: LegacyCopiesOptions) {
    this.#userDataDir = userDataDir
    this.#profileDir = profileDir
    this.#migratedNow = options.migratedNow
    this.#removeFile = options.removeFile ?? rmSync
    this.#readText = options.readText ?? ((path) => readFileSync(path, 'utf8'))
    this.#kept = this.#readKept()
    const known = this.#kept.size
    for (const name of LEGACY_PROFILE_FILES) {
      this.#safely(name, () => {
        const hasOld = withLeftover(name).some((file) => this.#old(file) !== null)
        if (hasOld && !this.#isSound(name)) this.#kept.add(name)
      })
    }
    if (this.#kept.size !== known) this.#recordKept()
  }

  /** Once the profile is running. The accounts wait for their vault: `sweepAccounts`. */
  sweep(): void {
    this.#sweep(LEGACY_PROFILE_FILES.filter((name) => name !== 'accounts'))
  }

  /** A vault that did not load proves nothing about its file. */
  sweepAccounts(isVaultReadable: boolean): void {
    if (isVaultReadable) this.#sweep(['accounts'])
  }

  /** The person erased something. Answers with the names of the old files that are still there. */
  erase(erasure: Erasure): string[] {
    if (erasure.kind === 'clear') {
      return erasure.files.flatMap(withLeftover).filter((file) => {
        this.#safely(file, () => {
          if (this.#old(file) !== null) this.#removeFile(join(this.#userDataDir, file))
        })
        return this.#isLeft(file)
      })
    }
    if (erasure.kind === 'past') return this.#forgetPast(erasure.url)
    const files = withLeftover(erasure.file)
    for (const file of files) this.#removeProven(erasure.file, file)
    return this.#untold(files.filter((file) => this.#isLeft(file)))
  }

  /** The person was not shown these: they are named again the next time. */
  untell(files: readonly string[]): void {
    for (const file of files) this.#told.delete(file)
  }

  /**
   * An old `tabs.json` that is not a proven copy may hold the tabs that were open after going back
   * to v1.0.3: those stay, and only where they had been is taken out of it.
   */
  #forgetPast(url: string | undefined): string[] {
    const isRewritten = new Set<string>()
    /** Rewritten, and still holding something of what was erased. */
    const isHolding = new Set<string>()
    const files = withLeftover('tabs.json')
    for (const file of files) {
      // A proven copy that could not be removed stays as it is: a later start can still remove it.
      if (this.#removeProven('tabs.json', file)) continue
      this.#safely(file, () => {
        if (this.#old(file) === null) return
        const path = join(this.#userDataDir, file)
        // One that cannot be read throws here: it stays, and is reported as left.
        const session = file === 'tabs.json' ? parsedOf(this.#readText(path)) : undefined
        if (session !== undefined) {
          const strip = withoutPast(url)
          const text = JSON.stringify(session, (key, value: unknown) => {
            // Only what stays in the file gets here: with no address given, any tab counts.
            const isErased =
              url === undefined
                ? key === 'url'
                : typeof value === 'string' && pageOf(value) === pageOf(url)
            if (isErased) isHolding.add(file)
            return strip(key, value)
          })
          writeFileAtomic(path, text)
          isRewritten.add(file)
        } else if (url === undefined) {
          // Damaged, or left by an interrupted write: what is in it cannot be told apart.
          this.#removeFile(path)
        }
      })
    }
    const left = files.filter(
      (file) => this.#isLeft(file) && (!isRewritten.has(file) || isHolding.has(file)),
    )
    return url === undefined ? left : this.#untold(left)
  }

  /** Removing one item after another must not say the same each time. */
  #untold(files: readonly string[]): string[] {
    const untold = files.filter((file) => !this.#told.has(file))
    for (const file of untold) this.#told.add(file)
    return untold
  }

  #sweep(names: readonly string[]): void {
    if (this.#migratedNow) return
    for (const name of names) {
      for (const file of withLeftover(name)) this.#removeProven(name, file)
    }
  }

  /** Answers whether it was proven to be a copy, even when it then could not be removed. */
  #removeProven(name: string, file: string): boolean {
    let isProven = false
    this.#safely(file, () => {
      isProven = this.#old(file) !== null && this.#isProven(name, file)
      if (!isProven) return
      // A power cut must not lose both.
      syncFile(join(this.#profileDir, name))
      tryFsyncDir(this.#profileDir)
      this.#removeFile(join(this.#userDataDir, file))
    })
    return isProven
  }

  /** Whether the old file holds nothing that the profile did not get. */
  #isProven(name: string, file: string): boolean {
    const own = join(this.#profileDir, name)
    if (this.#kept.has(name) || regularFile(own) === null) return false
    // app.json takes `language` and `updates` from this file, until it exists.
    if (name === 'settings.json' && readJson(join(this.#userDataDir, 'app.json')) === null) {
      return false
    }
    const bytes = readFileSync(join(this.#userDataDir, file))
    if (bytes.equals(readFileSync(own))) return true
    // The profile's file changed since: only the record of what was copied tells. v1.1.0 made none.
    const marker = readJson(join(this.#profileDir, MIGRATION_MARKER_NAME))
    if (!isRecord(marker) || !isRecord(marker['hashes'])) return false
    return marker['hashes'][name] === sha256(bytes)
  }

  /** Whether the profile's file is there to be loaded. The vault itself says that of the accounts. */
  #isSound(name: string): boolean {
    const own = join(this.#profileDir, name)
    if (regularFile(own) === null) return false
    return name === 'accounts' || SHAPES[name]?.(readJson(own)) === true
  }

  /**
   * Writes down the copies to keep. When that fails, the record of what was copied goes instead,
   * before any store replaces a file: a later start then removes only identical bytes.
   */
  #recordKept(): void {
    try {
      writeFileAtomic(join(this.#profileDir, KEPT_COPIES_NAME), JSON.stringify([...this.#kept]))
    } catch (error: unknown) {
      console.error(`Could not record the old copies to keep (${codeOf(error)})`)
      this.#safely(MIGRATION_MARKER_NAME, () => {
        rmSync(join(this.#profileDir, MIGRATION_MARKER_NAME), { force: true })
        tryFsyncDir(this.#profileDir)
      })
    }
  }

  #readKept(): Set<string> {
    let kept = new Set(LEGACY_PROFILE_FILES)
    this.#safely(KEPT_COPIES_NAME, () => {
      const path = join(this.#profileDir, KEPT_COPIES_NAME)
      if (lstatOrNull(path) === null) {
        kept = new Set()
        return
      }
      // A list that cannot be read keeps everything.
      const list = readJson(path)
      if (Array.isArray(list)) {
        kept = new Set(LEGACY_PROFILE_FILES.filter((name) => list.includes(name)))
      }
    })
    return kept
  }

  #old(file: string): Stats | null {
    return regularFile(join(this.#userDataDir, file))
  }

  /** Anything by that name, a link too: it is not touched, but the person is told. */
  #isLeft(file: string): boolean {
    try {
      return lstatOrNull(join(this.#userDataDir, file)) !== null
    } catch {
      return true
    }
  }

  /** Never stops the browser: what could not be removed is tried again on the next start. */
  #safely(file: string, run: () => void): void {
    try {
      run()
    } catch (error: unknown) {
      console.error(`Could not remove the old copy of "${file}" (${codeOf(error)})`)
    }
  }
}
