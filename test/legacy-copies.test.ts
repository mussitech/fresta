import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { LegacyCopies } from '../src/main/legacy-copies.ts'
import {
  LEGACY_PROFILE_FILES,
  MIGRATION_MARKER_NAME,
  ProfileManager,
} from '../src/main/profiles.ts'
import { Vault, type Cipher } from '../src/main/vault/vault.ts'
import { trySymlinkFile } from './symlink.ts'

const HOUR = 60 * 60_000

const put = (path: string, content: string, at = Date.now() - HOUR): void => {
  writeFileSync(path, content)
  utimesSync(path, new Date(at), new Date(at))
}

/** A v1.0.3 user data folder, with every legacy file. */
function oldInstall(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'fresta-legacy-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })
  for (const name of LEGACY_PROFILE_FILES) put(join(root, name), '["old"]')
  put(join(root, 'app.json'), '{}')
  return root
}

const left = (root: string): string[] =>
  LEGACY_PROFILE_FILES.filter((name) => existsSync(join(root, name)))

/** One start of the browser: what index.ts does with the default profile. */
function start(root: string, removeFile?: (path: string) => void): LegacyCopies {
  const manager = new ProfileManager(root)
  const copies = new LegacyCopies(root, manager.dataDirOf('default'), {
    migratedNow: manager.migratedNow,
    ...(removeFile && { removeFile }),
  })
  copies.open(true)
  return copies
}

/** What the person did since the migration: every file of the profile differs from the old one. */
function use(root: string): void {
  for (const name of LEGACY_PROFILE_FILES) {
    writeFileSync(join(root, 'profiles', 'default', name), '[]')
  }
}

void test('old copies go on the start after the migration, and sooner only when erased', (t) => {
  const root = oldInstall(t)
  const first = start(root)
  assert.deepEqual(left(root), [...LEGACY_PROFILE_FILES])
  use(root)
  first.erase(['history.json'])
  assert.equal(existsSync(join(root, 'history.json')), false)
  assert.equal(left(root).length, LEGACY_PROFILE_FILES.length - 1)
  start(root)
  assert.deepEqual(left(root), [])
  assert.equal(existsSync(join(root, 'app.json')), true)
})

void test('an install already on 1.1.0, whose marker does not list what it copied, is cleaned', (t) => {
  const root = oldInstall(t)
  const migratedAt = Date.now()
  start(root)
  use(root)
  writeFileSync(
    join(root, 'profiles', 'default', MIGRATION_MARKER_NAME),
    JSON.stringify({ version: 1, migratedAt }),
  )
  start(root)
  assert.deepEqual(left(root), [])
})

void test('a profile folder that was kept, not copied into, leaves the old files alone', async (t) => {
  for (const marker of ['current', 'v1.1.0']) {
    const root = oldInstall(t)
    const kept = join(root, 'profiles', 'default')
    mkdirSync(kept, { recursive: true })
    for (const name of LEGACY_PROFILE_FILES) writeFileSync(join(kept, name), '[]')
    // The folder is older than the start that finds it.
    await new Promise((resolve) => setTimeout(resolve, 300))
    const migratedAt = Date.now()
    start(root)
    if (marker === 'v1.1.0') {
      writeFileSync(join(kept, MIGRATION_MARKER_NAME), JSON.stringify({ version: 1, migratedAt }))
    }
    start(root)
    assert.deepEqual(left(root), [...LEGACY_PROFILE_FILES], marker)
  }
})

void test('a file stays when it may be the only copy', (t) => {
  const root = oldInstall(t)
  const outside = join(root, 'elsewhere')
  writeFileSync(outside, '["old"]')
  start(root)
  use(root)
  // Written by v1.0.3 after a downgrade.
  put(join(root, 'history.json'), '["newer"]', Date.now() + HOUR)
  // The profile has no counterpart, or a damaged one.
  rmSync(join(root, 'profiles', 'default', 'bookmarks.json'))
  writeFileSync(join(root, 'profiles', 'default', 'downloads.json'), '{broken')
  // Not a regular file.
  rmSync(join(root, 'permissions.json'))
  const isLinked = trySymlinkFile(outside, join(root, 'permissions.json'))
  // The only place left for `language` and `updates`.
  rmSync(join(root, 'app.json'))
  start(root)
  assert.deepEqual(left(root), [
    'settings.json',
    'history.json',
    'bookmarks.json',
    'downloads.json',
    ...(isLinked ? ['permissions.json'] : []),
  ])
  assert.equal(existsSync(outside), true)
})

void test('nothing goes while the vault cannot be read', async (t) => {
  const root = oldInstall(t)
  start(root)
  use(root)
  const locked: Cipher = {
    problem: () => Promise.resolve(null),
    encrypt: (text) => Promise.resolve(Buffer.from(text)),
    decrypt: () => Promise.reject(new Error('locked')),
  }
  t.mock.method(console, 'error', () => undefined)
  const vault = new Vault(join(root, 'profiles', 'default', 'accounts'), locked)
  await vault.ready
  const copies = new LegacyCopies(root, join(root, 'profiles', 'default'), { migratedNow: false })
  copies.open(vault.isReadable)
  copies.erase(LEGACY_PROFILE_FILES)
  assert.deepEqual(left(root), [...LEGACY_PROFILE_FILES])
})

void test('a file that cannot be removed does not stop the start, and goes on the next', (t) => {
  const root = oldInstall(t)
  start(root)
  use(root)
  const logged = t.mock.method(console, 'error', () => undefined)
  start(root, (path) => {
    if (path.endsWith('accounts')) throw Object.assign(new Error(path), { code: 'EBUSY' })
    rmSync(path)
  })
  assert.deepEqual(left(root), ['accounts'])
  assert.deepEqual(logged.mock.calls[0]?.arguments, [
    'Could not remove the old copy of "accounts" (EBUSY)',
  ])
  start(root)
  assert.deepEqual(left(root), [])
})
