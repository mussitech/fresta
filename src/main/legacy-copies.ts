import { readFileSync, rmSync, statSync, type Stats } from 'node:fs'
import { join } from 'node:path'
import { readJson } from './json-file.ts'
import { LEGACY_PROFILE_FILES, lstatOrNull, MIGRATION_MARKER_NAME } from './profiles.ts'

/** How long after `migratedAt` the migration can have created the profile folder. */
const CREATED_WITHIN = 10_000
/** File timestamps come from a coarser clock than `Date.now()`. */
const CLOCK_SLACK = 100

interface Migration {
  readonly at: number
  /** The names the migration copied. */
  readonly copied: ReadonlySet<string>
}

/**
 * Reads the marker. It is also written when a profile folder that had data was kept and nothing was
 * copied. v1.1.0 wrote the same marker in both cases: there, only a folder born at `migratedAt`
 * was made by the migration. Where the system does not tell when it was born, nothing is proven.
 */
function readMigration(profileDir: string): Migration | null {
  const marker = readJson(join(profileDir, MIGRATION_MARKER_NAME))
  if (typeof marker !== 'object' || marker === null || !('migratedAt' in marker)) return null
  const at = marker.migratedAt
  if (typeof at !== 'number' || !Number.isFinite(at)) return null
  if ('copied' in marker) {
    const names: readonly unknown[] = Array.isArray(marker.copied) ? marker.copied : []
    return { at, copied: new Set(LEGACY_PROFILE_FILES.filter((name) => names.includes(name))) }
  }
  const age = statSync(profileDir).birthtimeMs - at
  const isFromMigration = age >= -CLOCK_SLACK && age <= CREATED_WITHIN
  return { at, copied: new Set(isFromMigration ? LEGACY_PROFILE_FILES : []) }
}

const regularFile = (path: string): Stats | null => {
  const info = lstatOrNull(path)
  return info?.isFile() === true ? info : null
}

const codeOf = (error: unknown): string =>
  error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : 'unknown'

export interface LegacyCopiesOptions {
  /** The migration ran in this start: the copies stay until the next one. */
  readonly migratedNow: boolean
  readonly removeFile?: (path: string) => void
}

/**
 * Removes the files v1.0.3 left in the user data folder, which the migration copied into the
 * default profile. A file goes only when the profile holds the same bytes, or when it was copied
 * and has not changed since. Anything else may be the only copy of something, and stays.
 */
export class LegacyCopies {
  readonly #userDataDir: string
  readonly #profileDir: string
  readonly #migratedNow: boolean
  readonly #removeFile: (path: string) => void
  readonly #loadable = new Set<string>()
  #isOpen = false

  /** Create it before the profile's stores open: they replace a damaged file with an empty one. */
  constructor(userDataDir: string, profileDir: string, options: LegacyCopiesOptions) {
    this.#userDataDir = userDataDir
    this.#profileDir = profileDir
    this.#migratedNow = options.migratedNow
    this.#removeFile = options.removeFile ?? rmSync
    for (const name of LEGACY_PROFILE_FILES) {
      this.#safely(name, () => {
        if (regularFile(join(userDataDir, name)) === null) return
        const own = join(profileDir, name)
        if (regularFile(own) === null) return
        // The vault is encrypted: whether it loads is what the vault says in `open`.
        if (name === 'accounts' || readJson(own) !== null) this.#loadable.add(name)
      })
    }
  }

  /** The default profile is running. Nothing is removed before this, nor if its vault failed. */
  open(isVaultReadable: boolean): void {
    if (!isVaultReadable) return
    this.#isOpen = true
    if (!this.#migratedNow) this.erase(LEGACY_PROFILE_FILES)
  }

  /** Also for when the person erases something: its copy must not outlive it until a restart. */
  erase(names: readonly string[]): void {
    if (!this.#isOpen) return
    for (const name of names) {
      if (!this.#loadable.has(name)) continue
      this.#safely(name, () => {
        const path = join(this.#userDataDir, name)
        const own = join(this.#profileDir, name)
        const old = regularFile(path)
        if (old === null || regularFile(own) === null) return
        if (!readFileSync(path).equals(readFileSync(own))) {
          const migration = readMigration(this.#profileDir)
          if (!migration?.copied.has(name) || old.mtimeMs > migration.at) return
        }
        // app.json takes `language` and `updates` from this file, until it exists.
        if (name === 'settings.json' && readJson(join(this.#userDataDir, 'app.json')) === null) {
          return
        }
        this.#removeFile(path)
      })
    }
  }

  /** Never stops the browser: what could not be removed is tried again on the next start. */
  #safely(name: string, run: () => void): void {
    try {
      run()
    } catch (error: unknown) {
      console.error(`Could not remove the old copy of "${name}" (${codeOf(error)})`)
    }
  }
}
