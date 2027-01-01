import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { History } from '../src/main/history.ts'
import { erasuresOf, LegacyCopies, type LegacyCopiesOptions } from '../src/main/legacy-copies.ts'
import {
  LEGACY_PROFILE_FILES,
  MIGRATION_MARKER_NAME,
  ProfileManager,
} from '../src/main/profiles.ts'
import { Vault, type Cipher } from '../src/main/vault/vault.ts'
import type { BrowserCommand } from '../src/shared/types.ts'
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

const own = (root: string, name: string): string => join(root, 'profiles', 'default', name)

const left = (root: string): string[] =>
  LEGACY_PROFILE_FILES.filter((name) => existsSync(join(root, name)))

/** One start of the browser, up to the point where its stores open. */
function boot(root: string, options: Partial<LegacyCopiesOptions> = {}): LegacyCopies {
  const manager = new ProfileManager(root)
  return new LegacyCopies(root, manager.dataDirOf('default'), {
    migratedNow: manager.migratedNow,
    ...options,
  })
}

/** A whole start, with a vault that loads. */
function start(root: string, options: Partial<LegacyCopiesOptions> = {}): LegacyCopies {
  const copies = boot(root, options)
  copies.sweep()
  copies.sweepAccounts(true)
  return copies
}

/** What the person did since the migration: every file of the profile differs from the old one. */
function use(root: string): void {
  for (const name of LEGACY_PROFILE_FILES) writeFileSync(own(root, name), '[]')
}

const erase = (copies: LegacyCopies, command: BrowserCommand['type'], url?: string): string[] =>
  erasuresOf(command, url).flatMap((erasure) => copies.erase(erasure))

/** The marker of v1.1.0, which did not record what it copied. */
function asFromV110(root: string, migratedAt: number): void {
  writeFileSync(own(root, MIGRATION_MARKER_NAME), JSON.stringify({ version: 1, migratedAt }))
}

void test('the old copies go on the start after the migration, by what was copied', (t) => {
  const root = oldInstall(t)
  put(join(root, 'history.json.tmp'), '["old"]')
  start(root)
  assert.deepEqual(left(root), [...LEGACY_PROFILE_FILES])
  use(root)
  // Written by v1.0.3 after going back to it, with a clock that is behind.
  put(join(root, 'bookmarks.json'), '["newer"]', Date.now() - 24 * HOUR)
  start(root)
  assert.deepEqual(left(root), ['bookmarks.json'])
  assert.equal(existsSync(join(root, 'history.json.tmp')), false)
  assert.equal(existsSync(join(root, 'app.json')), true)
})

void test('a profile file found missing or damaged keeps its old copy for good', (t) => {
  const root = oldInstall(t)
  start(root)
  rmSync(own(root, 'bookmarks.json'))
  writeFileSync(own(root, 'history.json'), '{broken')
  boot(root)
  // The store replaces what it could not read with an emptier, sound file.
  const history = new History(own(root, 'history.json'), () => undefined)
  history.add('https://example.com/', 'Example', null)
  history.dispose()
  writeFileSync(own(root, 'bookmarks.json'), '[]')
  start(root)
  start(root)
  assert.deepEqual(left(root), ['history.json', 'bookmarks.json'])
})

void test('on an install from v1.1.0, what cannot be made again goes only when identical', async (t) => {
  const root = oldInstall(t)
  start(root)
  // The evidence needs a system that tells the time of creation from the time of the last change.
  const folder = join(root, 'profiles', 'default')
  const until = Date.now() + 5000
  while (statSync(folder).birthtimeMs >= statSync(folder).ctimeMs) {
    assert.ok(Date.now() < until, 'no time of creation on this system')
    await new Promise((resolve) => setImmediate(resolve))
    writeFileSync(join(folder, 'touched'), '')
    rmSync(join(folder, 'touched'))
  }
  use(root)
  writeFileSync(own(root, 'accounts'), '["old"]')
  asFromV110(root, statSync(folder).birthtimeMs)
  put(join(root, 'downloads.json'), '["newer"]', Date.now() + HOUR)
  start(root)
  assert.deepEqual(left(root), ['bookmarks.json', 'downloads.json'])
})

void test('a profile folder that was kept, not copied into, leaves the old files alone', (t) => {
  for (const marker of ['current', 'v1.1.0']) {
    const root = oldInstall(t)
    mkdirSync(join(root, 'profiles', 'default'), { recursive: true })
    use(root)
    boot(root)
    // Born long before `migratedAt`, so not by that migration.
    if (marker === 'v1.1.0') asFromV110(root, Date.now() + HOUR)
    start(root)
    assert.deepEqual(left(root), [...LEGACY_PROFILE_FILES], marker)
  }
})

void test('only regular files go', (t) => {
  const root = oldInstall(t)
  const outside = join(root, 'elsewhere')
  writeFileSync(outside, '["old"]')
  start(root)
  rmSync(join(root, 'history.json'))
  const isLinked = trySymlinkFile(outside, join(root, 'history.json'))
  const copies = start(root)
  assert.deepEqual(erase(copies, 'clear-history'), [])
  assert.deepEqual(left(root), isLinked ? ['history.json'] : [])
  assert.equal(readFileSync(outside, 'utf8'), '["old"]')
})

void test('an erase is not dropped before the vault opens, nor when it cannot be read', async (t) => {
  const root = oldInstall(t)
  start(root)
  use(root)
  put(join(root, 'history.json'), '["newer"]')
  const early = boot(root)
  assert.deepEqual(erase(early, 'clear-data'), [])
  assert.equal(existsSync(join(root, 'history.json')), false)
  assert.equal(existsSync(join(root, 'permissions.json')), false)
  assert.equal(existsSync(join(root, 'tabs.json')), false)

  const locked: Cipher = {
    problem: () => Promise.resolve(null),
    encrypt: (text) => Promise.resolve(Buffer.from(text)),
    decrypt: () => Promise.reject(new Error('locked')),
  }
  t.mock.method(console, 'error', () => undefined)
  const vault = new Vault(own(root, 'accounts'), locked)
  await vault.ready
  const copies = boot(root)
  copies.sweep()
  copies.sweepAccounts(vault.isReadable)
  assert.deepEqual(left(root), ['accounts'])
})

void test('erasing history of unknown origin takes the past of the old tabs, not the tabs', (t) => {
  const root = oldInstall(t)
  start(root)
  use(root)
  const page = (url: string) => ({ url, title: url })
  const session = {
    tabs: [{ url: 'https://open.example/', back: [page('https://a/'), page('https://b/')] }],
  }
  put(join(root, 'tabs.json'), JSON.stringify(session))
  put(join(root, 'history.json'), '["newer"]')
  const copies = boot(root)
  const tabs = (): unknown => JSON.parse(readFileSync(join(root, 'tabs.json'), 'utf8'))

  assert.deepEqual(erase(copies, 'remove-visit', 'https://a/'), ['history.json'])
  assert.deepEqual(tabs(), { tabs: [{ ...session.tabs[0], back: [page('https://b/')] }] })
  assert.deepEqual(erase(copies, 'clear-history'), [])
  assert.deepEqual(tabs(), { tabs: [{ ...session.tabs[0], back: [] }] })
  assert.equal(existsSync(join(root, 'history.json')), false)
})

void test('each removal reports its old file when it is not a proven copy', (t) => {
  const reports: [BrowserCommand['type'], string][] = [
    ['remove-login', 'accounts'],
    ['revoke-login', 'accounts'],
    ['remove-download', 'downloads.json'],
    ['clear-downloads', 'downloads.json'],
    ['forget-permission', 'permissions.json'],
    ['remove-bookmark', 'bookmarks.json'],
    ['delete-bookmark-item', 'bookmarks.json'],
    ['toggle-bookmark', 'bookmarks.json'],
  ]
  for (const [command, file] of reports) {
    const root = oldInstall(t)
    start(root)
    use(root)
    put(join(root, file), '["newer"]')
    const copies = boot(root)
    assert.deepEqual(erase(copies, command), [file], command)
    // Once is enough.
    assert.deepEqual(erase(copies, command), [], command)
    assert.equal(existsSync(join(root, file)), true, command)
  }
})

void test('a file that cannot be removed is reported, and goes on a later start', (t) => {
  const root = oldInstall(t)
  start(root)
  use(root)
  t.mock.method(console, 'error', () => undefined)
  const copies = start(root, {
    removeFile: (path) => {
      if (path.endsWith('history.json')) throw Object.assign(new Error(path), { code: 'EBUSY' })
      rmSync(path)
    },
  })
  assert.deepEqual(left(root), ['history.json'])
  assert.deepEqual(erase(copies, 'clear-history'), ['history.json'])
  start(root)
  assert.deepEqual(left(root), [])
})
