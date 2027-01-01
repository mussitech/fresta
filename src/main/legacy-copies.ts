import { closeSync, fsyncSync, openSync, readFileSync, rmSync, statSync, type Stats } from 'node:fs'
import { join } from 'node:path'
import type { BrowserCommand } from '../shared/types.ts'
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

/** How long after `migratedAt` the migration of v1.1.0 can have created the profile folder. */
const CREATED_WITHIN = 10_000
/** File timestamps come from a coarser clock than `Date.now()`. */
const CLOCK_SLACK = 100
/** What the person cannot make again: only the same bytes prove that a copy can go. */
const IRREPLACEABLE: readonly string[] = ['accounts', 'bookmarks.json']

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
      return [{ kind: 'clear', files: ['history.json', 'permissions.json', 'tabs.json'] }]
    case 'clear-history':
      return [{ kind: 'clear', files: ['history.json'] }, { kind: 'past' }]
    case 'remove-visit':
      return url === undefined ? [] : [remove('history.json'), { kind: 'past', url }]
    case 'remove-login':
    case 'revoke-login':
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

const codeOf = (error: unknown): string =>
  error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : 'unknown'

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
        typeof page !== 'object' || page === null || !('url' in page) || page.url !== url,
    )
  }

export interface LegacyCopiesOptions {
  /** The migration ran in this start: the copies stay until the next one. */
  readonly migratedNow: boolean
  readonly removeFile?: (path: string) => void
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
  readonly #kept: Set<string>
  /** Said once in a run: every removal of one item would say it again. */
  readonly #told = new Set<string>()

  /** Create it before the profile's stores open: they replace a damaged file with an empty one. */
  constructor(userDataDir: string, profileDir: string, options: LegacyCopiesOptions) {
    this.#userDataDir = userDataDir
    this.#profileDir = profileDir
    this.#migratedNow = options.migratedNow
    this.#removeFile = options.removeFile ?? rmSync
    this.#kept = this.#readKept()
    const known = this.#kept.size
    for (const name of LEGACY_PROFILE_FILES) {
      this.#safely(name, () => {
        const hasOld = withLeftover(name).some((file) => this.#old(file) !== null)
        if (hasOld && !this.#isSound(name)) this.#kept.add(name)
      })
    }
    if (this.#kept.size === known) return
    this.#safely(KEPT_COPIES_NAME, () => {
      writeFileAtomic(join(profileDir, KEPT_COPIES_NAME), JSON.stringify([...this.#kept]))
    })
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
    const left = files.filter((file) => this.#isLeft(file) && !this.#told.has(file))
    for (const file of left) this.#told.add(file)
    return left
  }

  /**
   * An old `tabs.json` that is not a proven copy may hold the tabs that were open after going back
   * to v1.0.3: those stay, and only where they had been is taken out of it.
   */
  #forgetPast(url: string | undefined): string[] {
    const isRewritten = new Set<string>()
    const files = withLeftover('tabs.json')
    for (const file of files) {
      this.#removeProven('tabs.json', file)
      this.#safely(file, () => {
        if (this.#old(file) === null) return
        const path = join(this.#userDataDir, file)
        const session = file === 'tabs.json' ? readJson(path) : null
        if (session !== null) {
          writeFileAtomic(path, JSON.stringify(session, withoutPast(url)))
          isRewritten.add(file)
        } else if (url === undefined) {
          // Nothing reads it, and what is in it cannot be told apart.
          this.#removeFile(path)
        }
      })
    }
    return files.filter((file) => !isRewritten.has(file) && this.#isLeft(file))
  }

  #sweep(names: readonly string[]): void {
    if (this.#migratedNow) return
    for (const name of names) {
      for (const file of withLeftover(name)) this.#removeProven(name, file)
    }
  }

  #removeProven(name: string, file: string): void {
    this.#safely(file, () => {
      const old = this.#old(file)
      if (old === null || !this.#isProven(name, file, old)) return
      // A power cut must not lose both.
      syncFile(join(this.#profileDir, name))
      tryFsyncDir(this.#profileDir)
      this.#removeFile(join(this.#userDataDir, file))
    })
  }

  /** Whether the old file holds nothing that the profile did not get. */
  #isProven(name: string, file: string, old: Stats): boolean {
    const own = join(this.#profileDir, name)
    if (this.#kept.has(name) || regularFile(own) === null) return false
    // app.json takes `language` and `updates` from this file, until it exists.
    if (name === 'settings.json' && readJson(join(this.#userDataDir, 'app.json')) === null) {
      return false
    }
    const marker = readJson(join(this.#profileDir, MIGRATION_MARKER_NAME))
    if (typeof marker !== 'object' || marker === null || !('migratedAt' in marker)) return false
    const at = marker.migratedAt
    if (typeof at !== 'number' || !Number.isFinite(at)) return false
    const bytes = readFileSync(join(this.#userDataDir, file))
    if ('hashes' in marker) {
      const { hashes } = marker
      if (typeof hashes !== 'object' || hashes === null) return false
      const hash = sha256(bytes)
      return Object.entries(hashes).some(([key, value]) => key === name && value === hash)
    }
    // From here on, a marker of v1.1.0, which did not record what it copied.
    if (bytes.equals(readFileSync(own))) return true
    if (IRREPLACEABLE.includes(name)) return false
    const folder = statSync(this.#profileDir)
    // Some systems give the time of the last change as the time of creation: then nothing is known.
    if (folder.birthtimeMs <= 0 || folder.birthtimeMs >= folder.ctimeMs) return false
    // v1.1.0 wrote the same marker when it kept a folder: only one born then was copied into.
    const age = folder.birthtimeMs - at
    return age >= -CLOCK_SLACK && age <= CREATED_WITHIN && old.mtimeMs <= at
  }

  /** Whether the profile's file is there to be loaded. The vault itself says that of the accounts. */
  #isSound(name: string): boolean {
    const own = join(this.#profileDir, name)
    if (regularFile(own) === null) return false
    if (name === 'accounts') return true
    const content = readJson(own)
    return typeof content === 'object' && content !== null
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

  #isLeft(file: string): boolean {
    try {
      return this.#old(file) !== null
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
