import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { AppContext } from '../src/main/app-context.ts'
import type { DownloadSession } from '../src/main/downloads.ts'
import type { PermissionPageLike, PermissionSessionLike } from '../src/main/permissions.ts'
import { ProfileContext } from '../src/main/profile-context.ts'
import {
  decodeProfileAvatarDataUrl,
  isValidPngBuffer,
  isValidWebpBuffer,
  LEGACY_PROFILE_FILES,
  lstatOrNull,
  MAX_AVATAR_INPUT_DIMENSION,
  MIGRATION_MARKER_NAME,
  PROFILE_AVATAR_FILE_NAME,
  PROFILES_FILE_NAME,
  ProfileManager,
  savedPartitionsForProfile,
} from '../src/main/profiles.ts'
import type { Cipher } from '../src/main/vault/vault.ts'
import { isExtensionPartition } from '../src/shared/extensions.ts'
import { en } from '../src/shared/i18n/en.ts'
import {
  DEFAULT_PROFILE_ID,
  isCustomProfileColor,
  isDeletablePartitionDir,
  isPartitionOwnedByProfile,
  isPresetProfileColor,
  isProfileColor,
  isSafeProfileAvatarDataUrl,
  isValidProfileColor,
  isValidProfileId,
  MAX_PROFILE_AVATAR_BYTES,
  MAX_PROFILES,
  normalizeProfileColor,
  normalizeProfileName,
  parsePartitionOwner,
  partitionDirName,
  partitionOfAccount,
  partitionOfProfile,
  profileColorDisplayLabel,
  PROFILES_POPOVER_DOCK_INSET,
  PROFILES_POPOVER_EDGE,
  PROFILES_POPOVER_GAP,
  PROFILES_POPOVER_GUTTER,
  PROFILES_POPOVER_TOP_GUTTER,
  PROFILES_POPOVER_WIDTH,
  profileInitials,
  profilesPopoverBounds,
  resolveProfileColorCss,
} from '../src/shared/profiles.ts'
import { settingsSectionOf, VISIBLE_SETTINGS_SECTIONS } from '../src/shared/settings.ts'
import { TOOLBAR_HEIGHT } from '../src/shared/types.ts'

const cipher: Cipher = {
  problem: () => Promise.resolve(null),
  encrypt: (text) => Promise.resolve(Buffer.from(Buffer.from(text).map((byte) => byte ^ 0x5a))),
  decrypt: (data) => Promise.resolve(Buffer.from(data.map((byte) => byte ^ 0x5a)).toString()),
}

interface FakeSession extends PermissionSessionLike<FakePage>, DownloadSession {
  checkHandler: Parameters<PermissionSessionLike<FakePage>['setPermissionCheckHandler']>[0]
  requestHandler: Parameters<PermissionSessionLike<FakePage>['setPermissionRequestHandler']>[0]
}

interface FakePage extends PermissionPageLike {
  readonly session: FakeSession
}

function makeSession(persistent = true): FakeSession {
  const own: FakeSession = {
    checkHandler: null,
    requestHandler: null,
    isPersistent: () => persistent,
    setPermissionCheckHandler: (handler) => {
      own.checkHandler = handler
    },
    setPermissionRequestHandler: (handler) => {
      own.requestHandler = handler
    },
    on: () => undefined,
    downloadURL: () => undefined,
  }
  return own
}

function makePage(own: FakeSession): FakePage {
  return {
    session: own,
    isDestroyed: () => false,
    send: () => undefined,
    once: () => undefined,
    off: () => undefined,
  }
}

/** Creates a file symlink, returning false ONLY on Windows when SeCreateSymbolicLinkPrivilege is absent. */
function trySymlinkFile(target: string, linkPath: string): boolean {
  try {
    symlinkSync(target, linkPath)
    return true
  } catch (error: unknown) {
    if (
      process.platform === 'win32' &&
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'EPERM'
    ) {
      return false
    }
    throw error
  }
}

void test('partition naming, disjoint ownership, savedPartitionsForProfile, and isExtensionPartition isolate profiles', async (t) => {
  const userData = mkdtempSync(join(tmpdir(), 'fresta-prof-part-'))
  t.after(() => {
    rmSync(userData, { recursive: true, force: true })
  })

  // Zero-logout v1.0.3 compatibility for default; disjoint namespaces for non-default profiles.
  assert.equal(partitionOfProfile(DEFAULT_PROFILE_ID), 'persist:default')
  assert.equal(partitionOfAccount(DEFAULT_PROFILE_ID, 'acc-1'), 'persist:account-acc-1')
  assert.equal(partitionOfProfile('work'), 'persist:profile-work')
  assert.equal(partitionOfAccount('work', 'acc-1'), 'persist:p-work-account-acc-1')
  assert.equal(partitionOfAccount('my-account', 'acc-1'), 'persist:p-my-account-account-acc-1')

  assert.equal(partitionDirName('persist:default'), 'default')
  assert.equal(partitionDirName('persist:profile-work'), 'profile-work')
  assert.equal(partitionDirName('persist:p-work-account-123'), 'p-work-account-123')
  assert.throws(() => partitionDirName('apart-123'))
  assert.throws(() => partitionDirName('persist:../default'))
  assert.throws(() => partitionOfProfile('../evil'))
  assert.throws(() => partitionOfAccount('work', '../evil'))
  assert.throws(() => partitionOfAccount('work', 'account-1'))

  // Strict unique ownership: zero cross-profile overlap, even on tricky names.
  assert.equal(isPartitionOwnedByProfile('persist:default', 'default'), true)
  assert.equal(isPartitionOwnedByProfile('persist:account-123', 'default'), true)
  assert.equal(isPartitionOwnedByProfile('persist:profile-work', 'default'), false)
  assert.equal(isPartitionOwnedByProfile('persist:p-work-account-123', 'default'), false)

  assert.equal(isPartitionOwnedByProfile('persist:profile-work', 'work'), true)
  assert.equal(isPartitionOwnedByProfile('persist:p-work-account-123', 'work'), true)
  assert.equal(isPartitionOwnedByProfile('persist:default', 'work'), false)
  assert.equal(isPartitionOwnedByProfile('persist:account-123', 'work'), false)
  assert.equal(isPartitionOwnedByProfile('persist:profile-personal', 'work'), false)
  assert.equal(isPartitionOwnedByProfile('persist:p-my-account-account-123', 'my'), false)
  assert.equal(isPartitionOwnedByProfile('persist:p-my-account-account-123', 'my-account'), true)

  for (const invalid of [
    'persist:profile-default',
    'persist:p-default-account-123',
    'persist:profile-',
    'persist:p-work-account-',
    'apart-123',
    'persist:other',
  ]) {
    assert.equal(parsePartitionOwner(invalid), null, invalid)
    assert.equal(isPartitionOwnedByProfile(invalid, 'default'), false, invalid)
    assert.equal(isPartitionOwnedByProfile(invalid, 'work'), false, invalid)
  }

  // Extension partitions cover default + non-default persistent partitions only.
  for (const ok of [
    'persist:default',
    'persist:account-123',
    'persist:profile-work',
    'persist:p-work-account-123',
  ]) {
    assert.equal(isExtensionPartition(ok, true), true, ok)
    assert.equal(isExtensionPartition(ok, false), false, `${ok} non-persistent`)
  }
  for (const blocked of [
    'apart-123',
    'persist:profile-default',
    'persist:p-default-account-123',
    'persist:profile-',
    'persist:p-work-account-',
    'persist:profile-../evil',
  ]) {
    assert.equal(isExtensionPartition(blocked, true), false, blocked)
  }

  // savedPartitionsForProfile returns strictly owned partitions (disk + vault) with zero overlap.
  const partitionsDir = join(userData, 'Partitions')
  for (const dir of [
    'default',
    'account-d-disk',
    'profile-work',
    'p-work-account-w-disk',
    'profile-personal',
    'p-personal-account-p-disk',
    'profile-default',
    'p-default-account-forged',
    'unknown-dir',
  ]) {
    mkdirSync(join(partitionsDir, dir), { recursive: true })
  }

  const defaultParts = new Set(await savedPartitionsForProfile(userData, 'default', ['d-vault']))
  const workParts = new Set(await savedPartitionsForProfile(userData, 'work', ['w-vault']))
  const personalParts = new Set(await savedPartitionsForProfile(userData, 'personal', []))

  assert.deepEqual(
    defaultParts,
    new Set(['persist:default', 'persist:account-d-vault', 'persist:account-d-disk']),
  )
  assert.deepEqual(
    workParts,
    new Set([
      'persist:profile-work',
      'persist:p-work-account-w-vault',
      'persist:p-work-account-w-disk',
    ]),
  )
  assert.deepEqual(
    personalParts,
    new Set(['persist:profile-personal', 'persist:p-personal-account-p-disk']),
  )
  for (const part of defaultParts) {
    assert.equal(workParts.has(part), false)
    assert.equal(personalParts.has(part), false)
  }
  for (const part of workParts) {
    assert.equal(personalParts.has(part), false)
  }
})

void test('atomic v1.0.3 migration preserves exact legacy files, ignores non-profile files/symlinks, and recovers crashes', (t) => {
  // 1. Full v1.0.3 upgrade migration
  const root = mkdtempSync(join(tmpdir(), 'fresta-prof-mig-'))
  const outside = mkdtempSync(join(tmpdir(), 'fresta-prof-outside-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  })

  const legacyPayloads: Record<string, Buffer> = {
    accounts: Buffer.from([0x01, 0x02, 0xff, 0x00, 0x42, 0x7f]),
    'settings.json': Buffer.from(JSON.stringify({ searchEngine: 'brave', adBlock: true })),
    'tabs.json': Buffer.from(JSON.stringify({ tabs: [{ url: 'https://keep.test/' }], active: 0 })),
    'history.json': Buffer.from(JSON.stringify([{ url: 'https://keep.test/', title: 'Keep' }])),
    'bookmarks.json': Buffer.from(JSON.stringify({ items: [] })),
    'downloads.json': Buffer.from(JSON.stringify([])),
    'permissions.json': Buffer.from(JSON.stringify([])),
    'extensions-state.json': Buffer.from(JSON.stringify({ disabledIds: [], unpackedPaths: [] })),
  }
  assert.deepEqual(Object.keys(legacyPayloads).sort(), [...LEGACY_PROFILE_FILES].sort())
  for (const [name, content] of Object.entries(legacyPayloads)) {
    writeFileSync(join(root, name), content)
  }
  // Global/runtime files and caches that must NOT be copied into profiles/default/.
  writeFileSync(join(root, 'app.json'), JSON.stringify({ language: 'pt', updates: 'manual' }))
  writeFileSync(join(root, 'agents.sock'), 'sock-placeholder')
  mkdirSync(join(root, 'Partitions', 'default'), { recursive: true })
  mkdirSync(join(root, 'Cache'), { recursive: true })

  // Plant a stale `.migrating` directory to verify automatic cleanup before migration.
  const staleDir = join(root, 'profiles', 'default.migrating')
  mkdirSync(staleDir, { recursive: true })
  writeFileSync(join(staleDir, 'stale.txt'), 'interrupted')

  const manager = new ProfileManager(root, { now: () => 1000 })
  const defaultDir = manager.dataDirOf(DEFAULT_PROFILE_ID)
  assert.equal(defaultDir, join(root, 'profiles', 'default'))
  assert.equal(existsSync(staleDir), false)
  assert.equal(existsSync(join(defaultDir, MIGRATION_MARKER_NAME)), true)
  assert.equal(existsSync(join(root, PROFILES_FILE_NAME)), true)

  if (process.platform !== 'win32') {
    assert.equal(statSync(join(root, PROFILES_FILE_NAME)).mode & 0o777, 0o600)
    assert.equal(statSync(defaultDir).mode & 0o777, 0o700)
  }

  for (const [name, expected] of Object.entries(legacyPayloads)) {
    const migratedPath = join(defaultDir, name)
    assert.equal(existsSync(migratedPath), true, name)
    assert.deepEqual(readFileSync(migratedPath), expected, name)
    if (process.platform !== 'win32') {
      assert.equal(statSync(migratedPath).mode & 0o777, 0o600, name)
    }
    // Legacy root files remain untouched for safe v1.0.3 rollback.
    assert.deepEqual(readFileSync(join(root, name)), expected, `legacy ${name}`)
  }
  assert.equal(existsSync(join(defaultDir, 'app.json')), false)
  assert.equal(existsSync(join(defaultDir, 'agents.sock')), false)
  assert.equal(existsSync(join(defaultDir, 'Partitions')), false)
  assert.equal(existsSync(join(defaultDir, 'Cache')), false)

  // 2. Symlink at legacy file path is strictly skipped during migration.
  const symRoot = mkdtempSync(join(tmpdir(), 'fresta-prof-sym-'))
  t.after(() => {
    rmSync(symRoot, { recursive: true, force: true })
  })
  const secretFile = join(outside, 'secret.txt')
  writeFileSync(secretFile, 'top-secret')
  if (trySymlinkFile(secretFile, join(symRoot, 'accounts'))) {
    writeFileSync(join(symRoot, 'settings.json'), JSON.stringify({ searchEngine: 'duckduckgo' }))
    const symManager = new ProfileManager(symRoot, { now: () => 2000 })
    assert.equal(existsSync(join(symManager.dataDirOf('default'), 'accounts')), false)
    assert.equal(existsSync(join(symManager.dataDirOf('default'), 'settings.json')), true)
  }

  // 3. Recovery from orphan `profiles/default/.migrated-v1` when `profiles.json` is missing.
  const recoverRoot = mkdtempSync(join(tmpdir(), 'fresta-prof-rec-'))
  t.after(() => {
    rmSync(recoverRoot, { recursive: true, force: true })
  })
  const recoverDefaultDir = join(recoverRoot, 'profiles', 'default')
  mkdirSync(recoverDefaultDir, { recursive: true })
  writeFileSync(join(recoverDefaultDir, MIGRATION_MARKER_NAME), '{"version":1}')
  writeFileSync(join(recoverDefaultDir, 'accounts'), 'already-migrated-v2')
  // Different legacy root file must NOT overwrite already-migrated `profiles/default/accounts`.
  writeFileSync(join(recoverRoot, 'accounts'), 'old-v1-root')
  const recovered = new ProfileManager(recoverRoot, { now: () => 3000 })
  assert.equal(
    readFileSync(join(recovered.dataDirOf('default'), 'accounts'), 'utf8'),
    'already-migrated-v2',
  )
  assert.equal(recovered.list().length, 1)
  assert.equal(recovered.list()[0]?.id, 'default')
  assert.equal(existsSync(join(recoverRoot, PROFILES_FILE_NAME)), true)

  // 4. Fresh install (empty userDataDir) creates `profiles/default` and `profiles.json` cleanly.
  const freshRoot = mkdtempSync(join(tmpdir(), 'fresta-prof-fresh-'))
  t.after(() => {
    rmSync(freshRoot, { recursive: true, force: true })
  })
  const fresh = new ProfileManager(freshRoot, { now: () => 4000 })
  assert.equal(fresh.list().length, 1)
  assert.equal(fresh.list()[0]?.isDefault, true)
  assert.equal(existsSync(join(fresh.dataDirOf('default'), MIGRATION_MARKER_NAME)), true)
})

void test('ProfileManager CRUD validation, pendingDelete next-boot cleanup, EBUSY retry, and tamper defense', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-prof-crud-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  // Validation checks
  assert.equal(isValidProfileId('default'), true)
  assert.equal(isValidProfileId('work-1'), true)
  for (const bad of ['', '../x', 'a/b', 'a\\b', 'Work', '-lead', 'con', 'a'.repeat(33)]) {
    assert.equal(isValidProfileId(bad), false, bad)
  }
  assert.equal(normalizeProfileName('  Work\n\x00\u202eTeam  '), 'Work Team')
  assert.equal(normalizeProfileName('   \x00  '), null)
  assert.equal(isProfileColor('emerald'), true)
  assert.equal(isProfileColor('#FF6B35'), true)
  assert.equal(isProfileColor('neon'), false)
  assert.equal(isDeletablePartitionDir('profile-work', 'work'), true)
  assert.equal(isDeletablePartitionDir('p-work-account-abc', 'work'), true)
  assert.equal(isDeletablePartitionDir('default', 'work'), false)
  assert.equal(isDeletablePartitionDir('account-abc', 'work'), false)
  assert.equal(isDeletablePartitionDir('profile-other', 'work'), false)
  assert.equal(isDeletablePartitionDir('../default', 'work'), false)

  let clock = 10_000
  const manager = new ProfileManager(root, { now: () => ++clock })
  assert.throws(() => manager.dataDirOf('../escape'))
  assert.throws(
    () => manager.queueDelete(DEFAULT_PROFILE_ID, ['default']),
    /Cannot delete the default profile/,
  )

  const work = manager.create({ name: 'Work', color: 'emerald' })
  assert.equal(work.id, 'work')
  assert.equal(work.avatar, undefined)
  const work2 = manager.create({ name: 'Work', color: 'amber' })
  assert.equal(work2.id, 'work-2')
  const defaultNamed = manager.create({ name: 'Default', color: 'sky' })
  assert.notEqual(defaultNamed.id, DEFAULT_PROFILE_ID)

  const updated = manager.update(work.id, { name: 'Engineering', color: 'rose' })
  assert.ok(updated !== null)
  assert.equal(updated.name, 'Engineering')
  assert.equal(updated.color, 'rose')
  assert.equal(updated.avatar, undefined)

  // Prepare on-disk profile + partitions for work, plus protected default/other partitions.
  const workProfileDir = manager.dataDirOf('work')
  const workMainPart = join(root, 'Partitions', 'profile-work')
  const workAccPart = join(root, 'Partitions', 'p-work-account-acc1')
  const defaultPart = join(root, 'Partitions', 'default')
  const defaultAccPart = join(root, 'Partitions', 'account-acc1')
  const work2Part = join(root, 'Partitions', 'profile-work-2')
  for (const dir of [
    workProfileDir,
    workMainPart,
    workAccPart,
    defaultPart,
    defaultAccPart,
    work2Part,
  ]) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'marker'), 'ok')
  }

  // Simulate EBUSY on immediate profiles/work delete and verify pendingDelete[] retention + ID reservation.
  const busyManager = new ProfileManager(root, {
    now: () => ++clock,
    removeDir: () => {
      throw new Error('EBUSY')
    },
  })
  assert.equal(
    busyManager.queueDelete('work', [
      'profile-work',
      'p-work-account-acc1',
      'default',
      'account-acc1',
      '../escape',
      'profile-work-2',
    ]),
    true,
  )
  assert.equal(busyManager.has('work'), false)
  assert.deepEqual(busyManager.pendingDeletes(), [
    { id: 'work', partitionDirs: ['profile-work', 'p-work-account-acc1'] },
  ])
  // Creating a new "Work" while "work" is in pendingDelete[] must not collide with "work".
  const work3 = busyManager.create({ name: 'Work', color: 'violet' })
  assert.equal(work3.id, 'work-3')

  // Tamper profiles.json with malicious pendingDelete entries before next boot.
  const manifestPath = join(root, PROFILES_FILE_NAME)
  const parsedRaw: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
  assert.ok(typeof parsedRaw === 'object' && parsedRaw !== null && 'pendingDelete' in parsedRaw)
  assert.ok(Array.isArray(parsedRaw.pendingDelete))
  parsedRaw.pendingDelete.push(
    { id: 'default', partitionDirs: ['default', 'account-acc1'] },
    { id: '../escape', partitionDirs: ['../escape'] },
    { id: 'work-2', partitionDirs: ['profile-work-2'] }, // active profile must never be deleted
  )
  writeFileSync(manifestPath, JSON.stringify(parsedRaw))

  // Boot 1: simulate EBUSY on `p-work-account-acc1` only — retains only the failed partition.
  const nextBootRetry = new ProfileManager(root, {
    now: () => ++clock,
    removeDir: (targetPath) => {
      if (targetPath.endsWith('p-work-account-acc1')) throw new Error('EBUSY')
      rmSync(targetPath, { recursive: true, force: true })
    },
  })
  assert.equal(existsSync(workProfileDir), false)
  assert.equal(existsSync(workMainPart), false)
  assert.equal(existsSync(workAccPart), true)
  assert.deepEqual(nextBootRetry.pendingDeletes(), [
    { id: 'work', partitionDirs: ['p-work-account-acc1'] },
  ])
  // Protected default and active profile partitions were never touched!
  assert.equal(existsSync(defaultPart), true)
  assert.equal(existsSync(defaultAccPart), true)
  assert.equal(existsSync(work2Part), true)

  // Boot 2: EBUSY clears — finishes deleting `p-work-account-acc1` and empties pendingDelete[].
  const nextBootClean = new ProfileManager(root, { now: () => ++clock })
  assert.equal(existsSync(workAccPart), false)
  assert.deepEqual(nextBootClean.pendingDeletes(), [])

  // Enforces MAX_PROFILES cap (20 total including default).
  while (nextBootClean.list().length < MAX_PROFILES) {
    nextBootClean.create({ name: `P${nextBootClean.list().length}`, color: 'slate' })
  }
  assert.throws(() => nextBootClean.create({ name: 'Overflow', color: 'indigo' }), /Maximum/)
})

void test('AppContext + ProfileContext isolate default and work profiles, vault, permissions, downloads, socket, and clipboard wipe', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-prof-iso-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  const manager = new ProfileManager(root)
  const workRecord = manager.create({ name: 'Work', color: 'emerald' })

  // Plant a foreign `persist:default` download entry inside work's downloads.json: must be sanitized away.
  writeFileSync(
    join(manager.dataDirOf(workRecord.id), 'downloads.json'),
    JSON.stringify([
      {
        id: 1,
        filename: 'cross-profile.pdf',
        url: 'https://files.test/cross-profile.pdf',
        savePath: '',
        state: 'interrupted',
        receivedBytes: 0,
        totalBytes: 100,
        startedAt: 1,
        completedAt: 2,
        mimeType: 'application/pdf',
        origin: 'https://files.test',
        agent: null,
        partition: 'persist:default',
      },
    ]),
  )

  let clipText = ''
  const clipboard = {
    readText: () => Promise.resolve(clipText),
    writeText: (next: string) => {
      clipText = next
      return Promise.resolve()
    },
  }

  const sessionDefault = makeSession(true)
  const sessionWork = makeSession(true)
  const pageDefault = makePage(sessionDefault)
  const pageWork = makePage(sessionWork)

  const makeCtx = (
    id: string,
    pages: FakePage[],
  ): ProfileContext<string, FakePage, { dispose(): void }> =>
    new ProfileContext<string, FakePage, { dispose(): void }>({
      id,
      dataDir: manager.dataDirOf(id),
      cipher,
      clipboard,
      isOwner: () => Promise.resolve(true),
      downloadDeps: {
        agentFolder: () => join(root, 'dl-agent'),
        userDownloadsFolder: () => join(root, 'dl-user'),
        openPath: () => Promise.resolve(''),
        showItemInFolder: () => undefined,
        writeClipboard: () => Promise.resolve(),
      },
      permissionsRuntime: {
        getAllPages: () => pages,
        systemAllows: () => Promise.resolve(true),
      },
    })

  const appCtx = new AppContext<ProfileContext<string, FakePage, { dispose(): void }>>({
    userDataDir: root,
    getLocale: () => 'en-US',
    listenAgents: () => () => undefined,
  })
  t.after(() => {
    appCtx.dispose()
  })

  const defaultCtx = makeCtx(DEFAULT_PROFILE_ID, [pageDefault])
  const workCtx = makeCtx(workRecord.id, [pageWork])
  appCtx.registerProfile(defaultCtx)
  appCtx.registerProfile(workCtx)

  assert.notEqual(defaultCtx.dataDir, workCtx.dataDir)
  assert.equal(defaultCtx.tabServices.profileId, 'default')
  assert.equal(workCtx.tabServices.profileId, 'work')

  // Foreign partition in work's downloads.json was stripped to `null` (cannot request `persist:default`).
  const retriedPartitions: (string | null)[] = []
  assert.equal(
    workCtx.downloads.retry(1, (partition) => {
      retriedPartitions.push(partition)
      return sessionWork
    }),
    true,
  )
  assert.deepEqual(retriedPartitions, [null])

  // Agent socket strictly rejects non-default profile and accepts default.
  const handlers = {
    call: () => Promise.resolve({ content: [] }),
    onArrive: () => undefined,
    onLeave: () => undefined,
  }
  assert.throws(() => appCtx.bindAgentSocket(workCtx, handlers), /default profile/)
  appCtx.bindAgentSocket(defaultCtx, handlers)

  // Vault (`accounts`) files are completely separate on disk and in memory.
  const loginDefault = await defaultCtx.vault.save({
    origin: 'https://app.test',
    name: 'personal',
    username: 'me@app.test',
    kind: 'password',
    password: 'default-secret-pw',
    code: '',
  })
  const loginWork = await workCtx.vault.save({
    origin: 'https://app.test',
    name: 'work',
    username: 'work@app.test',
    kind: 'password',
    password: 'work-secret-pw',
    code: '',
  })
  assert.equal(existsSync(join(defaultCtx.dataDir, 'accounts')), true)
  assert.equal(existsSync(join(workCtx.dataDir, 'accounts')), true)
  assert.deepEqual(
    defaultCtx.vault.list().map((item) => item.id),
    [loginDefault.id],
  )
  assert.deepEqual(
    workCtx.vault.list().map((item) => item.id),
    [loginWork.id],
  )

  // Permissions are strictly isolated per profile.
  defaultCtx.permissions.watch(sessionDefault)
  workCtx.permissions.watch(sessionWork)
  sessionDefault.requestHandler?.(pageDefault, 'notifications', () => undefined, {
    requestingUrl: 'https://notify.test/',
  })
  assert.ok(defaultCtx.permissions.prompt !== null)
  assert.equal(workCtx.permissions.prompt, null)
  await defaultCtx.permissions.answer(defaultCtx.permissions.prompt.id, 'always')
  assert.equal(
    defaultCtx.permissions.handlePagePermission(
      pageDefault,
      'https://notify.test',
      'notifications',
    ),
    'granted',
  )
  assert.equal(
    workCtx.permissions.handlePagePermission(pageWork, 'https://notify.test', 'notifications'),
    'prompt',
  )

  // Copied password wipe works across both profiles AND survives unregistering a deleted profile.
  assert.equal(await defaultCtx.passwords.copy(loginDefault.id, 'win-default'), true)
  assert.equal(await workCtx.passwords.copy(loginWork.id, 'win-work'), true)
  assert.equal(clipText, 'work-secret-pw')
  assert.equal(appCtx.hasCopiedPasswords(), true)
  workCtx.dispose()
  appCtx.unregisterProfile(workRecord.id)
  await appCtx.clearCopiedPasswords()
  assert.equal(clipText, '')
  assert.equal(appCtx.hasCopiedPasswords(), false)
})

void test('ProfileManager.create reserves orphaned profile/partition dirs and fails closed with EEXIST on race', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-prof-orphan-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  let raceDir: string | null = null
  let clock = 20_000
  const manager = new ProfileManager(root, {
    now: () => {
      if (raceDir !== null) {
        mkdirSync(raceDir, { recursive: true })
        writeFileSync(join(raceDir, 'accounts'), 'raced-vault')
        raceDir = null
      }
      return ++clock
    },
  })

  // Plant orphaned on-disk dirs strictly absent from `profiles.json` and `pendingDelete[]`.
  mkdirSync(join(root, 'profiles', 'work'), { recursive: true })
  writeFileSync(join(root, 'profiles', 'work', 'accounts'), 'orphan-work')
  mkdirSync(join(root, 'Partitions', 'profile-work-2'), { recursive: true })
  mkdirSync(join(root, 'Partitions', 'p-work-3-account-acc1'), { recursive: true })

  const created = manager.create({ name: 'Work', color: 'emerald' })
  assert.equal(created.id, 'work-4')
  assert.equal(existsSync(join(manager.dataDirOf('work-4'), 'accounts')), false)
  assert.equal(readFileSync(join(root, 'profiles', 'work', 'accounts'), 'utf8'), 'orphan-work')

  // Simulate TOCTOU race where `profiles/raced` appears after ID selection and before mkdirSync.
  raceDir = join(root, 'profiles', 'raced')
  assert.throws(
    () => manager.create({ name: 'Raced', color: 'amber' }),
    (error: unknown) =>
      typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST',
  )
  assert.equal(manager.has('raced'), false)
  assert.equal(readFileSync(join(root, 'profiles', 'raced', 'accounts'), 'utf8'), 'raced-vault')
})

void test('savedPartitionsForProfile skips leaf symlinks, propagates non-ENOENT errors, and symlinked Partitions keeps pendingDelete queued', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-prof-sympart-'))
  const outside = mkdtempSync(join(tmpdir(), 'fresta-prof-symout-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  })

  const partitionsDir = join(root, 'Partitions')
  const defaultPart = join(partitionsDir, 'default')
  const realWorkAcc = join(partitionsDir, 'p-work-account-real')
  mkdirSync(defaultPart, { recursive: true })
  mkdirSync(realWorkAcc, { recursive: true })
  writeFileSync(join(partitionsDir, 'p-work-account-file'), 'not-a-dir')
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  symlinkSync(defaultPart, join(partitionsDir, 'profile-work'), linkType)
  symlinkSync(defaultPart, join(partitionsDir, 'p-work-account-sym'), linkType)

  const workParts = await savedPartitionsForProfile(root, 'work', ['sym'])
  assert.deepEqual(workParts, ['persist:p-work-account-real'])

  // Pending delete must stay queued when `Partitions` itself is a symlink (never dropped as gone).
  const symRoot = mkdtempSync(join(tmpdir(), 'fresta-prof-symq-'))
  t.after(() => {
    rmSync(symRoot, { recursive: true, force: true })
  })
  const manager = new ProfileManager(symRoot, { now: () => 100 })
  const work = manager.create({ name: 'Work', color: 'sky' })
  assert.equal(manager.queueDelete(work.id, ['profile-work']), true)
  symlinkSync(outside, join(symRoot, 'Partitions'), linkType)
  const rebooted = new ProfileManager(symRoot, { now: () => 200 })
  assert.deepEqual(rebooted.pendingDeletes(), [{ id: 'work', partitionDirs: ['profile-work'] }])

  // Non-ENOENT errors from `lstatOrNull` and `savedPartitionsForProfile` propagate fail-closed.
  assert.equal(lstatOrNull(join(root, 'does-not-exist')), null)
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    const lockedParent = join(root, 'locked-parent')
    mkdirSync(lockedParent, { mode: 0o700 })
    const lockedPartitionsRoot = mkdtempSync(join(tmpdir(), 'fresta-prof-eacces-'))
    const lockedPartitions = join(lockedPartitionsRoot, 'Partitions')
    mkdirSync(lockedPartitions, { mode: 0o700 })
    t.after(() => {
      try {
        chmodSync(lockedParent, 0o700)
      } catch {
        // Ignore cleanup chmod error.
      }
      try {
        chmodSync(lockedPartitions, 0o700)
      } catch {
        // Ignore cleanup chmod error.
      }
      rmSync(lockedPartitionsRoot, { recursive: true, force: true })
    })
    chmodSync(lockedParent, 0o000)
    chmodSync(lockedPartitions, 0o000)
    try {
      assert.throws(
        () => lstatOrNull(join(lockedParent, 'child')),
        (error: unknown) =>
          typeof error === 'object' && error !== null && 'code' in error && error.code === 'EACCES',
      )
      await assert.rejects(
        () => savedPartitionsForProfile(lockedPartitionsRoot, 'work', []),
        (error: unknown) =>
          typeof error === 'object' && error !== null && 'code' in error && error.code === 'EACCES',
      )
    } finally {
      chmodSync(lockedParent, 0o700)
      chmodSync(lockedPartitions, 0o700)
    }
  }
})

void test('corrupt profiles.json backs up, recovers existing non-default profile dirs, and valid boot ignores EBUSY default.migrating', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-prof-corrupt-'))
  const outside = mkdtempSync(join(tmpdir(), 'fresta-prof-corrupt-out-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  })

  const initial = new ProfileManager(root, { now: () => 1000 })
  const work = initial.create({ name: 'Work', color: 'emerald' })
  writeFileSync(join(initial.dataDirOf('default'), 'accounts'), 'default-vault')
  writeFileSync(join(initial.dataDirOf(work.id), 'accounts'), 'work-vault')

  // Plant entries that must be ignored during recovery: symlink, regular file, and invalid name.
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  symlinkSync(outside, join(root, 'profiles', 'evil-link'), linkType)
  writeFileSync(join(root, 'profiles', 'not-a-dir'), 'file')
  mkdirSync(join(root, 'profiles', 'Invalid_Name'), { recursive: true })

  // Corrupt `profiles.json` with invalid JSON.
  const manifestPath = join(root, PROFILES_FILE_NAME)
  const corruptText = '{"version":1,"profiles":['
  writeFileSync(manifestPath, corruptText)

  const recovered = new ProfileManager(root, { now: () => 55_555 })
  const backupPath = `${manifestPath}.corrupt.55555`
  assert.equal(existsSync(backupPath), true)
  assert.equal(readFileSync(backupPath, 'utf8'), corruptText)
  assert.deepEqual(
    recovered.list().map((item) => item.id),
    ['default', 'work'],
  )
  assert.equal(
    readFileSync(join(recovered.dataDirOf('default'), 'accounts'), 'utf8'),
    'default-vault',
  )
  assert.equal(readFileSync(join(recovered.dataDirOf('work'), 'accounts'), 'utf8'), 'work-vault')

  // Also back up and recover when JSON parses but schema is corrupt (`profiles` not an array).
  const badSchemaText = '{"version":1,"profiles":"oops"}'
  writeFileSync(manifestPath, badSchemaText)
  const recoveredSchema = new ProfileManager(root, { now: () => 66_666 })
  assert.equal(readFileSync(`${manifestPath}.corrupt.66666`, 'utf8'), badSchemaText)
  assert.deepEqual(
    recoveredSchema.list().map((item) => item.id),
    ['default', 'work'],
  )

  // Stale `profiles/default.migrating` with EBUSY must not brick startup when `profiles.json` is valid.
  const migratingDir = join(root, 'profiles', 'default.migrating')
  mkdirSync(migratingDir, { recursive: true })
  const busyBoot = new ProfileManager(root, {
    now: () => 77_777,
    removeDir: (targetPath) => {
      if (targetPath === migratingDir) {
        const err: Error & { code?: string } = new Error('EBUSY')
        err.code = 'EBUSY'
        throw err
      }
      rmSync(targetPath, { recursive: true, force: true })
    },
  })
  assert.deepEqual(
    busyBoot.list().map((item) => item.id),
    ['default', 'work'],
  )
})

void test('AppContext retains failed clipboard clear in #drainingProfiles after unregisterProfile and retries on clearCopiedPasswords', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-prof-drain-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  const manager = new ProfileManager(root)
  const work = manager.create({ name: 'Work', color: 'rose' })

  let clipText = ''
  let lockClipboard = false
  const clipboard = {
    readText: () =>
      lockClipboard ? Promise.reject(new Error('clipboard busy')) : Promise.resolve(clipText),
    writeText: (next: string) => {
      if (lockClipboard) return Promise.reject(new Error('clipboard busy'))
      clipText = next
      return Promise.resolve()
    },
  }

  const workCtx = new ProfileContext<string, FakePage, { dispose(): void }>({
    id: work.id,
    dataDir: manager.dataDirOf(work.id),
    cipher,
    clipboard,
    isOwner: () => Promise.resolve(true),
    downloadDeps: {
      agentFolder: () => join(root, 'dl-agent'),
      userDownloadsFolder: () => join(root, 'dl-user'),
      openPath: () => Promise.resolve(''),
      showItemInFolder: () => undefined,
      writeClipboard: () => Promise.resolve(),
    },
    permissionsRuntime: {
      getAllPages: () => [],
      systemAllows: () => Promise.resolve(true),
    },
  })

  const appCtx = new AppContext<ProfileContext<string, FakePage, { dispose(): void }>>({
    userDataDir: root,
    getLocale: () => 'en-US',
    listenAgents: () => () => undefined,
  })
  t.after(() => {
    appCtx.dispose()
  })
  appCtx.registerProfile(workCtx)

  const saved = await workCtx.vault.save({
    origin: 'https://work.test',
    name: 'corp',
    username: 'u@work.test',
    kind: 'password',
    password: 'draining-secret-pw',
    code: '',
  })
  assert.equal(await workCtx.passwords.copy(saved.id, 'win-work'), true)
  assert.equal(clipText, 'draining-secret-pw')

  // Clipboard locks right when `work` is deleted and unregistered; initial wipe fails.
  lockClipboard = true
  workCtx.dispose()
  const initialClear = workCtx.pendingPasswordClear
  appCtx.unregisterProfile(work.id)
  await initialClear?.catch(() => undefined)

  // AppContext MUST still report copied passwords and retry until the clipboard unlocks.
  assert.equal(appCtx.hasCopiedPasswords(), true)
  assert.equal(clipText, 'draining-secret-pw')
  await assert.rejects(() => appCtx.clearCopiedPasswords(), /clipboard busy/)
  assert.equal(appCtx.hasCopiedPasswords(), true)

  // Clipboard unlocks before `will-quit`: retry wipes the secret and releases `#drainingProfiles`.
  lockClipboard = false
  await appCtx.clearCopiedPasswords()
  assert.equal(clipText, '')
  assert.equal(appCtx.hasCopiedPasswords(), false)
})

void test('AppContext app.json legacy settings.json fallback still works after ProfileManager migration', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-prof-legacy-app-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  // v1.0.3 userDataDir with legacy flat settings.json and no app.json or profiles.json.
  writeFileSync(
    join(root, 'settings.json'),
    JSON.stringify({ language: 'pt', updates: 'manual', searchEngine: 'brave' }),
  )

  const manager = new ProfileManager(root, { now: () => 9000 })
  const appCtx = new AppContext({
    userDataDir: root,
    getLocale: () => 'en-US',
    listenAgents: () => () => undefined,
  })
  t.after(() => {
    appCtx.dispose()
  })

  assert.deepEqual(appCtx.settings, {
    language: 'pt',
    updates: 'manual',
    agentAttention: 'alert',
    agentAlertSound: true,
  })
  assert.equal(appCtx.language, 'pt')
  assert.equal(existsSync(join(root, 'app.json')), true)

  const defaultCtx = new ProfileContext({
    id: DEFAULT_PROFILE_ID,
    dataDir: manager.dataDirOf(DEFAULT_PROFILE_ID),
    cipher,
    clipboard: { readText: () => Promise.resolve(''), writeText: () => Promise.resolve() },
    isOwner: () => Promise.resolve(true),
    downloadDeps: {
      agentFolder: () => join(root, 'dl-agent'),
      userDownloadsFolder: () => join(root, 'dl-user'),
      openPath: () => Promise.resolve(''),
      showItemInFolder: () => undefined,
      writeClipboard: () => Promise.resolve(),
    },
    permissionsRuntime: {
      getAllPages: () => [],
      systemAllows: () => Promise.resolve(true),
    },
  })
  t.after(() => {
    defaultCtx.dispose()
  })
  assert.equal(defaultCtx.settings.searchEngine, 'brave')
  assert.deepEqual(defaultCtx.settingsWith(appCtx.settings).language, 'pt')
  assert.deepEqual(defaultCtx.settingsWith(appCtx.settings).updates, 'manual')
})

void test('profileInitials, profilesPopoverBounds, and fresta://profiles settings route work across edge cases', () => {
  assert.equal(profileInitials('Default'), 'D')
  assert.equal(profileInitials('Work Team'), 'WT')
  assert.equal(profileInitials('  ana clara silva  '), 'AC')
  assert.equal(profileInitials('Érico'), 'É')
  assert.equal(profileInitials('E\u0301mile'), 'É')
  assert.equal(profileInitials('e\u0301mile zola'), 'ÉZ')
  assert.equal(profileInitials('🚀'), '🚀')
  assert.equal(profileInitials('🇺🇸 USA'), '🇺🇸')
  assert.equal(profileInitials('👩‍💻 Dev'), '👩‍💻')
  assert.equal(profileInitials('   '), '?')

  assert.equal(VISIBLE_SETTINGS_SECTIONS.includes('profiles'), true)
  assert.equal(settingsSectionOf('fresta://profiles'), 'profiles')
  assert.equal(settingsSectionOf('fresta://settings/profiles'), 'profiles')

  const wide = { width: 1360, height: 880 }
  const anchored = profilesPopoverBounds(wide, 280, { x: 1210, y: 49, width: 30, height: 32 })
  assert.equal(anchored.width, PROFILES_POPOVER_WIDTH)
  assert.equal(anchored.x + anchored.width - PROFILES_POPOVER_GUTTER, 1240)
  assert.equal(anchored.y, 49 + 32 + PROFILES_POPOVER_GAP - PROFILES_POPOVER_TOP_GUTTER)
  assert.ok(anchored.y >= 81)
  assert.equal(anchored.height, 280)

  // Fractional anchor bottom clamps strictly below the dock pill via Math.ceil.
  const fractional = profilesPopoverBounds(wide, 260, { x: 1210, y: 49.5, width: 30, height: 32 })
  assert.ok(fractional.y >= 81.5)

  // Fallback anchor when omitted or non-finite right-aligns to dock inset below toolbar.
  const fallback = profilesPopoverBounds(wide, 300, null)
  assert.equal(
    fallback.x + fallback.width - PROFILES_POPOVER_GUTTER,
    wide.width - PROFILES_POPOVER_DOCK_INSET,
  )
  assert.equal(fallback.y, TOOLBAR_HEIGHT + PROFILES_POPOVER_GAP - PROFILES_POPOVER_TOP_GUTTER)

  // Narrow viewport clamps cleanly within window margins and height.
  const narrow = profilesPopoverBounds({ width: 300, height: 240 }, 500, {
    x: 260,
    y: 49,
    width: 30,
    height: 32,
  })
  assert.equal(narrow.x, PROFILES_POPOVER_EDGE)
  assert.equal(narrow.width, 300 - 2 * PROFILES_POPOVER_EDGE)
  assert.equal(narrow.y + narrow.height, 240)
})

const SAMPLE_PNG_RED_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const SAMPLE_PNG_GREEN_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const SAMPLE_PNG_RED_URL = `data:image/png;base64,${SAMPLE_PNG_RED_BASE64}`
const SAMPLE_PNG_GREEN_URL = `data:image/png;base64,${SAMPLE_PNG_GREEN_BASE64}`

function makePngWithDimensions(basePng: Buffer, width: number, height: number): Buffer {
  const buf = Buffer.from(basePng)
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  return buf
}

function makeVp8LossyWebp(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(22, 4)
  buf.write('WEBP', 8, 'ascii')
  buf.write('VP8 ', 12, 'ascii')
  buf.writeUInt32LE(10, 16)
  buf[20] = 0x00
  buf[21] = 0x00
  buf[22] = 0x00
  buf[23] = 0x9d
  buf[24] = 0x01
  buf[25] = 0x2a
  buf.writeUInt16LE(width & 0x3fff, 26)
  buf.writeUInt16LE(height & 0x3fff, 28)
  return buf
}

function makeVp8LosslessWebp(width: number, height: number): Buffer {
  const buf = Buffer.alloc(25)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(17, 4)
  buf.write('WEBP', 8, 'ascii')
  buf.write('VP8L', 12, 'ascii')
  buf.writeUInt32LE(5, 16)
  buf[20] = 0x2f
  const bits = (((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)) >>> 0
  buf.writeUInt32LE(bits, 21)
  return buf
}

function makeVp8ExtendedWebp(width: number, height: number, subchunk?: Buffer): Buffer {
  const extra = subchunk?.byteLength ?? 0
  const buf = Buffer.alloc(30 + extra)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(22 + extra, 4)
  buf.write('WEBP', 8, 'ascii')
  buf.write('VP8X', 12, 'ascii')
  buf.writeUInt32LE(10, 16)
  buf.writeUIntLE(width - 1, 24, 3)
  buf.writeUIntLE(height - 1, 27, 3)
  if (subchunk !== undefined) {
    subchunk.copy(buf, 30)
  }
  return buf
}

function makeMinimalWebpBuffer(): Buffer {
  return makeVp8LossyWebp(16, 16)
}

void test('custom hex profile colors validate strictly, reject CSS injection, normalize, and persist', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-prof-color-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  // Preset vs custom classification
  assert.equal(isPresetProfileColor('indigo'), true)
  assert.equal(isPresetProfileColor('#ff6b35'), false)
  assert.equal(isCustomProfileColor('#ff6b35'), true)
  assert.equal(isCustomProfileColor('  #FF6B35  '), true)
  assert.equal(isCustomProfileColor('indigo'), false)

  // Valid colors & normalization
  assert.equal(isValidProfileColor('emerald'), true)
  assert.equal(isValidProfileColor('#FF6B35'), true)
  assert.equal(normalizeProfileColor('#FF6B35'), '#ff6b35')
  assert.equal(normalizeProfileColor('  #00AbCd  '), '#00abcd')
  assert.equal(normalizeProfileColor('sky'), 'sky')
  assert.equal(normalizeProfileColor('invalid', '#123456'), '#123456')
  assert.equal(normalizeProfileColor('invalid', '#nothex'), 'indigo')

  // CSS resolution and display labels
  assert.equal(resolveProfileColorCss('emerald'), 'var(--profile-emerald)')
  assert.equal(resolveProfileColorCss('#FF6B35'), '#ff6b35')
  assert.equal(profileColorDisplayLabel('emerald', en.profiles), 'Emerald')
  assert.equal(profileColorDisplayLabel('emerald', en.profiles.colors), 'Emerald')
  assert.equal(profileColorDisplayLabel('#ff6b35', en.profiles), '#FF6B35')

  // Strict rejection of 3-digit hex, alpha hex, named colors, CSS functions, and injection strings
  for (const invalid of [
    '#fff',
    '#12345678',
    '#12345',
    '#gggggg',
    'ff6b35',
    'red',
    'rgb(255, 0, 0)',
    'var(--danger)',
    'red; background:url(javascript:alert(1))',
    '#ff6b35; color: red',
    '',
    null,
    42,
  ]) {
    assert.equal(isCustomProfileColor(invalid), false, String(invalid))
    assert.equal(isValidProfileColor(invalid), false, String(invalid))
    assert.equal(resolveProfileColorCss(invalid), 'var(--profile-indigo)', String(invalid))
  }

  // Persistence and uppercase normalization in ProfileManager
  const manager = new ProfileManager(root, { now: () => 1000 })
  const created = manager.create({ name: 'Design', color: '#FF6B35' })
  assert.equal(created.color, '#ff6b35')

  assert.throws(() => manager.create({ name: 'Bad', color: '#fff' }), /Invalid profile color/)
  assert.throws(
    () => manager.create({ name: 'Bad2', color: 'red; background:url(x)' }),
    /Invalid profile color/,
  )
  assert.throws(() => manager.update(created.id, { color: '#12345678' }), /Invalid profile color/)

  const updated = manager.update(created.id, { color: '#00C2A8' })
  assert.ok(updated !== null)
  assert.equal(updated.color, '#00c2a8')

  // Reloading from disk preserves custom hex and normalizes hand-edited uppercase hex.
  const manifestPath = join(root, PROFILES_FILE_NAME)
  const rawManifest = readFileSync(manifestPath, 'utf8').replace('#00c2a8', '#00C2A8')
  writeFileSync(manifestPath, rawManifest)
  const rebooted = new ProfileManager(root, { now: () => 2000 })
  assert.equal(rebooted.get(created.id)?.color, '#00c2a8')
  assert.equal(readFileSync(manifestPath, 'utf8').includes('#00c2a8'), true)
})

void test('profile avatar validates PNG/WebP magic bytes and size, writes atomically, reloads, removes, and cleans up on delete', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-prof-avatar-'))
  const outside = mkdtempSync(join(tmpdir(), 'fresta-prof-avatar-out-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  })

  const redPng = Buffer.from(SAMPLE_PNG_RED_BASE64, 'base64')
  const greenPng = Buffer.from(SAMPLE_PNG_GREEN_BASE64, 'base64')
  const webpBuf = makeMinimalWebpBuffer()
  const webpUrl = `data:image/webp;base64,${webpBuf.toString('base64')}`

  // Pure buffer and data-URL validation
  assert.equal(isValidPngBuffer(redPng), true)
  assert.equal(isValidPngBuffer(Buffer.from('not-a-png')), false)
  assert.equal(isValidWebpBuffer(webpBuf), true)
  assert.equal(isValidWebpBuffer(redPng), false)
  assert.equal(isSafeProfileAvatarDataUrl(SAMPLE_PNG_RED_URL), true)
  assert.equal(isSafeProfileAvatarDataUrl(webpUrl), true)
  assert.equal(
    isSafeProfileAvatarDataUrl(
      `data:image/svg+xml;base64,${Buffer.from('<svg></svg>').toString('base64')}`,
    ),
    false,
  )

  const decodedPng = decodeProfileAvatarDataUrl(SAMPLE_PNG_RED_URL)
  assert.equal(decodedPng.format, 'png')
  assert.deepEqual(decodedPng.bytes, redPng)
  const decodedWebp = decodeProfileAvatarDataUrl(webpUrl)
  assert.equal(decodedWebp.format, 'webp')
  assert.deepEqual(decodedWebp.bytes, webpBuf)

  // Reject SVG, HTML, plain text, bad magic bytes, zero dimensions, and oversized payloads
  const zeroDimPng = Buffer.from(redPng)
  zeroDimPng.writeUInt32BE(0, 16)
  const oversizedPng = Buffer.concat([redPng, Buffer.alloc(MAX_PROFILE_AVATAR_BYTES)])
  for (const bad of [
    '',
    'hello world',
    '💼',
    '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`,
    `data:text/html;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`,
    `data:image/png;base64,${Buffer.from('plain text masquerading as png').toString('base64')}`,
    `data:image/png;base64,${zeroDimPng.toString('base64')}`,
    `data:image/png;base64,${oversizedPng.toString('base64')}`,
    'https://evil.test/avatar.png',
    123,
  ]) {
    assert.throws(() => decodeProfileAvatarDataUrl(bad), /avatar/i, String(bad).slice(0, 40))
  }

  // Create with valid PNG -> atomic write to profiles/<id>/avatar.png, NOT in profiles.json
  let sanitizedCount = 0
  const manager = new ProfileManager(root, {
    now: () => 5000,
    sanitizeAvatar: (bytes, format) => {
      sanitizedCount++
      if (format === 'webp') return greenPng
      return bytes
    },
  })
  const work = manager.create({ name: 'Work', color: 'emerald', avatar: SAMPLE_PNG_RED_URL })
  assert.equal(sanitizedCount, 1)
  assert.equal(work.avatar, SAMPLE_PNG_RED_URL)
  const avatarPath = join(manager.dataDirOf(work.id), PROFILE_AVATAR_FILE_NAME)
  assert.equal(existsSync(avatarPath), true)
  assert.deepEqual(readFileSync(avatarPath), redPng)
  if (process.platform !== 'win32') {
    assert.equal(statSync(avatarPath).mode & 0o777, 0o600)
  }
  // profiles.json must never embed base64 avatar blobs.
  assert.equal(readFileSync(join(root, PROFILES_FILE_NAME), 'utf8').includes('data:image'), false)

  // Invalid avatar on create fails closed without leaving a directory behind.
  assert.throws(
    () =>
      manager.create({
        name: 'Rejected',
        color: 'rose',
        avatar: `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`,
      }),
    /Invalid profile avatar/,
  )
  assert.equal(manager.has('rejected'), false)
  assert.equal(existsSync(join(root, 'profiles', 'rejected')), false)

  // Rename/recolor with `avatar: undefined` preserves existing avatar.png untouched.
  const renamed = manager.update(work.id, { name: 'Studio', color: '#ff6b35' })
  assert.ok(renamed !== null)
  assert.equal(renamed.name, 'Studio')
  assert.equal(renamed.color, '#ff6b35')
  assert.equal(renamed.avatar, SAMPLE_PNG_RED_URL)
  assert.deepEqual(readFileSync(avatarPath), redPng)

  // Update with WebP goes through sanitizeAvatar -> re-encoded PNG stored on disk.
  const recoloredWithWebp = manager.update(work.id, { avatar: webpUrl })
  assert.ok(recoloredWithWebp !== null)
  assert.equal(sanitizedCount, 2)
  assert.equal(recoloredWithWebp.avatar, SAMPLE_PNG_GREEN_URL)
  assert.deepEqual(readFileSync(avatarPath), greenPng)

  // Reloading across restart caches avatar.png on summary/list/get.
  const rebooted = new ProfileManager(root, { now: () => 6000 })
  assert.equal(rebooted.get(work.id)?.avatar, SAMPLE_PNG_GREEN_URL)
  assert.equal(rebooted.summaryOf(work.id)?.avatar, SAMPLE_PNG_GREEN_URL)
  assert.equal(rebooted.list().find((item) => item.id === work.id)?.avatar, SAMPLE_PNG_GREEN_URL)

  // Corrupt or symlinked avatar.png on disk is safely ignored at startup (no crash).
  const secretPng = join(outside, 'secret.png')
  writeFileSync(secretPng, redPng)
  const defaultAvatarPath = join(rebooted.dataDirOf(DEFAULT_PROFILE_ID), PROFILE_AVATAR_FILE_NAME)
  if (trySymlinkFile(secretPng, defaultAvatarPath)) {
    const afterSymlink = new ProfileManager(root, { now: () => 6500 })
    assert.equal(afterSymlink.get(DEFAULT_PROFILE_ID)?.avatar, undefined)
    assert.throws(
      () => afterSymlink.update(DEFAULT_PROFILE_ID, { avatar: SAMPLE_PNG_RED_URL }),
      /symlink/i,
    )
    rmSync(defaultAvatarPath, { force: true })
  }

  writeFileSync(defaultAvatarPath, 'corrupt-not-png')
  const afterCorrupt = new ProfileManager(root, { now: () => 6600 })
  assert.equal(afterCorrupt.get(DEFAULT_PROFILE_ID)?.avatar, undefined)

  // Removing avatar (`avatar: null`) deletes avatar.png and reverts to initials.
  const cleared = afterCorrupt.update(work.id, { avatar: null })
  assert.ok(cleared !== null)
  assert.equal(cleared.avatar, undefined)
  assert.equal(existsSync(avatarPath), false)
  const afterClearBoot = new ProfileManager(root, { now: () => 7000 })
  assert.equal(afterClearBoot.get(work.id)?.avatar, undefined)

  // Deleting profile removes avatar.png along with profile dir and invalidates cache.
  const withAvatar = afterClearBoot.create({
    name: 'Temp',
    color: 'sky',
    avatar: SAMPLE_PNG_RED_URL,
  })
  const tempAvatarPath = join(afterClearBoot.dataDirOf(withAvatar.id), PROFILE_AVATAR_FILE_NAME)
  assert.equal(existsSync(tempAvatarPath), true)
  assert.equal(afterClearBoot.queueDelete(withAvatar.id, []), true)
  assert.equal(existsSync(tempAvatarPath), false)
  assert.equal(afterClearBoot.get(withAvatar.id), undefined)
})

void test('avatar validator rejects PNG and WebP dimension bombs (>1024px) and oversized sanitized PNG output (>160px)', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-prof-bomb-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  const redPng = Buffer.from(SAMPLE_PNG_RED_BASE64, 'base64')
  const okPng1024 = makePngWithDimensions(
    redPng,
    MAX_AVATAR_INPUT_DIMENSION,
    MAX_AVATAR_INPUT_DIMENSION,
  )
  const bombPngW = makePngWithDimensions(redPng, MAX_AVATAR_INPUT_DIMENSION + 1, 16)
  const bombPngH = makePngWithDimensions(redPng, 16, MAX_AVATAR_INPUT_DIMENSION + 1)
  assert.equal(isValidPngBuffer(okPng1024), true)
  assert.equal(isValidPngBuffer(bombPngW), false)
  assert.equal(isValidPngBuffer(bombPngH), false)
  assert.throws(
    () => decodeProfileAvatarDataUrl(`data:image/png;base64,${bombPngW.toString('base64')}`),
    /Invalid profile avatar/,
  )

  // WebP VP8 (lossy), VP8L (lossless), and VP8X (extended) real dimension validation
  assert.equal(isValidWebpBuffer(makeVp8LossyWebp(160, 160)), true)
  assert.equal(
    isValidWebpBuffer(makeVp8LossyWebp(MAX_AVATAR_INPUT_DIMENSION, MAX_AVATAR_INPUT_DIMENSION)),
    true,
  )
  assert.equal(isValidWebpBuffer(makeVp8LossyWebp(MAX_AVATAR_INPUT_DIMENSION + 1, 16)), false)
  assert.equal(isValidWebpBuffer(makeVp8LossyWebp(0, 16)), false)

  assert.equal(isValidWebpBuffer(makeVp8LosslessWebp(160, 160)), true)
  assert.equal(
    isValidWebpBuffer(makeVp8LosslessWebp(MAX_AVATAR_INPUT_DIMENSION, MAX_AVATAR_INPUT_DIMENSION)),
    true,
  )
  assert.equal(isValidWebpBuffer(makeVp8LosslessWebp(16, MAX_AVATAR_INPUT_DIMENSION + 1)), false)

  assert.equal(isValidWebpBuffer(makeVp8ExtendedWebp(160, 160)), true)
  assert.equal(
    isValidWebpBuffer(makeVp8ExtendedWebp(MAX_AVATAR_INPUT_DIMENSION, MAX_AVATAR_INPUT_DIMENSION)),
    true,
  )
  assert.equal(isValidWebpBuffer(makeVp8ExtendedWebp(MAX_AVATAR_INPUT_DIMENSION + 1, 16)), false)

  // Truncated / malformed WebP header (missing VP8 payload) and disguised VP8X subchunk bomb must fail.
  const truncatedWebp = Buffer.alloc(20)
  truncatedWebp.write('RIFF', 0, 'ascii')
  truncatedWebp.writeUInt32LE(12, 4)
  truncatedWebp.write('WEBP', 8, 'ascii')
  truncatedWebp.write('VP8 ', 12, 'ascii')
  assert.equal(isValidWebpBuffer(truncatedWebp), false)

  const innerBombChunk = makeVp8LossyWebp(2048, 2048).subarray(12)
  assert.equal(isValidWebpBuffer(makeVp8ExtendedWebp(16, 16, innerBombChunk)), false)

  for (const bombWebp of [
    makeVp8LossyWebp(MAX_AVATAR_INPUT_DIMENSION + 1, 16),
    makeVp8LosslessWebp(MAX_AVATAR_INPUT_DIMENSION + 1, 16),
    makeVp8ExtendedWebp(MAX_AVATAR_INPUT_DIMENSION + 1, 16),
  ]) {
    assert.throws(
      () => decodeProfileAvatarDataUrl(`data:image/webp;base64,${bombWebp.toString('base64')}`),
      /Invalid profile avatar/,
    )
  }

  // `#prepareAvatar` also rejects sanitized output PNGs larger than MAX_PROFILE_AVATAR_DIMENSION (160px).
  const oversizedOutputPng = makePngWithDimensions(redPng, 200, 200)
  const manager = new ProfileManager(root, {
    now: () => 8000,
    sanitizeAvatar: () => oversizedOutputPng,
  })
  assert.throws(
    () => manager.create({ name: 'BigOut', color: 'indigo', avatar: SAMPLE_PNG_RED_URL }),
    /Invalid profile avatar/,
  )
  assert.equal(manager.has('bigout'), false)
})

void test('ProfileManager.update commits avatar and profiles.json atomically without partial writes on failure', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-prof-atomic-'))
  const outside = mkdtempSync(join(tmpdir(), 'fresta-prof-atomic-out-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  })

  const redPng = Buffer.from(SAMPLE_PNG_RED_BASE64, 'base64')
  const manager = new ProfileManager(root, { now: () => 9000 })
  const work = manager.create({ name: 'Work', color: 'emerald' })
  const avatarPath = join(manager.dataDirOf(work.id), PROFILE_AVATAR_FILE_NAME)
  const manifestPath = join(root, PROFILES_FILE_NAME)
  const secretPng = join(outside, 'secret.png')
  writeFileSync(secretPng, redPng)

  // 1. Symlink at avatar.png: set & remove both throw and leave profiles.json + memory untouched.
  if (trySymlinkFile(secretPng, avatarPath)) {
    const manifestBeforeSymlink = readFileSync(manifestPath, 'utf8')
    assert.throws(
      () =>
        manager.update(work.id, { name: 'PartialSet', color: 'rose', avatar: SAMPLE_PNG_RED_URL }),
      /symlink/i,
    )
    assert.equal(manager.get(work.id)?.name, 'Work')
    assert.equal(manager.get(work.id)?.color, 'emerald')
    assert.equal(readFileSync(manifestPath, 'utf8'), manifestBeforeSymlink)

    assert.throws(
      () => manager.update(work.id, { name: 'PartialRemove', color: 'amber', avatar: null }),
      /symlink/i,
    )
    assert.equal(manager.get(work.id)?.name, 'Work')
    assert.equal(manager.get(work.id)?.color, 'emerald')
    assert.equal(readFileSync(manifestPath, 'utf8'), manifestBeforeSymlink)
    rmSync(avatarPath, { force: true })
  }

  // 2. Directory at avatar.png: set & remove both throw, leave profiles.json + memory untouched, and leave no .tmp.
  mkdirSync(avatarPath)
  const manifestBeforeDir = readFileSync(manifestPath, 'utf8')
  assert.throws(
    () => manager.update(work.id, { name: 'DirSet', color: 'rose', avatar: SAMPLE_PNG_RED_URL }),
    /not a regular file/i,
  )
  assert.equal(manager.get(work.id)?.name, 'Work')
  assert.equal(manager.get(work.id)?.color, 'emerald')
  assert.equal(readFileSync(manifestPath, 'utf8'), manifestBeforeDir)
  assert.equal(existsSync(`${avatarPath}.tmp`), false)

  assert.throws(
    () => manager.update(work.id, { name: 'DirRemove', color: 'amber', avatar: null }),
    /not a regular file/i,
  )
  assert.equal(manager.get(work.id)?.name, 'Work')
  assert.equal(manager.get(work.id)?.color, 'emerald')
  assert.equal(readFileSync(manifestPath, 'utf8'), manifestBeforeDir)
  rmSync(avatarPath, { recursive: true, force: true })

  // 3. Manifest persist failure after avatar write rolls back newly written avatar.png.
  const manifestTmp = `${manifestPath}.tmp`
  const blockManifestTmp = (): RegExp => {
    if (trySymlinkFile(secretPng, manifestTmp)) return /symlink/i
    mkdirSync(manifestTmp)
    return /EISDIR|EPERM|EACCES/i
  }
  const newPersistErr = blockManifestTmp()
  assert.throws(
    () =>
      manager.update(work.id, { name: 'RollbackNew', color: 'sky', avatar: SAMPLE_PNG_RED_URL }),
    newPersistErr,
  )
  assert.equal(existsSync(avatarPath), false)
  assert.equal(manager.get(work.id)?.name, 'Work')
  assert.equal(manager.get(work.id)?.color, 'emerald')
  assert.equal(manager.get(work.id)?.avatar, undefined)
  rmSync(manifestTmp, { recursive: true, force: true })

  // 4. Manifest persist failure after overwriting or removing an existing avatar restores exact prior bytes.
  assert.ok(manager.update(work.id, { avatar: SAMPLE_PNG_RED_URL }) !== null)
  assert.deepEqual(readFileSync(avatarPath), redPng)

  const replacePersistErr = blockManifestTmp()
  assert.throws(
    () =>
      manager.update(work.id, {
        name: 'RollbackReplace',
        color: 'violet',
        avatar: SAMPLE_PNG_GREEN_URL,
      }),
    replacePersistErr,
  )
  assert.deepEqual(readFileSync(avatarPath), redPng)
  assert.equal(manager.get(work.id)?.name, 'Work')
  assert.equal(manager.get(work.id)?.color, 'emerald')
  assert.equal(manager.get(work.id)?.avatar, SAMPLE_PNG_RED_URL)

  assert.throws(
    () => manager.update(work.id, { name: 'RollbackRemove', color: 'coral', avatar: null }),
    replacePersistErr,
  )
  assert.deepEqual(readFileSync(avatarPath), redPng)
  assert.equal(manager.get(work.id)?.name, 'Work')
  assert.equal(manager.get(work.id)?.color, 'emerald')
  assert.equal(manager.get(work.id)?.avatar, SAMPLE_PNG_RED_URL)
  rmSync(manifestTmp, { recursive: true, force: true })
})
