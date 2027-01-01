import { createHash } from 'node:crypto'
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
  isValidAccountId,
  isValidProfileId,
  MAX_PROFILE_AVATAR_BYTES,
  MAX_PROFILE_AVATAR_DATA_URL_LEN,
  MAX_PROFILE_AVATAR_DIMENSION,
  MAX_PROFILES,
  normalizeProfileName,
  parsePartitionOwner,
  parseProfileColor,
  partitionDirName,
  partitionOfAccount,
  partitionOfProfile,
  PROFILE_COLORS,
  slugifyProfileName,
  type ProfileColor,
  type ProfileRecord,
  type ProfileSummary,
} from '../shared/profiles.ts'

export const PROFILES_FILE_NAME = 'profiles.json'
export const PROFILES_DIR_NAME = 'profiles'
export const PROFILE_AVATAR_FILE_NAME = 'avatar.png'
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

export type AvatarSanitizer = (bytes: Buffer, format: 'png' | 'webp') => Buffer

export interface ProfileManagerOptions {
  readonly now?: () => number
  /** Optional directory-removal hook for deterministic unit testing (e.g. simulating `EBUSY`). */
  readonly removeDir?: (targetPath: string) => void
  /** Optional image sanitizer (e.g. Electron `nativeImage` decode/resize/re-encode to PNG). */
  readonly sanitizeAvatar?: AvatarSanitizer
}

interface StoredProfileRecord {
  id: string
  name: string
  color: ProfileColor
  createdAt: number
  lastUsedAt: number
}

interface StoredProfilesFile {
  version: 1
  profiles: StoredProfileRecord[]
  pendingDelete: PendingProfileDelete[]
}

const NOFOLLOW_FLAG = process.platform === 'win32' ? 0 : constants.O_NOFOLLOW
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const IHDR_TAG = Buffer.from('IHDR', 'ascii')
const RIFF_TAG = Buffer.from('RIFF', 'ascii')
const WEBP_TAG = Buffer.from('WEBP', 'ascii')
export const MAX_AVATAR_INPUT_DIMENSION = 1024
const AVATAR_DATA_URL_PATTERN = /^data:image\/(png|webp);base64,([A-Za-z0-9+/]+={0,2})$/

interface ImageDimensions {
  readonly width: number
  readonly height: number
}

function isWithinDimensionLimit(dims: ImageDimensions | null, maxDimension: number): boolean {
  return (
    dims !== null &&
    dims.width >= 1 &&
    dims.width <= maxDimension &&
    dims.height >= 1 &&
    dims.height <= maxDimension
  )
}

function parsePngDimensions(bytes: Buffer): ImageDimensions | null {
  if (bytes.byteLength < 33 || bytes.byteLength > MAX_PROFILE_AVATAR_BYTES) return null
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return null
  if (bytes.readUInt32BE(8) !== 13) return null
  if (!bytes.subarray(12, 16).equals(IHDR_TAG)) return null
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  if (width < 1 || height < 1) return null
  return { width, height }
}

function parseVp8LossyDimensions(
  bytes: Buffer,
  payloadStart: number,
  chunkSize: number,
): ImageDimensions | null {
  if (chunkSize < 10 || payloadStart + 10 > bytes.byteLength) return null
  const frameTag0 = bytes[payloadStart]
  if (frameTag0 === undefined || (frameTag0 & 0x01) !== 0) return null
  if (
    bytes[payloadStart + 3] !== 0x9d ||
    bytes[payloadStart + 4] !== 0x01 ||
    bytes[payloadStart + 5] !== 0x2a
  ) {
    return null
  }
  const width = bytes.readUInt16LE(payloadStart + 6) & 0x3fff
  const height = bytes.readUInt16LE(payloadStart + 8) & 0x3fff
  if (width < 1 || height < 1) return null
  return { width, height }
}

function parseVp8LosslessDimensions(
  bytes: Buffer,
  payloadStart: number,
  chunkSize: number,
): ImageDimensions | null {
  if (chunkSize < 5 || payloadStart + 5 > bytes.byteLength) return null
  if (bytes[payloadStart] !== 0x2f) return null
  const bits = bytes.readUInt32LE(payloadStart + 1)
  if (((bits >>> 29) & 0x07) !== 0) return null
  const width = (bits & 0x3fff) + 1
  const height = ((bits >>> 14) & 0x3fff) + 1
  return { width, height }
}

function validateWebpSubchunks(
  bytes: Buffer,
  start: number,
  end: number,
  maxDimension: number,
  allowAnmf: boolean,
): boolean {
  let offset = start
  while (offset < end) {
    if (offset + 8 > end) return false
    const subTag = bytes.subarray(offset, offset + 4).toString('ascii')
    const subSize = bytes.readUInt32LE(offset + 4)
    const subStart = offset + 8
    const subEnd = subStart + subSize
    if (subEnd > end) return false
    if (subTag === 'VP8 ') {
      if (
        !isWithinDimensionLimit(parseVp8LossyDimensions(bytes, subStart, subSize), maxDimension)
      ) {
        return false
      }
    } else if (subTag === 'VP8L') {
      if (
        !isWithinDimensionLimit(parseVp8LosslessDimensions(bytes, subStart, subSize), maxDimension)
      ) {
        return false
      }
    } else if (allowAnmf && subTag === 'ANMF') {
      if (subSize < 16) return false
      const frameWidth = bytes.readUIntLE(subStart + 6, 3) + 1
      const frameHeight = bytes.readUIntLE(subStart + 9, 3) + 1
      if (!isWithinDimensionLimit({ width: frameWidth, height: frameHeight }, maxDimension)) {
        return false
      }
      if (!validateWebpSubchunks(bytes, subStart + 16, subEnd, maxDimension, false)) {
        return false
      }
    }
    offset = subEnd + (subSize & 1)
  }
  return true
}

/**
 * Verifies real PNG magic bytes, IHDR chunk header, sane positive dimensions (`<= maxDimension`),
 * and byte size cap.
 */
export function isValidPngBuffer(
  bytes: Buffer,
  maxDimension: number = MAX_AVATAR_INPUT_DIMENSION,
): boolean {
  return isWithinDimensionLimit(parsePngDimensions(bytes), maxDimension)
}

/**
 * Verifies real WebP RIFF/WEBP container magic bytes, `VP8 `/`VP8L`/`VP8X` chunk headers,
 * decoded dimensions (`1..maxDimension`), and byte size cap.
 */
export function isValidWebpBuffer(
  bytes: Buffer,
  maxDimension: number = MAX_AVATAR_INPUT_DIMENSION,
): boolean {
  if (bytes.byteLength < 20 || bytes.byteLength > MAX_PROFILE_AVATAR_BYTES) return false
  if (!bytes.subarray(0, 4).equals(RIFF_TAG)) return false
  const riffSize = bytes.readUInt32LE(4)
  if (riffSize < 12 || riffSize + 8 > bytes.byteLength) return false
  if (!bytes.subarray(8, 12).equals(WEBP_TAG)) return false

  const riffEnd = riffSize + 8
  const chunkTag = bytes.subarray(12, 16).toString('ascii')
  const chunkSize = bytes.readUInt32LE(16)
  const payloadStart = 20
  const payloadEnd = payloadStart + chunkSize
  if (payloadEnd > riffEnd) return false

  if (chunkTag === 'VP8 ') {
    return isWithinDimensionLimit(
      parseVp8LossyDimensions(bytes, payloadStart, chunkSize),
      maxDimension,
    )
  }
  if (chunkTag === 'VP8L') {
    return isWithinDimensionLimit(
      parseVp8LosslessDimensions(bytes, payloadStart, chunkSize),
      maxDimension,
    )
  }
  if (chunkTag === 'VP8X') {
    if (chunkSize !== 10 || payloadEnd > riffEnd) return false
    const canvasWidth = bytes.readUIntLE(payloadStart + 4, 3) + 1
    const canvasHeight = bytes.readUIntLE(payloadStart + 7, 3) + 1
    if (!isWithinDimensionLimit({ width: canvasWidth, height: canvasHeight }, maxDimension)) {
      return false
    }
    return validateWebpSubchunks(bytes, payloadEnd, riffEnd, maxDimension, true)
  }
  return false
}

/**
 * Strictly parses and validates an uploaded profile avatar data URL (`image/png` or `image/webp`
 * base64 only), enforcing canonical base64, decoded byte cap, and real raster magic bytes.
 */
export function decodeProfileAvatarDataUrl(raw: unknown): {
  readonly bytes: Buffer
  readonly format: 'png' | 'webp'
} {
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new Error('Invalid profile avatar')
  }
  if (raw.length > MAX_PROFILE_AVATAR_DATA_URL_LEN) {
    throw new Error('Profile avatar exceeds maximum size')
  }
  const match = AVATAR_DATA_URL_PATTERN.exec(raw)
  if (match === null) {
    throw new Error('Invalid profile avatar')
  }
  const format = match[1] === 'webp' ? 'webp' : 'png'
  const base64 = match[2]
  if (base64 === undefined || base64.length % 4 !== 0) {
    throw new Error('Invalid profile avatar')
  }
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.byteLength === 0 || bytes.toString('base64') !== base64) {
    throw new Error('Invalid profile avatar')
  }
  if (bytes.byteLength > MAX_PROFILE_AVATAR_BYTES) {
    throw new Error('Profile avatar exceeds maximum size')
  }
  if (format === 'png' && !isValidPngBuffer(bytes)) {
    throw new Error('Invalid profile avatar')
  }
  if (format === 'webp' && !isValidWebpBuffer(bytes)) {
    throw new Error('Invalid profile avatar')
  }
  return { bytes, format }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorCodeOf(error: unknown): string | undefined {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
  ) {
    return error.code
  }
  return undefined
}

function isBusyError(error: unknown): boolean {
  const code = errorCodeOf(error)
  if (code === 'EBUSY' || (process.platform === 'win32' && code === 'EPERM')) return true
  return code === undefined && error instanceof Error && error.message === 'EBUSY'
}

/**
 * Runs `lstatSync` and returns `null` ONLY for missing paths (`ENOENT` / `ENOTDIR`).
 * Permission or lock errors (`EACCES`, `EPERM`, `EBUSY`, etc.) are rethrown fail-closed.
 */
export function lstatOrNull(targetPath: string): Stats | null {
  try {
    return lstatSync(targetPath)
  } catch (error: unknown) {
    const code = errorCodeOf(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw error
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

export function tryFsyncDir(dirPath: string): void {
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
export function writeFileAtomic(filePath: string, content: string | Buffer): void {
  const tmpPath = `${filePath}.tmp`
  assertNotSymlink(tmpPath)
  let fd: number | null = null
  let openedTmp = false
  try {
    fd = openSync(
      tmpPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | NOFOLLOW_FLAG,
      0o600,
    )
    openedTmp = true
    writeFileSync(fd, content)
    fsyncSync(fd)
    closeSync(fd)
    fd = null
    renameSync(tmpPath, filePath)
  } catch (error: unknown) {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {
        // Ignore close error on cleanup path.
      }
    }
    if (openedTmp) {
      try {
        rmSync(tmpPath, { force: true })
      } catch {
        // Ignore temp cleanup error.
      }
    }
    throw error
  }
  tryFsyncDir(dirname(filePath))
}

export const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

/**
 * Copies a legacy regular file byte-for-byte with `O_NOFOLLOW`, `0o600` permissions, `fsyncSync`,
 * and exact byte-size verification. Answers with the SHA-256 of what it copied, or `null` for the
 * entries it skips: missing ones, symlinks, and non-regular files.
 */
function copyRegularFileSynced(srcPath: string, dstPath: string): string | null {
  const srcLstat = lstatOrNull(srcPath)
  if (!srcLstat || srcLstat.isSymbolicLink() || !srcLstat.isFile()) return null

  let srcFd: number | null = null
  let bytes: Buffer
  let srcSize: number
  try {
    srcFd = openSync(srcPath, constants.O_RDONLY | NOFOLLOW_FLAG)
    const srcFstat = fstatSync(srcFd)
    if (!srcFstat.isFile()) return null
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
  return sha256(bytes)
}

function toStoredRecord(record: ProfileRecord): StoredProfileRecord {
  return {
    id: record.id,
    name: record.name,
    color: record.color,
    createdAt: record.createdAt,
    lastUsedAt: record.lastUsedAt,
  }
}

function cloneRecord(record: ProfileRecord, avatar?: string): ProfileRecord {
  return {
    id: record.id,
    name: record.name,
    color: record.color,
    ...(avatar !== undefined ? { avatar } : {}),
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

function recoveredProfileName(id: string): string {
  const spaced = id
    .split('-')
    .filter((part) => part.length > 0)
    .map((part) => `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`)
    .join(' ')
  return normalizeProfileName(spaced) ?? id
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
  const rawProfiles = raw['profiles']
  if (!Array.isArray(rawProfiles)) return null
  let needsRewrite = raw['version'] !== 1

  const profiles: ProfileRecord[] = []
  const seenProfileIds = new Set<string>()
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

    const parsedColor = parseProfileColor(entry['color'])
    const color: ProfileColor = parsedColor ?? DEFAULT_PROFILE_COLOR
    if (parsedColor === null || parsedColor !== entry['color']) needsRewrite = true

    if (entry['avatar'] !== undefined) needsRewrite = true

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
      createdAt,
      lastUsedAt,
    })
  }
  if (profiles.length === 0) return null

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
  if (rootInfo?.isSymbolicLink()) {
    throw new Error(`Refusing to follow symlink at "${partitionsRoot}"`)
  }
  if (rootInfo?.isDirectory()) {
    for (const partition of [...result]) {
      const entryPath = join(partitionsRoot, partitionDirName(partition))
      const info = lstatOrNull(entryPath)
      if (info !== null && (info.isSymbolicLink() || !info.isDirectory())) {
        result.delete(partition)
      }
    }
    let entries: string[]
    try {
      entries = await readdir(partitionsRoot)
    } catch (error: unknown) {
      if (errorCodeOf(error) !== 'ENOENT') throw error
      entries = []
    }
    for (const name of entries) {
      const partition = `persist:${name}`
      if (!isPartitionOwnedByProfile(partition, profileId)) continue
      const entryPath = join(partitionsRoot, name)
      const info = lstatOrNull(entryPath)
      if (!info || info.isSymbolicLink() || !info.isDirectory()) {
        result.delete(partition)
        continue
      }
      result.add(partition)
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
  readonly #sanitizeAvatar: AvatarSanitizer | undefined
  readonly #avatars = new Map<string, string>()
  #profiles: ProfileRecord[] = []
  #pendingDelete: PendingProfileDelete[] = []
  #migratedNow = false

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
    this.#sanitizeAvatar = options.sanitizeAvatar

    this.#boot()
    this.#loadAvatars()
  }

  /** Whether this start copied the v1.0.3 files into `profiles/default`. */
  get migratedNow(): boolean {
    return this.#migratedNow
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
      ...cloneRecord(record, this.#avatars.get(record.id)),
      isDefault: record.id === DEFAULT_PROFILE_ID,
      openWindows: countOf(record.id),
    }))
  }

  get(id: string): ProfileRecord | undefined {
    if (!isValidProfileId(id)) return undefined
    const found = this.#profiles.find((profile) => profile.id === id)
    return found ? cloneRecord(found, this.#avatars.get(found.id)) : undefined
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
    const color = parseProfileColor(input.color)
    if (color === null) {
      throw new Error('Invalid profile color')
    }
    const preparedAvatar =
      input.avatar !== undefined && input.avatar !== null ? this.#prepareAvatar(input.avatar) : null
    const reserved = new Set<string>([
      DEFAULT_PROFILE_ID,
      ...this.#profiles.map((profile) => profile.id),
      ...this.#pendingDelete.map((entry) => entry.id),
    ])

    assertNotSymlink(this.profilesRoot)
    const profilesRootInfo = lstatOrNull(this.profilesRoot)
    if (profilesRootInfo !== null && !profilesRootInfo.isDirectory()) {
      throw new Error(`Profiles root "${this.profilesRoot}" is not a directory`)
    }
    if (profilesRootInfo !== null) {
      let existingProfileEntries: string[]
      try {
        existingProfileEntries = readdirSync(this.profilesRoot)
      } catch (error: unknown) {
        if (errorCodeOf(error) !== 'ENOENT') throw error
        existingProfileEntries = []
      }
      for (const entry of existingProfileEntries) {
        reserved.add(entry)
        reserved.add(entry.toLowerCase())
      }
    }

    const partitionsRootInfo = lstatOrNull(this.partitionsRoot)
    if (partitionsRootInfo?.isSymbolicLink()) {
      throw new Error(`Refusing to follow symlink at "${this.partitionsRoot}"`)
    }
    if (partitionsRootInfo?.isDirectory()) {
      let existingPartitionEntries: string[]
      try {
        existingPartitionEntries = readdirSync(this.partitionsRoot)
      } catch (error: unknown) {
        if (errorCodeOf(error) !== 'ENOENT') throw error
        existingPartitionEntries = []
      }
      for (const entry of existingPartitionEntries) {
        const owner = parsePartitionOwner(`persist:${entry}`)
        if (owner !== null) reserved.add(owner.profileId)
        const lowerOwner = parsePartitionOwner(`persist:${entry.toLowerCase()}`)
        if (lowerOwner !== null) reserved.add(lowerOwner.profileId)
      }
    }

    const id = slugifyProfileName(name, reserved)
    const now = this.#now()
    const record: ProfileRecord = {
      id,
      name,
      color,
      createdAt: now,
      lastUsedAt: now,
    }

    assertNotSymlink(this.profilesRoot)
    mkdirSync(this.profilesRoot, { recursive: true, mode: 0o700 })
    const dir = this.dataDirOf(id)
    mkdirSync(dir, { mode: 0o700 })

    const nextProfiles = [...this.#profiles, record]
    try {
      if (preparedAvatar !== null) {
        this.#writeAvatarFile(id, preparedAvatar.png)
      }
      this.#persist(nextProfiles, this.#pendingDelete)
    } catch (error: unknown) {
      try {
        this.#removeDir(dir)
      } catch {
        // Ignore cleanup failure when rolling back a failed manifest write.
      }
      throw error
    }
    this.#profiles = nextProfiles
    if (preparedAvatar !== null) {
      this.#avatars.set(id, preparedAvatar.dataUrl)
    }
    return cloneRecord(record, preparedAvatar?.dataUrl)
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
      const parsedColor = parseProfileColor(patch.color)
      if (parsedColor === null) throw new Error('Invalid profile color')
      nextColor = parsedColor
    }

    let avatarAction:
      | { readonly kind: 'keep' }
      | { readonly kind: 'remove' }
      | { readonly kind: 'set'; readonly png: Buffer; readonly dataUrl: string } = { kind: 'keep' }
    if ('avatar' in patch && patch.avatar !== undefined) {
      if (patch.avatar === null) {
        avatarAction = { kind: 'remove' }
      } else {
        const prepared = this.#prepareAvatar(patch.avatar)
        avatarAction = { kind: 'set', png: prepared.png, dataUrl: prepared.dataUrl }
      }
    }

    const updated: ProfileRecord = {
      id: existing.id,
      name: nextName,
      color: nextColor,
      createdAt: existing.createdAt,
      lastUsedAt: existing.lastUsedAt,
    }
    const metaChanged = updated.name !== existing.name || updated.color !== existing.color

    let previousAvatarBytes: Buffer | null = null
    let avatarDiskMutated = false
    if (avatarAction.kind === 'set') {
      const dir = this.dataDirOf(id)
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      if (metaChanged) {
        previousAvatarBytes = this.#readAvatarBytesForRollback(id)
      }
      this.#writeAvatarFile(id, avatarAction.png)
      avatarDiskMutated = true
    } else if (avatarAction.kind === 'remove') {
      if (metaChanged) {
        previousAvatarBytes = this.#readAvatarBytesForRollback(id)
      }
      avatarDiskMutated = this.#removeAvatarFile(id)
    }

    if (metaChanged) {
      const nextProfiles = this.#profiles.map((item, i) => (i === index ? updated : item))
      try {
        this.#persist(nextProfiles, this.#pendingDelete)
      } catch (error: unknown) {
        if (avatarDiskMutated) {
          this.#rollbackAvatarFile(id, previousAvatarBytes)
        }
        throw error
      }
      this.#profiles = nextProfiles
    }

    if (avatarAction.kind === 'set') {
      this.#avatars.set(id, avatarAction.dataUrl)
    } else if (avatarAction.kind === 'remove') {
      this.#avatars.delete(id)
    }
    return cloneRecord(updated, this.#avatars.get(id))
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
    this.#avatars.delete(id)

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

    const now = this.#now()
    const manifest = this.#readManifest(now)

    // Step 0: Flush pendingDelete[] BEFORE any ProfileContext or Electron Session opens.
    let pendingChanged = false
    let remainingPending: PendingProfileDelete[] = []
    if (manifest.status === 'valid' && manifest.pendingDelete.length > 0) {
      const flushed = this.#flushPendingDeletes(manifest.pendingDelete)
      remainingPending = flushed.remaining
      pendingChanged = flushed.changed
    }

    // Step 1: Clean up any stale `profiles/default.migrating` left by an interrupted migration.
    // When `profiles.json` is already valid, ignore `EBUSY` (e.g. AV lock) so startup stays healthy.
    const migratingDir = assertSafeChildPath(this.profilesRoot, `${DEFAULT_PROFILE_ID}.migrating`)
    if (manifest.status === 'valid') {
      try {
        if (lstatOrNull(migratingDir) !== null) {
          this.#removeDir(migratingDir)
        }
      } catch (error: unknown) {
        if (!isBusyError(error)) throw error
      }
    } else if (lstatOrNull(migratingDir) !== null) {
      this.#removeDir(migratingDir)
    }

    // Step 2: Load existing valid manifest.
    if (manifest.status === 'valid') {
      this.#profiles = manifest.profiles
      this.#pendingDelete = remainingPending
      mkdirSync(this.profilesRoot, { recursive: true, mode: 0o700 })
      for (const profile of this.#profiles) {
        const dir = this.dataDirOf(profile.id)
        mkdirSync(dir, { recursive: true, mode: 0o700 })
      }
      if (manifest.needsRewrite || pendingChanged) {
        this.#persist(this.#profiles, this.#pendingDelete)
      }
      return
    }

    // Step 3: Back up corrupt `profiles.json` before rebuilding from on-disk profile directories.
    if (manifest.status === 'corrupt') {
      this.#backupCorruptManifest(now)
    }

    // Step 4: Ensure `profiles/default` exists via crash recovery or atomic v1.0.3 migration,
    // preserving any valid existing non-default `profiles/<id>` directories.
    const defaultDir = assertSafeChildPath(this.profilesRoot, DEFAULT_PROFILE_ID)
    const defaultInfo = lstatOrNull(defaultDir)
    const markerPath = join(defaultDir, MIGRATION_MARKER_NAME)
    const markerInfo = lstatOrNull(markerPath)

    if (defaultInfo?.isSymbolicLink()) {
      throw new Error('Default profile directory must not be a symlink')
    }

    const recoveredNonDefault = this.#discoverExistingNonDefaultProfiles(now)

    if (
      defaultInfo?.isDirectory() &&
      markerInfo &&
      !markerInfo.isSymbolicLink() &&
      markerInfo.isFile()
    ) {
      // Orphan `profiles/default/.migrated-v1` (or corrupt `profiles.json`): recover without clobbering.
      this.#profiles = [defaultProfileRecord(now), ...recoveredNonDefault]
      this.#pendingDelete = []
      this.#persist(this.#profiles, this.#pendingDelete)
      return
    }

    if (defaultInfo?.isDirectory() && readdirSync(defaultDir).length > 0) {
      // Non-empty `profiles/default` already holds data: preserve it and record migration marker.
      writeFileAtomic(markerPath, JSON.stringify({ version: 1, migratedAt: now, hashes: {} }))
      this.#profiles = [defaultProfileRecord(now), ...recoveredNonDefault]
      this.#pendingDelete = []
      this.#persist(this.#profiles, this.#pendingDelete)
      return
    }

    if (defaultInfo !== null) {
      this.#removeDir(defaultDir)
    }

    this.#migrateLegacyDefault(migratingDir, defaultDir, now)
    this.#profiles = [defaultProfileRecord(now), ...recoveredNonDefault]
    this.#pendingDelete = []
    this.#persist(this.#profiles, this.#pendingDelete)
  }

  #readManifest(now: number):
    | { readonly status: 'missing' }
    | { readonly status: 'corrupt' }
    | {
        readonly status: 'valid'
        readonly profiles: ProfileRecord[]
        readonly pendingDelete: PendingProfileDelete[]
        readonly needsRewrite: boolean
      } {
    const info = lstatOrNull(this.manifestPath)
    if (info === null) return { status: 'missing' }
    if (info.isSymbolicLink()) {
      throw new Error(`Refusing to follow symlink at "${this.manifestPath}"`)
    }
    if (!info.isFile()) return { status: 'corrupt' }

    let rawText: string
    let fd: number | null = null
    try {
      fd = openSync(this.manifestPath, constants.O_RDONLY | NOFOLLOW_FLAG)
      rawText = readFileSync(fd, 'utf8')
    } catch (error: unknown) {
      if (errorCodeOf(error) === 'ENOENT') return { status: 'missing' }
      throw error
    } finally {
      if (fd !== null) closeSync(fd)
    }

    let raw: unknown
    try {
      raw = JSON.parse(rawText)
    } catch {
      return { status: 'corrupt' }
    }
    const parsed = parseStoredProfiles(raw, now)
    if (parsed === null) return { status: 'corrupt' }
    return {
      status: 'valid',
      profiles: parsed.profiles,
      pendingDelete: parsed.pendingDelete,
      needsRewrite: parsed.needsRewrite,
    }
  }

  #backupCorruptManifest(now: number): void {
    const basePath = `${this.manifestPath}.corrupt.${now}`
    let backupPath = basePath
    try {
      let suffix = 2
      while (lstatOrNull(backupPath) !== null && suffix < 1000) {
        backupPath = `${basePath}-${suffix}`
        suffix++
      }
      renameSync(this.manifestPath, backupPath)
      tryFsyncDir(this.userDataDir)
    } catch (error: unknown) {
      console.error(`Could not back up corrupt ${PROFILES_FILE_NAME}:`, error)
    }
  }

  #discoverExistingNonDefaultProfiles(now: number): ProfileRecord[] {
    const rootInfo = lstatOrNull(this.profilesRoot)
    if (!rootInfo || rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) return []
    const recovered: ProfileRecord[] = []
    const names = readdirSync(this.profilesRoot).sort()
    for (const name of names) {
      if (recovered.length >= MAX_PROFILES - 1) break
      if (name === DEFAULT_PROFILE_ID || !isValidProfileId(name)) continue
      const childPath = assertSafeChildPath(this.profilesRoot, name)
      const info = lstatOrNull(childPath)
      if (!info || info.isSymbolicLink() || !info.isDirectory()) continue
      const color =
        PROFILE_COLORS[(recovered.length + 1) % PROFILE_COLORS.length] ?? DEFAULT_PROFILE_COLOR
      recovered.push({
        id: name,
        name: recoveredProfileName(name),
        color,
        createdAt: now,
        lastUsedAt: now,
      })
    }
    return recovered
  }

  #flushPendingDeletes(entries: readonly PendingProfileDelete[]): {
    remaining: PendingProfileDelete[]
    changed: boolean
  } {
    const remaining: PendingProfileDelete[] = []
    let changed = false
    const profilesRootInfo = lstatOrNull(this.profilesRoot)
    let partitionsRootInfo: Stats | null = null
    let partitionsRootReadable = true
    try {
      partitionsRootInfo = lstatOrNull(this.partitionsRoot)
    } catch {
      partitionsRootReadable = false
    }
    const canTouchProfiles =
      profilesRootInfo !== null &&
      !profilesRootInfo.isSymbolicLink() &&
      profilesRootInfo.isDirectory()
    const canTouchPartitions =
      partitionsRootReadable &&
      partitionsRootInfo !== null &&
      !partitionsRootInfo.isSymbolicLink() &&
      partitionsRootInfo.isDirectory()

    for (const entry of entries) {
      if (entry.id === DEFAULT_PROFILE_ID || !isValidProfileId(entry.id)) {
        changed = true
        continue
      }

      let profileDirFailed = false
      if (profilesRootInfo !== null && !canTouchProfiles) {
        profileDirFailed = true
      } else if (canTouchProfiles) {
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
        if (partitionsRootReadable && partitionsRootInfo === null) {
          changed = true
          continue
        }
        if (!canTouchPartitions) {
          failedPartitionDirs.push(dir)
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
      const hashes: Record<string, string> = {}
      for (const filename of LEGACY_PROFILE_FILES) {
        const srcPath = join(this.userDataDir, filename)
        const hash = copyRegularFileSynced(srcPath, join(migratingDir, filename))
        if (hash !== null) hashes[filename] = hash
      }
      const markerPath = join(migratingDir, MIGRATION_MARKER_NAME)
      writeFileAtomic(markerPath, JSON.stringify({ version: 1, migratedAt: now, hashes }))
      renameSync(migratingDir, defaultDir)
      tryFsyncDir(this.profilesRoot)
      this.#migratedNow = true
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

  #prepareAvatar(raw: unknown): { readonly png: Buffer; readonly dataUrl: string } {
    const decoded = decodeProfileAvatarDataUrl(raw)
    let png: Buffer
    if (this.#sanitizeAvatar !== undefined) {
      png = this.#sanitizeAvatar(decoded.bytes, decoded.format)
    } else if (decoded.format === 'png') {
      png = decoded.bytes
    } else {
      throw new Error('Invalid profile avatar')
    }
    if (!isValidPngBuffer(png, MAX_PROFILE_AVATAR_DIMENSION)) {
      throw new Error('Invalid profile avatar')
    }
    return {
      png,
      dataUrl: `data:image/png;base64,${png.toString('base64')}`,
    }
  }

  #avatarPathOf(id: string): string {
    const dir = this.dataDirOf(id)
    return assertSafeChildPath(dir, PROFILE_AVATAR_FILE_NAME)
  }

  #readAvatarBytesForRollback(id: string): Buffer | null {
    const avatarPath = this.#avatarPathOf(id)
    const info = lstatOrNull(avatarPath)
    if (info === null) return null
    if (info.isSymbolicLink()) {
      throw new Error(`Refusing to follow symlink at "${avatarPath}"`)
    }
    if (!info.isFile()) {
      throw new Error(`Avatar path "${avatarPath}" is not a regular file`)
    }
    if (info.size > MAX_PROFILE_AVATAR_BYTES) return null
    let fd: number | null = null
    try {
      fd = openSync(avatarPath, constants.O_RDONLY | NOFOLLOW_FLAG)
      const opened = fstatSync(fd)
      if (!opened.isFile() || opened.size > MAX_PROFILE_AVATAR_BYTES) return null
      return readFileSync(fd)
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd)
        } catch {
          // Ignore close error on rollback read path.
        }
      }
    }
  }

  #rollbackAvatarFile(id: string, previousBytes: Buffer | null): void {
    try {
      if (previousBytes !== null) {
        this.#writeAvatarFile(id, previousBytes)
      } else {
        this.#removeAvatarFile(id)
      }
    } catch {
      // Best-effort rollback when manifest persistence fails.
    }
  }

  #writeAvatarFile(id: string, png: Buffer): void {
    const avatarPath = this.#avatarPathOf(id)
    const info = lstatOrNull(avatarPath)
    if (info?.isSymbolicLink()) {
      throw new Error(`Refusing to follow symlink at "${avatarPath}"`)
    }
    if (info !== null && !info.isFile()) {
      throw new Error(`Avatar path "${avatarPath}" is not a regular file`)
    }
    writeFileAtomic(avatarPath, png)
  }

  #removeAvatarFile(id: string): boolean {
    const avatarPath = this.#avatarPathOf(id)
    const info = lstatOrNull(avatarPath)
    if (info === null) return false
    if (info.isSymbolicLink()) {
      throw new Error(`Refusing to follow symlink at "${avatarPath}"`)
    }
    if (!info.isFile()) {
      throw new Error(`Avatar path "${avatarPath}" is not a regular file`)
    }
    rmSync(avatarPath, { force: true })
    tryFsyncDir(dirname(avatarPath))
    return true
  }

  #readAvatarDataUrl(id: string): string | undefined {
    let fd: number | null = null
    try {
      const avatarPath = this.#avatarPathOf(id)
      const info = lstatOrNull(avatarPath)
      if (info === null || info.isSymbolicLink() || !info.isFile()) return undefined
      if (info.size <= 0 || info.size > MAX_PROFILE_AVATAR_BYTES) return undefined
      fd = openSync(avatarPath, constants.O_RDONLY | NOFOLLOW_FLAG)
      const opened = fstatSync(fd)
      if (!opened.isFile() || opened.size <= 0 || opened.size > MAX_PROFILE_AVATAR_BYTES) {
        return undefined
      }
      const bytes = readFileSync(fd)
      if (!isValidPngBuffer(bytes, MAX_PROFILE_AVATAR_DIMENSION)) return undefined
      return `data:image/png;base64,${bytes.toString('base64')}`
    } catch {
      return undefined
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd)
        } catch {
          // Ignore close error on read path.
        }
      }
    }
  }

  #loadAvatars(): void {
    this.#avatars.clear()
    for (const profile of this.#profiles) {
      const dataUrl = this.#readAvatarDataUrl(profile.id)
      if (dataUrl !== undefined) {
        this.#avatars.set(profile.id, dataUrl)
      }
    }
  }

  #persist(
    profiles: readonly ProfileRecord[],
    pendingDelete: readonly PendingProfileDelete[],
  ): void {
    const payload: StoredProfilesFile = {
      version: 1,
      profiles: profiles.map(toStoredRecord),
      pendingDelete: pendingDelete.map((entry) => ({
        id: entry.id,
        partitionDirs: [...entry.partitionDirs],
      })),
    }
    writeFileAtomic(this.manifestPath, JSON.stringify(payload, null, 2))
  }
}
