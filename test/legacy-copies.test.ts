import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { History } from '../src/main/history.ts'
import {
  clearBrowsingData,
  erasuresOf,
  KEPT_COPIES_NAME,
  LegacyCopies,
  removeLogin,
  type LegacyCopiesOptions,
} from '../src/main/legacy-copies.ts'
import {
  LEGACY_PROFILE_FILES,
  MIGRATION_MARKER_NAME,
  ProfileManager,
} from '../src/main/profiles.ts'
import { Vault, type Cipher } from '../src/main/vault/vault.ts'
import type { BrowserCommand } from '../src/shared/types.ts'
import { trySymlinkFile } from './symlink.ts'

/** Content of the shape that the store of each file takes, told apart by `mark`. */
function content(name: string, mark: string): string {
  if (name === 'tabs.json') {
    const tab = { url: `https://${mark}.example/`, back: [{ url: 'https://past.example/' }] }
    return JSON.stringify({ tabs: [tab] })
  }
  const isRecord = name === 'settings.json' || name === 'extensions-state.json'
  return JSON.stringify(isRecord ? { mark } : [mark])
}

/** A v1.0.3 user data folder, with every legacy file. */
function oldInstall(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'fresta-legacy-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })
  for (const name of LEGACY_PROFILE_FILES) writeFileSync(join(root, name), content(name, 'old'))
  writeFileSync(join(root, 'app.json'), '{}')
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
  for (const name of LEGACY_PROFILE_FILES) writeFileSync(own(root, name), content(name, 'used'))
}

const erase = (copies: LegacyCopies, command: BrowserCommand['type'], url?: string): string[] =>
  erasuresOf(command, url).flatMap((erasure) => copies.erase(erasure))

void test('the old copies go on the start after the migration, by what was copied', (t) => {
  const root = oldInstall(t)
  writeFileSync(join(root, 'history.json.tmp'), content('history.json', 'old'))
  start(root)
  assert.deepEqual(left(root), [...LEGACY_PROFILE_FILES])
  use(root)
  // Written by v1.0.3 after going back to it.
  writeFileSync(join(root, 'bookmarks.json'), '["newer"]')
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

void test('on an install from v1.1.0, only an identical file goes', (t) => {
  const root = oldInstall(t)
  start(root)
  use(root)
  writeFileSync(own(root, 'accounts'), content('accounts', 'old'))
  // v1.1.0 did not record what it copied. No date stands in for that record.
  const migratedAt = statSync(join(root, 'profiles', 'default')).birthtimeMs
  writeFileSync(own(root, MIGRATION_MARKER_NAME), JSON.stringify({ version: 1, migratedAt }))
  start(root)
  assert.deepEqual(
    left(root),
    LEGACY_PROFILE_FILES.filter((name) => name !== 'accounts'),
  )
})

void test('a profile file of a shape its store does not take keeps the old copy', (t) => {
  const root = oldInstall(t)
  start(root)
  for (const name of LEGACY_PROFILE_FILES) {
    const isRecord = name === 'settings.json' || name === 'extensions-state.json'
    writeFileSync(own(root, name), isRecord ? '[]' : '{}')
  }
  boot(root)
  use(root)
  start(root)
  // The vault says that of the accounts.
  assert.deepEqual(
    left(root),
    LEGACY_PROFILE_FILES.filter((name) => name !== 'accounts'),
  )
})

void test('a copy to keep that cannot be written down is still kept on later starts', (t) => {
  const root = oldInstall(t)
  start(root)
  rmSync(own(root, 'history.json'))
  // The list is written through this name.
  const inTheWay = own(root, `${KEPT_COPIES_NAME}.tmp`)
  mkdirSync(inTheWay)
  t.mock.method(console, 'error', () => undefined)
  boot(root)
  writeFileSync(own(root, 'history.json'), '[]')
  rmSync(inTheWay, { recursive: true })
  start(root)
  assert.equal(existsSync(join(root, 'history.json')), true)
})

void test('only regular files go', (t) => {
  const root = oldInstall(t)
  const outside = join(root, 'elsewhere')
  writeFileSync(outside, '["old"]')
  start(root)
  rmSync(join(root, 'history.json'))
  const isLinked = trySymlinkFile(outside, join(root, 'history.json'))
  const copies = start(root)
  assert.deepEqual(erase(copies, 'clear-history'), isLinked ? ['history.json'] : [])
  assert.deepEqual(left(root), isLinked ? ['history.json'] : [])
  assert.equal(readFileSync(outside, 'utf8'), '["old"]')
})

void test('an erase is not dropped before the vault opens, nor when it cannot be read', async (t) => {
  const root = oldInstall(t)
  start(root)
  use(root)
  writeFileSync(join(root, 'history.json'), '["newer"]')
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

void test('erasing history takes the past of unproven tabs, and names them while one holds it', (t) => {
  const page = (url: string) => ({ url, title: url })
  const tab = { url: 'https://open.example/', back: [page('https://a/'), page('https://b/')] }
  for (const command of ['clear-history', 'clear-data'] as const) {
    const root = oldInstall(t)
    start(root)
    use(root)
    writeFileSync(join(root, 'tabs.json'), JSON.stringify({ tabs: [tab] }))
    writeFileSync(join(root, 'history.json'), '["newer"]')
    const copies = boot(root)
    const tabs = (): unknown => JSON.parse(readFileSync(join(root, 'tabs.json'), 'utf8'))

    assert.deepEqual(erase(copies, 'remove-visit', 'https://a/'), ['history.json'], command)
    assert.deepEqual(tabs(), { tabs: [{ ...tab, back: [page('https://b/')] }] })
    // The page that is open stays, and once told is enough.
    assert.deepEqual(erase(copies, 'remove-visit', tab.url), ['tabs.json'], command)
    assert.deepEqual(erase(copies, 'remove-visit', tab.url), [], command)
    assert.deepEqual(erase(copies, command), ['tabs.json'], command)
    assert.deepEqual(tabs(), { tabs: [{ ...tab, back: [] }] })
    assert.equal(existsSync(join(root, 'history.json')), false)
  }
})

void test('each removal reports its old file when it is not a proven copy', (t) => {
  const reports: [BrowserCommand['type'], string][] = [
    ['remove-login', 'accounts'],
    ['remove-agent-permission', 'accounts'],
    ['clear-set-aside-passwords', 'accounts'],
    ['remove-download', 'downloads.json'],
    ['clear-downloads', 'downloads.json'],
    ['forget-permission', 'permissions.json'],
    ['remove-bookmark', 'bookmarks.json'],
    ['delete-bookmark-item', 'bookmarks.json'],
    ['toggle-bookmark', 'bookmarks.json'],
    ['remove-extension', 'extensions-state.json'],
    ['remove-ad-block-allow', 'settings.json'],
    ['toggle-ad-block-site', 'settings.json'],
  ]
  for (const [command, file] of reports) {
    const root = oldInstall(t)
    start(root)
    use(root)
    writeFileSync(join(root, file), content(file, 'newer'))
    const copies = boot(root)
    assert.deepEqual(erase(copies, command), [file], command)
    // Once is enough.
    assert.deepEqual(erase(copies, command), [], command)
    // Unless the person was not shown it.
    copies.untell([file])
    assert.deepEqual(erase(copies, command), [file], command)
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
      if (/(history|tabs)\.json$/.test(path))
        throw Object.assign(new Error(path), { code: 'EBUSY' })
      rmSync(path)
    },
  })
  assert.deepEqual(left(root), ['tabs.json', 'history.json'])
  // Neither is rewritten: as they are, they are still known to be copies.
  assert.deepEqual(erase(copies, 'clear-history'), ['history.json', 'tabs.json'])
  start(root)
  assert.deepEqual(left(root), [])
})

void test('removing an account removes it from the vault, then names its old copy', async (t) => {
  const root = oldInstall(t)
  start(root)
  const copies = boot(root)
  const done: string[] = []
  const vault = {
    remove: async (id: string): Promise<void> => {
      await Promise.resolve()
      done.push(`removed ${id}`)
    },
  }
  writeFileSync(join(root, 'accounts'), 'newer')
  await removeLogin(vault, 'id', (command) => {
    done.push(...erase(copies, command))
  })
  assert.deepEqual(done, ['removed id', 'accounts'])
})

void test('cleared data is gone before the site data is, and so is what came meanwhile', async (t) => {
  const path = join(oldInstall(t), 'history.json')
  const history = new History(path, () => undefined)
  const visit = (): void => {
    history.add('https://seen.example/', 'Seen', null)
    history.save()
  }
  const onDisk = (): unknown => JSON.parse(readFileSync(path, 'utf8'))
  let finish = (): void => undefined
  visit()
  const clearing = clearBrowsingData(
    [
      () => {
        history.clear()
      },
    ],
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  // A quit now leaves this.
  assert.deepEqual(onDisk(), [])
  visit()
  finish()
  await clearing
  assert.deepEqual(onDisk(), [])
})

void test('tabs that cannot be read stay, and a visit is found whatever follows its #', (t) => {
  const root = oldInstall(t)
  start(root)
  use(root)
  const path = join(root, 'tabs.json')
  const tab = { url: 'https://open.example/#one' }
  const back = [{ url: 'https://past.example/#one' }]
  writeFileSync(path, JSON.stringify({ tabs: [{ ...tab, back }] }))
  t.mock.method(console, 'error', () => undefined)
  const locked = boot(root, {
    readText: () => {
      throw Object.assign(new Error('locked'), { code: 'EACCES' })
    },
  })
  assert.deepEqual(erase(locked, 'clear-history'), ['tabs.json'])
  assert.equal(existsSync(path), true)
  const visit = erase(boot(root), 'remove-visit', 'https://open.example/#two')
  assert.equal(visit.includes('tabs.json'), true)
  erase(boot(root), 'remove-visit', 'https://past.example/#two')
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { tabs: [{ ...tab, back: [] }] })
  writeFileSync(path, '{broken')
  assert.deepEqual(erase(boot(root), 'clear-history'), [])
  assert.equal(existsSync(path), false)
})
