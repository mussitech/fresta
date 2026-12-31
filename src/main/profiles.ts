import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type Stats,
} from 'node:fs'
import { readdir } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import {
  DEFAULT_PROFILE_COLOR,
  DEFAULT_PROFILE_ID,
  DEFAULT_PROFILE_NAME,
  isDeletablePartitionDir,
  isPartitionOwnedByProfile,
  isProfileColor,
  isValidAccountId,
  isValidProfileId,
  MAX_PROFILES,
  normalizeProfileAvatar,
  normalizeProfileName,
  partitionDirName,
  partitionOfAccount,
  partitionOfProfile,
  slugifyProfileName,
  type ProfileColor,
  type ProfileRecord,
  type ProfileSummary,
} from '../shared/profiles.ts'

export const PROFILES_FILE_NAME = 'profiles.json'
export const PROFILES_DIR_NAME = 'profiles'
export const PARTITIONS_DIR_NAME = 'Partitions'
export const MIGRATION_MARKER_NAME = '.migrated-v1'

/**
 * Exact set of v1.0.3 flat per-profile files migrated from `<userDataDir>/` into
 * `<userDataDir>/profiles/default/`. Global files (`app.json`, `profiles.json`, `agents.sock`,
 * `agents.pipe`), `Partitions/`, and Chromium cache folders are intentionally excluded.
 */
export const LEGACY_PROFILE_FILES: readonly string[] = [
  'accounts',
  'settings.json',
  'tabs.json',
  'history.json',
  'bookmarks.json',
  'downloads.json',
  'permissions.json',
  'extensions-state.json',
]

export interface PendingProfileDelete {
  id: string
  partitionDirs: string[]
}

export interface CreateProfileInput {
  name: unknown
  color: unknown
  avatar?: unknown
}

export interface UpdateProfileInput {
  name?: unknown
  color?: unknown
  avatar?: unknown
}

export interface ProfileManagerOptions {
  readonly now?: () => number
  /** Optional directory-removal hook for deterministic unit testing (e.g. simulating `EBUSY`). */
  readonly removeDir?: (targetPath: string) => void
}

interface StoredProfilesFile {
  version: 1
  profiles: ProfileRecord[]
  pendingDelete: PendingProfileDelete[]
}

const NOFOLLOW_FLAG = process.platform === 'win32' ? 0 : constants.O_NOFOLLOW

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function lstatOrNull(targetPath: string): Stats | null {
  try {
    return lstatSync(targetPath)
  } catch {
    return null
  }
}

function assertNotSymlink(targetPath: string): void {
  const info = lstatOrNull(targetPath)
  if (info?.isSymbolicLink()) {
    throw new Error(`Refusing to follow symlink at "${targetPath}"`)
  }
}

function assertSafeChildPath(rootDir: string, childName: string): string {
  assertNotSymlink(rootDir)
  const resolvedRoot = resolve(rootDir)
  const target = join(rootDir, childName)
  if (dirname(resolve(target)) !== resolvedRoot || basename(target) !== childName) {
    throw new Error(`Path "${childName}" escapes root directory`)
  }
  return target
}

function tryFsyncDir(dirPath: string): void {
  if (process.platform === 'win32') return
  let fd: number | null = null
  try {
    fd = openSync(dirPath, constants.O_RDONLY)
    fsyncSync(fd)
  } catch {
    // Some filesystems do not support fsync on directories.
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {
        // Ignore close errors after best-effort dir fsync.
      }
    }
  }
}

/** Atomically writes and fsyncs a regular file with `0o600` permissions before renaming into place. */
function writeFileAtomic(filePath: string, content: string | Buffer): void {
  const tmpPath = `${filePath}.tmp`
  let fd: number | null = null
  try {
    fd = openSync(
      tmpPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | NOFOLLOW_FLAG,
      0o600,
    )
    writeFileSync(fd, content)
    fsyncSync(fd)
    closeSync(fd)
    fd = null
  } catch (error: unknown) {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {
        // Ignore close error on cleanup path.
      }
    }
    try {
      rmSync(tmpPath, { force: true })
    } catch {
      // Ignore temp cleanup error.
    }
    throw error
  }
  renameSync(tmpPath, filePath)
  tryFsyncDir(dirname(filePath))
}

/**
 * Copies a legacy regular file byte-for-byte with `O_NOFOLLOW`, `0o600` permissions, `fsyncSync`,
 * and exact byte-size verification. Skips missing entries, symlinks, and non-regular files.
 */
function copyRegularFileSynced(srcPath: string, dstPath: string): void {
  const srcLstat = lstatOrNull(srcPath)
  if (!srcLstat || srcLstat.isSymbolicLink() || !srcLstat.isFile()) return

  let srcFd: number | null = null
  let bytes: Buffer
  let srcSize: number
  try {
    srcFd = openSync(srcPath, constants.O_RDONLY | NOFOLLOW_FLAG)
    const srcFstat = fstatSync(srcFd)
    if (!srcFstat.isFile()) return
    srcSize = srcFstat.size
    bytes = readFileSync(srcFd)
    if (bytes.byteLength !== srcSize) {
      throw new Error(`Short read while migrating "${basename(srcPath)}"`)
    }
  } finally {
    if (srcFd !== null) closeSync(srcFd)
  }

  let dstFd: number | null = null
  try {
    dstFd = openSync(
      dstPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | NOFOLLOW_FLAG,
      0o600,
    )
    writeFileSync(dstFd, bytes)
    fsyncSync(dstFd)
    if (fstatSync(dstFd).size !== srcSize) {
      throw new Error(`Size verification failed while migrating "${basename(srcPath)}"`)
    }
  } finally {
    if (dstFd !== null) closeSync(dstFd)
  }

  if (statSync(dstPath).size !== srcSize) {
    throw new Error(`Post-close size verification failed while migrating "${basename(srcPath)}"`)
  }
}

function cloneRecord(record: ProfileRecord): ProfileRecord {
  return {
    id: record.id,
    name: record.name,
    color: record.color,
    ...(record.avatar !== undefined ? { avatar: record.avatar } : {}),
    createdAt: record.createdAt,
    lastUsedAt: record.lastUsedAt,
  }
}

function defaultProfileRecord(now: number): ProfileRecord {
  return {
    id: DEFAULT_PROFILE_ID,
    name: DEFAULT_PROFILE_NAME,
    color: DEFAULT_PROFILE_COLOR,
    createdAt: now,
    lastUsedAt: now,
  }
}

function parseTimestamp(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
}

function parseStoredProfiles(
  raw: unknown,
  now: number,
): {
  profiles: ProfileRecord[]
  pendingDelete: PendingProfileDelete[]
  needsRewrite: boolean
} | null {
  if (!isRecord(raw)) return null
  let needsRewrite = raw['version'] !== 1

  const profiles: ProfileRecord[] = []
  const seenProfileIds = new Set<string>()
  const rawProfiles = raw['profiles']
  if (!Array.isArray(rawProfiles)) {
    needsRewrite = true
  } else {
    for (const entry of rawProfiles) {
      if (profiles.length >= MAX_PROFILES) {
        needsRewrite = true
        break
      }
      if (!isRecord(entry)) {
        needsRewrite = true
        continue
      }
      const id = entry['id']
      if (!isValidProfileId(id) || seenProfileIds.has(id)) {
        needsRewrite = true
        continue
      }
      const rawName = normalizeProfileName(entry['name'])
      const name = rawName ?? (id === DEFAULT_PROFILE_ID ? DEFAULT_PROFILE_NAME : null)
      if (name === null) {
        needsRewrite = true
        continue
      }
      if (rawName !== entry['name']) needsRewrite = true

      const color: ProfileColor = isProfileColor(entry['color'])
        ? entry['color']
        : DEFAULT_PROFILE_COLOR
      if (!isProfileColor(entry['color'])) needsRewrite = true

      const avatar = normalizeProfileAvatar(entry['avatar'])
      if (entry['avatar'] !== undefined && avatar !== entry['avatar']) needsRewrite = true

      const createdAt = parseTimestamp(entry['createdAt'], now)
      const lastUsedAt = parseTimestamp(entry['lastUsedAt'], createdAt)
      if (createdAt !== entry['createdAt'] || lastUsedAt !== entry['lastUsedAt']) {
        needsRewrite = true
      }

      seenProfileIds.add(id)
      profiles.push({
        id,
        name,
        color,
        ...(avatar !== undefined ? { avatar } : {}),
        createdAt,
        lastUsedAt,
      })
    }
  }

  if (!seenProfileIds.has(DEFAULT_PROFILE_ID)) {
    profiles.unshift(defaultProfileRecord(now))
    if (profiles.length > MAX_PROFILES) profiles.length = MAX_PROFILES
    seenProfileIds.clear()
    for (const profile of profiles) seenProfileIds.add(profile.id)
    needsRewrite = true
  }

  const pendingDelete: PendingProfileDelete[] = []
  const seenPending = new Set<string>()
  const rawPending = raw['pendingDelete']
  if (rawPending !== undefined && !Array.isArray(rawPending)) {
    needsRewrite = true
  } else if (Array.isArray(rawPending)) {
    for (const entry of rawPending) {
      if (!isRecord(entry)) {
        needsRewrite = true
        continue
      }
      const id = entry['id']
      if (
        !isValidProfileId(id) ||
        id === DEFAULT_PROFILE_ID ||
        seenProfileIds.has(id) ||
        seenPending.has(id)
      ) {
        needsRewrite = true
        continue
      }
      const rawDirs = entry['partitionDirs']
      const partitionDirs: string[] = []
      const seenDirs = new Set<string>()
      if (!Array.isArray(rawDirs)) {
        needsRewrite = true
      } else {
        for (const item of rawDirs) {
          if (
            typeof item === 'string' &&
            isDeletablePartitionDir(item, id) &&
            !seenDirs.has(item)
          ) {
            seenDirs.add(item)
            partitionDirs.push(item)
          } else {
            needsRewrite = true
          }
        }
      }
      seenPending.add(id)
      pendingDelete.push({ id, partitionDirs })
    }
  }

  return { profiles, pendingDelete, needsRewrite }
}

/**
 * Collects every persistent Electron session partition strictly owned by `profileId`:
 * - the profile's own primary partition (`persist:default` or `persist:profile-<id>`)
 * - every saved account partition for `profileId` from `accountIds`
 * - any existing `<userDataDir>/Partitions/<dir>` strictly owned by `profileId` (covers accounts
 *   even when the encrypted vault has not unlocked yet).
 *
 * Strictly excludes partitions owned by any other profile or unknown directories.
 */
export async function savedPartitionsForProfile(
  userDataDir: string,
  profileId: string,
  accountIds: readonly string[] = [],
): Promise<string[]> {
  if (!isValidProfileId(profileId)) {
    throw new Error('Invalid profile ID')
  }
  const result = new Set<string>([partitionOfProfile(profileId)])
  for (const accountId of accountIds) {
    if (!isValidAccountId(accountId)) continue
    try {
      result.add(partitionOfAccount(profileId, accountId))
    } catch {
      // Skip malformed account IDs rather than leaking across profiles.
    }
  }

  const partitionsRoot = join(userDataDir, PARTITIONS_DIR_NAME)
  const rootInfo = lstatOrNull(partitionsRoot)
  if (rootInfo && !rootInfo.isSymbolicLink() && rootInfo.isDirectory()) {
    const entries = await readdir(partitionsRoot).catch(() => [])
    for (const name of entries) {
      const partition = `persist:${name}`
      if (isPartitionOwnedByProfile(partition, profileId)) {
        result.add(partition)
      }
    }
  }
  return [...result]
}

/**
 * Electron-runtime-free manager for isolated browser profiles, crash-safe atomic v1.0.3 -> v1.1.0
 * migration into `profiles/default/`, and next-boot physical cleanup (`pendingDelete[]`).
 */
export class ProfileManager {
  readonly userDataDir: string
  readonly manifestPath: string
  readonly profilesRoot: string
  readonly partitionsRoot: string
  readonly #now: () => number
  readonly #removeDir: (targetPath: string) => void
  #profiles: ProfileRecord[] = []
  #pendingDelete: PendingProfileDelete[] = []

  constructor(userDataDir: string, options: ProfileManagerOptions = {}) {
    this.userDataDir = userDataDir
    this.manifestPath = join(userDataDir, PROFILES_FILE_NAME)
    this.profilesRoot = join(userDataDir, PROFILES_DIR_NAME)
    this.partitionsRoot = join(userDataDir, PARTITIONS_DIR_NAME)
    this.#now = options.now ?? (() => Date.now())
    this.#removeDir =
      options.removeDir ??
      ((targetPath) => {
        rmSync(targetPath, { recursive: true, force: true })
      })

    this.#boot()
  }

  /** Returns all profiles with live open window counts and `isDefault` flags. */
  list(
    openWindows?: ReadonlyMap<string, number> | ((profileId: string) => number),
  ): ProfileSummary[] {
    const countOf = (id: string): number => {
      if (typeof openWindows === 'function') return Math.max(0, openWindows(id))
      if (openWindows !== undefined) return Math.max(0, openWindows.get(id) ?? 0)
      return 0
    }
    return this.#profiles.map((record) => ({
      ...cloneRecord(record),
      isDefault: record.id === DEFAULT_PROFILE_ID,
      openWindows: countOf(record.id),
    }))
  }

  get(id: string): ProfileRecord | undefined {
    if (!isValidProfileId(id)) return undefined
    const found = this.#profiles.find((profile) => profile.id === id)
    return found ? cloneRecord(found) : undefined
  }

  summaryOf(id: string, openWindows = 0): ProfileSummary | undefined {
    const found = this.get(id)
    if (!found) return undefined
    return {
      ...found,
      isDefault: found.id === DEFAULT_PROFILE_ID,
      openWindows: Math.max(0, openWindows),
    }
  }

  has(id: string): boolean {
    return isValidProfileId(id) && this.#profiles.some((profile) => profile.id === id)
  }

  pendingDeletes(): PendingProfileDelete[] {
    return this.#pendingDelete.map((entry) => ({
      id: entry.id,
      partitionDirs: [...entry.partitionDirs],
    }))
  }

  /**
   * Returns the isolated `<userDataDir>/profiles/<id>` directory for `id`, enforcing strict
   * identifier validation and rejecting symlinks or traversal escaping `<userDataDir>/profiles`.
   */
  dataDirOf(id: string): string {
    if (!isValidProfileId(id)) {
      throw new Error('Invalid profile ID')
    }
    const target = assertSafeChildPath(this.profilesRoot, id)
    const info = lstatOrNull(target)
    if (info?.isSymbolicLink()) {
      throw new Error(`Profile directory "${id}" must not be a symlink`)
    }
    if (info && !info.isDirectory()) {
      throw new Error(`Profile path "${id}" is not a directory`)
    }
    return target
  }

  /** Creates a new profile, allocates a collision-free ID, creates its folder, and persists atomically. */
  create(input: CreateProfileInput): ProfileRecord {
    if (this.#profiles.length >= MAX_PROFILES) {
      throw new Error(`Maximum number of profiles (${MAX_PROFILES}) reached`)
    }
    const name = normalizeProfileName(input.name)
    if (name === null) {
      throw new Error('Profile name must not be empty')
    }
    if (!isProfileColor(input.color)) {
      throw new Error('Invalid profile color')
    }
    const avatar = normalizeProfileAvatar(input.avatar)
    const reserved = new Set<string>([
      DEFAULT_PROFILE_ID,
      ...this.#profiles.map((profile) => profile.id),
      ...this.#pendingDelete.map((entry) => entry.id),
    ])
    const id = slugifyProfileName(name, reserved)
    const now = this.#now()
    const record: ProfileRecord = {
      id,
      name,
      color: input.color,
      ...(avatar !== undefined ? { avatar } : {}),
      createdAt: now,
      lastUsedAt: now,
    }

    assertNotSymlink(this.profilesRoot)
    mkdirSync(this.profilesRoot, { recursive: true, mode: 0o700 })
    const dir = this.dataDirOf(id)
    mkdirSync(dir, { recursive: true, mode: 0o700 })

    const nextProfiles = [...this.#profiles, record]
    this.#persist(nextProfiles, this.#pendingDelete)
    this.#profiles = nextProfiles
    return cloneRecord(record)
  }

  /** Updates validated profile metadata (`name`, `color`, `avatar`) and persists atomically. */
  update(id: string, patch: UpdateProfileInput): ProfileRecord | null {
    if (!isValidProfileId(id)) return null
    const index = this.#profiles.findIndex((profile) => profile.id === id)
    if (index === -1) return null
    const existing = this.#profiles[index]
    if (!existing) return null

    let nextName = existing.name
    if (patch.name !== undefined) {
      const normalized = normalizeProfileName(patch.name)
      if (normalized === null) throw new Error('Profile name must not be empty')
      nextName = normalized
    }

    let nextColor = existing.color
    if (patch.color !== undefined) {
      if (!isProfileColor(patch.color)) throw new Error('Invalid profile color')
      nextColor = patch.color
    }

    let nextAvatar = existing.avatar
    if ('avatar' in patch) {
      nextAvatar = normalizeProfileAvatar(patch.avatar)
    }

    const updated: ProfileRecord = {
      id: existing.id,
      name: nextName,
      color: nextColor,
      ...(nextAvatar !== undefined ? { avatar: nextAvatar } : {}),
      createdAt: existing.createdAt,
      lastUsedAt: existing.lastUsedAt,
    }
    const changed =
      updated.name !== existing.name ||
      updated.color !== existing.color ||
      updated.avatar !== existing.avatar
    if (!changed) return cloneRecord(existing)

    const nextProfiles = this.#profiles.map((item, i) => (i === index ? updated : item))
    this.#persist(nextProfiles, this.#pendingDelete)
    this.#profiles = nextProfiles
    return cloneRecord(updated)
  }

  /** Records `lastUsedAt` for an existing profile (best-effort durable write). */
  touchLastUsed(id: string): void {
    if (!isValidProfileId(id)) return
    const index = this.#profiles.findIndex((profile) => profile.id === id)
    if (index === -1) return
    const existing = this.#profiles[index]
    if (!existing) return
    const nextTimestamp = Math.max(existing.lastUsedAt, this.#now())
    if (nextTimestamp === existing.lastUsedAt) return
    const updated: ProfileRecord = { ...existing, lastUsedAt: nextTimestamp }
    const nextProfiles = this.#profiles.map((item, i) => (i === index ? updated : item))
    try {
      this.#persist(nextProfiles, this.#pendingDelete)
      this.#profiles = nextProfiles
    } catch (error: unknown) {
      console.error(`Could not persist lastUsedAt for profile "${id}":`, error)
    }
  }

  /**
   * Removes a non-default profile from `profiles.json`, appends `{ id, partitionDirs }` to
   * `pendingDelete[]` for Windows-safe next-boot cleanup, and attempts best-effort immediate
   * removal of `<userDataDir>/profiles/<id>`. Strictly refuses `'default'`.
   */
  queueDelete(id: string, partitionDirs: readonly string[] = []): boolean {
    if (id === DEFAULT_PROFILE_ID) {
      throw new Error('Cannot delete the default profile')
    }
    if (!isValidProfileId(id)) return false
    const exists = this.#profiles.some((profile) => profile.id === id)
    if (!exists) return false

    const safeDirs = new Set<string>([partitionDirName(partitionOfProfile(id))])
    for (const dir of partitionDirs) {
      if (isDeletablePartitionDir(dir, id)) safeDirs.add(dir)
    }

    const nextProfiles = this.#profiles.filter((profile) => profile.id !== id)
    const nextPending = [
      ...this.#pendingDelete.filter((entry) => entry.id !== id),
      { id, partitionDirs: [...safeDirs] },
    ]
    this.#persist(nextProfiles, nextPending)
    this.#profiles = nextProfiles
    this.#pendingDelete = nextPending

    // Best-effort immediate removal of profile data folder; EBUSY/EPERM is retried next boot.
    try {
      const profileDir = assertSafeChildPath(this.profilesRoot, id)
      if (lstatOrNull(profileDir) !== null) {
        this.#removeDir(profileDir)
      }
    } catch {
      // Retained in pendingDelete[] for next boot before any Electron session opens.
    }
    return true
  }

  #boot(): void {
    mkdirSync(this.userDataDir, { recursive: true, mode: 0o700 })
    assertNotSymlink(this.profilesRoot)

    const rawManifest = this.#readRawManifest()
    const now = this.#now()
    const parsed = rawManifest !== null ? parseStoredProfiles(rawManifest, now) : null

    // Step 0: Flush pendingDelete[] BEFORE any ProfileContext or Electron Session opens.
    let pendingChanged = false
    let remainingPending: PendingProfileDelete[] = []
    if (parsed !== null && parsed.pendingDelete.length > 0) {
      const flushed = this.#flushPendingDeletes(parsed.pendingDelete)
      remainingPending = flushed.remaining
      pendingChanged = flushed.changed
    }

    // Step 1: Clean up any stale `profiles/default.migrating` left by an interrupted migration.
    const migratingDir = assertSafeChildPath(this.profilesRoot, `${DEFAULT_PROFILE_ID}.migrating`)
    if (lstatOrNull(migratingDir) !== null) {
      this.#removeDir(migratingDir)
    }

    // Step 2: Load existing manifest or run crash-safe atomic v1.0.3 -> v1.1.0 migration.
    if (parsed !== null) {
      this.#profiles = parsed.profiles
      this.#pendingDelete = remainingPending
      mkdirSync(this.profilesRoot, { recursive: true, mode: 0o700 })
      for (const profile of this.#profiles) {
        const dir = this.dataDirOf(profile.id)
        mkdirSync(dir, { recursive: true, mode: 0o700 })
      }
      if (parsed.needsRewrite || pendingChanged) {
        this.#persist(this.#profiles, this.#pendingDelete)
      }
      return
    }

    // Manifest missing or unreadable: check for crash recovery or fresh/v1.0.3 atomic migration.
    const defaultDir = assertSafeChildPath(this.profilesRoot, DEFAULT_PROFILE_ID)
    const defaultInfo = lstatOrNull(defaultDir)
    const markerPath = join(defaultDir, MIGRATION_MARKER_NAME)
    const markerInfo = lstatOrNull(markerPath)

    if (defaultInfo?.isSymbolicLink()) {
      throw new Error('Default profile directory must not be a symlink')
    }

    if (
      defaultInfo?.isDirectory() &&
      markerInfo &&
      !markerInfo.isSymbolicLink() &&
      markerInfo.isFile()
    ) {
      // Orphan `profiles/default/.migrated-v1` without `profiles.json`: recover without clobbering.
      this.#profiles = [defaultProfileRecord(now)]
      this.#pendingDelete = []
      this.#persist(this.#profiles, this.#pendingDelete)
      return
    }

    if (defaultInfo?.isDirectory() && readdirSync(defaultDir).length > 0) {
      // Non-empty `profiles/default` already holds data: preserve it and record migration marker.
      writeFileAtomic(markerPath, JSON.stringify({ version: 1, migratedAt: now }))
      this.#profiles = [defaultProfileRecord(now)]
      this.#pendingDelete = []
      this.#persist(this.#profiles, this.#pendingDelete)
      return
    }

    if (defaultInfo !== null) {
      this.#removeDir(defaultDir)
    }

    this.#migrateLegacyDefault(migratingDir, defaultDir, now)
    this.#profiles = [defaultProfileRecord(now)]
    this.#pendingDelete = []
    this.#persist(this.#profiles, this.#pendingDelete)
  }

  #readRawManifest(): unknown {
    const info = lstatOrNull(this.manifestPath)
    if (!info || info.isSymbolicLink() || !info.isFile()) return null
    try {
      return JSON.parse(readFileSync(this.manifestPath, 'utf8'))
    } catch {
      return null
    }
  }

  #flushPendingDeletes(entries: readonly PendingProfileDelete[]): {
    remaining: PendingProfileDelete[]
    changed: boolean
  } {
    const remaining: PendingProfileDelete[] = []
    let changed = false
    const profilesRootInfo = lstatOrNull(this.profilesRoot)
    const partitionsRootInfo = lstatOrNull(this.partitionsRoot)
    const canTouchProfiles =
      profilesRootInfo !== null &&
      !profilesRootInfo.isSymbolicLink() &&
      profilesRootInfo.isDirectory()
    const canTouchPartitions =
      partitionsRootInfo !== null &&
      !partitionsRootInfo.isSymbolicLink() &&
      partitionsRootInfo.isDirectory()

    for (const entry of entries) {
      if (entry.id === DEFAULT_PROFILE_ID || !isValidProfileId(entry.id)) {
        changed = true
        continue
      }

      let profileDirFailed = false
      if (canTouchProfiles) {
        try {
          const profileDir = assertSafeChildPath(this.profilesRoot, entry.id)
          if (lstatOrNull(profileDir) !== null) {
            this.#removeDir(profileDir)
            changed = true
          }
        } catch {
          profileDirFailed = true
        }
      }

      const failedPartitionDirs: string[] = []
      for (const dir of entry.partitionDirs) {
        if (!isDeletablePartitionDir(dir, entry.id)) {
          changed = true
          continue
        }
        if (!canTouchPartitions) {
          changed = true
          continue
        }
        try {
          const partitionPath = assertSafeChildPath(this.partitionsRoot, dir)
          if (lstatOrNull(partitionPath) !== null) {
            this.#removeDir(partitionPath)
          }
          changed = true
        } catch {
          failedPartitionDirs.push(dir)
        }
      }

      if (profileDirFailed || failedPartitionDirs.length > 0) {
        remaining.push({ id: entry.id, partitionDirs: failedPartitionDirs })
      } else {
        changed = true
      }
    }

    return { remaining, changed }
  }

  #migrateLegacyDefault(migratingDir: string, defaultDir: string, now: number): void {
    mkdirSync(this.profilesRoot, { recursive: true, mode: 0o700 })
    mkdirSync(migratingDir, { mode: 0o700 })
    try {
      for (const filename of LEGACY_PROFILE_FILES) {
        const srcPath = join(this.userDataDir, filename)
        const dstPath = join(migratingDir, filename)
        copyRegularFileSynced(srcPath, dstPath)
      }
      const markerPath = join(migratingDir, MIGRATION_MARKER_NAME)
      writeFileAtomic(markerPath, JSON.stringify({ version: 1, migratedAt: now }))
      renameSync(migratingDir, defaultDir)
      tryFsyncDir(this.profilesRoot)
    } catch (error: unknown) {
      if (existsSync(migratingDir)) {
        try {
          this.#removeDir(migratingDir)
        } catch {
          // Leave cleanup to next boot.
        }
      }
      throw error
    }
  }

  #persist(
    profiles: readonly ProfileRecord[],
    pendingDelete: readonly PendingProfileDelete[],
  ): void {
    const payload: StoredProfilesFile = {
      version: 1,
      profiles: profiles.map(cloneRecord),
      pendingDelete: pendingDelete.map((entry) => ({
        id: entry.id,
        partitionDirs: [...entry.partitionDirs],
      })),
    }
    writeFileAtomic(this.manifestPath, JSON.stringify(payload, null, 2))
  }
}
