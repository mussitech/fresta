import assert from 'node:assert/strict'
import fs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { PROFILE_KEY_FILE_NAME } from '../src/main/profile-key.ts'
import {
  readProfileRules,
  RULES_FILE_NAME,
  RULES_MARKER_NAME,
  writeProfileRules,
} from '../src/main/profile-rules.ts'
import { ProjectRules } from '../src/main/project-rules.ts'
import { shortFolder } from '../src/main/short-folder.ts'
import type { AgentAccess, ProjectChange, ReplacedRule } from '../src/shared/project-rules.ts'

const ASKS: AgentAccess = { agentAccounts: 'ask', agentUploads: 'ask', agentDownloads: 'ask' }

function workspace(t: TestContext) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'fresta-projects-')))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })
  const dir = (...parts: string[]): string => {
    const path = join(root, ...parts)
    mkdirSync(path, { recursive: true })
    return path
  }
  const data = dir('data')
  const profiles = ['default', 'acme', 'studio']
  for (const id of profiles) dir('data', 'profiles', id)
  const profileDir = (id: string): string => join(data, 'profiles', id)
  const closed = new Set<string>()
  const settingsOf = (id: string): string => join(profileDir(id), 'settings.json')
  const setAccess = (id: string, access: AgentAccess): void => {
    writeFileSync(settingsOf(id), JSON.stringify(access))
  }
  const accessOf = (id: string): unknown => JSON.parse(readFileSync(settingsOf(id), 'utf8'))
  setAccess('default', { ...ASKS, agentAccounts: 'sign-in' })
  setAccess('acme', ASKS)
  setAccess('studio', ASKS)
  const downloads: string[] = []
  const service = new ProjectRules({
    userDataDir: data,
    profiles: () => profiles,
    dataDirOf: profileDir,
    isDeleting: (id) => closed.has(id),
    downloadFolders: () => downloads,
    openAccessOf: () => null,
    setAccess,
    onSave: () => undefined,
    onChange: () => undefined,
  })
  const states = (): Record<string, string> =>
    Object.fromEntries(service.list().rules.map((rule) => [rule.folder, rule.state]))
  return {
    ...{ root, data, dir, profiles, profileDir, closed, downloads, service, states },
    ...{ settingsOf, setAccess, accessOf },
  }
}

const saved = (change: ProjectChange): Extract<ProjectChange, { ok: true }> => {
  assert.ok(change.ok, JSON.stringify(change))
  return change
}

void test('a profile key is made once and never used again; a copied or broken one is no profile', (t) => {
  const { dir, profiles, profileDir, service, states } = workspace(t)
  const one = dir('one')
  const two = dir('two')
  const keyOf = (id: string): string =>
    readFileSync(join(profileDir(id), PROFILE_KEY_FILE_NAME), 'utf8')
  assert.equal(service.list().file, 'none')
  assert.ok(!existsSync(join(profileDir('acme'), PROFILE_KEY_FILE_NAME)))
  saved(service.add([one], 'acme', false, []))
  const first = keyOf('acme')
  saved(service.add([two], 'acme', false, []))
  assert.equal(keyOf('acme'), first)

  // A new profile under the same id gets none of the old one's rules.
  rmSync(profileDir('acme'), { recursive: true })
  mkdirSync(profileDir('acme'))
  saved(service.add([two], 'acme', false, [{ folder: two, profile: null, inside: false }]))
  assert.notEqual(keyOf('acme'), first)
  assert.deepEqual(states(), { [one]: 'profile-gone', [two]: 'ok' })

  writeFileSync(join(profileDir('studio'), PROFILE_KEY_FILE_NAME), keyOf('acme'))
  assert.equal(states()[two], 'profile-gone')
  writeFileSync(join(profileDir('studio'), PROFILE_KEY_FILE_NAME), 'not a key')
  assert.deepEqual(
    service.add([one], 'studio', false, [{ folder: one, profile: null, inside: false }]),
    {
      ok: false,
      error: 'profile-unavailable',
      folder: null,
    },
  )
  assert.equal(keyOf(profiles[2] ?? ''), 'not a key')
})

void test('each rule is listed in the state the screen draws', (t) => {
  const { root, data, dir, closed, profileDir, service, states } = workspace(t)
  const [fine, gone, moved, lost, shut] = ['fine', 'gone', 'moved', 'lost', 'shut'].map((name) =>
    dir(name),
  )
  assert.ok(fine && gone && moved && lost && shut)
  saved(service.add([fine, gone, moved], 'acme', false, []))
  saved(service.add([lost], 'studio', false, []))
  saved(service.add([shut], 'default', false, []))
  rmSync(gone, { recursive: true })
  const elsewhere = join(root, 'elsewhere')
  renameSync(moved, elsewhere)
  symlinkSync(elsewhere, moved, 'junction')
  rmSync(profileDir('studio'), { recursive: true })
  closed.add('default')
  assert.deepEqual(states(), {
    [fine]: 'ok',
    [gone]: 'folder-gone',
    [moved]: 'moved',
    [lost]: 'profile-gone',
    [shut]: 'profile-unavailable',
  })
  assert.equal(service.list().rules.find((rule) => rule.folder === moved)?.leads, elsewhere)
  saved(service.useNewPlace(moved, elsewhere, []))
  assert.equal(states()[elsewhere], 'ok')

  writeFileSync(join(data, RULES_FILE_NAME), '{')
  assert.equal(service.list().file, 'damaged')
})

void test('several folders take one answer or none, and a removed one says what it follows', (t) => {
  const { root, data, dir, service } = workspace(t)
  const studio = dir('studio')
  const lab = dir('studio', 'lab')
  const refused = service.add([studio, homedir()], 'acme', true, [])
  assert.deepEqual(refused, { ok: false, error: 'too-wide', folder: homedir() })
  const missing = service.add([studio, join(root, 'nothing')], 'acme', true, [])
  assert.equal(missing.ok ? null : missing.error, 'folder-gone')
  assert.ok(!existsSync(join(data, RULES_MARKER_NAME)))

  assert.equal(saved(service.add([studio, lab], 'acme', true, [])).list.rules.length, 2)
  assert.equal(saved(service.remove(lab)).follows, studio)
  assert.equal(saved(service.remove(studio)).follows, null)
  assert.equal(service.list().file, 'ok')
})

void test('a save that fails changes nothing and says so', (t) => {
  const { data, dir, service } = workspace(t)
  const one = dir('one')
  // A folder where the temporary file goes: the write cannot happen, on any system.
  const block = dir('data', `${RULES_FILE_NAME}.tmp`)
  assert.deepEqual(service.add([one], 'acme', false, []), {
    ok: false,
    error: 'not-saved',
    folder: null,
  })
  assert.equal(service.list().file, 'none')
  assert.ok(!existsSync(join(data, RULES_MARKER_NAME)))
  rmSync(block, { recursive: true })
  saved(service.add([one], 'acme', false, []))
  assert.equal(service.version, 1)
})

void test('deleting a profile sets its rules to ask first, and stops when that fails', (t) => {
  const { data, dir, service, states } = workspace(t)
  const one = dir('one')
  saved(service.add([one], 'acme', false, []))
  saved(service.setNoProject('acme'))
  const block = dir('data', `${RULES_FILE_NAME}.tmp`)
  assert.throws(() => {
    service.releaseProfile('acme')
  })
  assert.equal(states()[one], 'ok')
  rmSync(block, { recursive: true })
  service.releaseProfile('acme')
  assert.equal(states()[one], 'profile-gone')
  assert.deepEqual(service.list().noProject, { profile: null, state: 'ask' })
  assert.deepEqual(JSON.parse(readFileSync(join(data, RULES_FILE_NAME), 'utf8')), {
    version: 1,
    noProject: null,
    rules: [{ folder: one, profile: null, inside: false }],
  })
})

void test("a first rule offers Default's access, which is copied once and on request", (t) => {
  const { dir, settingsOf, setAccess, accessOf, service } = workspace(t)
  const first = saved(service.add([dir('one')], 'acme', false, []))
  const seen = first.offer
  assert.ok(seen !== null && seen !== 'unreadable')
  assert.equal(seen.defaults.agentAccounts, 'sign-in')
  assert.deepEqual(accessOf('acme'), ASKS)
  assert.equal(saved(service.add([dir('two')], 'acme', false, [])).offer, null)
  // Default's access grows after the person saw it.
  setAccess('default', { ...ASKS, agentAccounts: 'create' })
  const changed = service.copyAccess('acme', seen.current, seen.defaults)
  assert.ok(changed.result === 'changed')
  assert.deepEqual(accessOf('acme'), ASKS)
  const { current, defaults } = changed.comparison
  assert.equal(service.copyAccess('acme', current, defaults).result, 'copied')
  assert.deepEqual(accessOf('acme'), accessOf('default'))
  assert.equal(service.copyAccess('acme', current, defaults).result, 'same')
  assert.equal(service.access('acme'), null)

  // Settings that are there and cannot be read are never taken for the built-in levels.
  setAccess('acme', ASKS)
  for (const id of ['acme', 'default']) {
    const kept = readFileSync(settingsOf(id), 'utf8')
    writeFileSync(settingsOf(id), '{')
    assert.equal(service.access('acme'), 'unreadable')
    assert.deepEqual(service.copyAccess('acme', current, defaults), { result: 'unreadable' })
    assert.equal(readFileSync(settingsOf(id), 'utf8'), '{')
    writeFileSync(settingsOf(id), kept)
  }
})

/** The disk refuses to open one file, as an antivirus or a lack of handles does for a moment. */
function holdFile(t: TestContext, name: string): () => void {
  const open = fs.openSync
  const held = t.mock.method(fs, 'openSync', (...args: Parameters<typeof open>) => {
    if (String(args[0]).endsWith(name)) throw Object.assign(new Error('held'), { code: 'EBUSY' })
    return open(...args)
  })
  syncBuiltinESMExports()
  const release = (): void => {
    held.mock.restore()
    syncBuiltinESMExports()
  }
  // Also when the test fails: the ones after it must read their files.
  t.after(release)
  return release
}

void test('a list that cannot be read is never replaced, and a damaged one only when asked', (t) => {
  const { data, dir, service } = workspace(t)
  const one = dir('one')
  const two = dir('two')
  const file = join(data, RULES_FILE_NAME)
  saved(service.add([one], 'acme', false, []))
  const before = readFileSync(file, 'utf8')

  const release = holdFile(t, RULES_FILE_NAME)
  const refused = service.add([two], 'acme', false, [], true)
  assert.equal(refused.ok ? null : refused.error, 'not-saved')
  assert.equal(service.list().file, 'unreadable')
  assert.throws(() => {
    service.releaseProfile('acme')
  })
  release()
  assert.equal(readFileSync(file, 'utf8'), before)

  writeFileSync(file, '{')
  const damaged = service.add([two], 'acme', false, [])
  assert.equal(damaged.ok ? null : damaged.error, 'list-damaged')
  assert.equal(readFileSync(file, 'utf8'), '{')
  saved(service.add([two], 'acme', false, [], true))
  const aside = readdirSync(data).find((name) => name.startsWith(`${RULES_FILE_NAME}.corrupt.`))
  assert.ok(aside)
  assert.equal(readFileSync(join(data, aside), 'utf8'), '{')
})

void test('a rule shows as fine only when routing follows it, and a double one can be resolved', (t) => {
  const { root, data, dir, downloads, service, states } = workspace(t)
  const old = dir('old')
  const next = join(root, 'next')
  const wide = dir('wide')
  saved(service.add([old], 'acme', false, []))
  renameSync(old, next)
  symlinkSync(next, old, 'junction')
  const rules = [
    { folder: old, profile: 'gone', inside: false },
    { folder: next, profile: 'gone', inside: false },
  ]
  // Two rules on one folder: one was set, then the other moved onto it.
  const stored = readProfileRules(data)
  assert.ok(stored.state === 'ok')
  const [first] = stored.rules.rules
  assert.ok(first)
  const doubled = {
    ...stored.rules,
    rules: rules.map((rule) => ({ ...rule, profile: first.profile })),
  }
  writeProfileRules(data, doubled)
  assert.deepEqual(states(), { [old]: 'moved', [next]: 'doubled' })
  // Only rules that the request names are replaced, each as the person saw it.
  const seen = (folder: string): ReplacedRule => ({ folder, profile: 'acme', inside: false })
  const unseen = service.useNewPlace(old, next, [])
  assert.deepEqual(unseen, {
    ok: false,
    error: 'replaces-differ',
    folder: null,
    replaces: [{ folder: next, short: shortFolder(next), profile: 'acme', inside: false }],
  })
  const another = service.add([next], 'acme', false, [seen(old), { ...seen(next), profile: null }])
  assert.equal(another.ok ? null : another.error, 'replaces-differ')
  assert.deepEqual(states(), { [old]: 'moved', [next]: 'doubled' })
  saved(service.useNewPlace(old, next, [seen(next)]))
  assert.deepEqual(states(), { [next]: 'ok' })
  writeProfileRules(data, doubled)
  saved(service.add([next], 'acme', false, [seen(old), seen(next)]))
  assert.deepEqual(states(), { [next]: 'ok' })

  saved(service.add([wide], 'acme', true, []))
  downloads.push(join(wide, 'downloads'))
  assert.equal(states()[wide], 'too-wide')
  // On Windows the top of a drive is a folder like any other.
  if (process.platform !== 'win32') {
    writeProfileRules(data, { ...doubled, rules: [{ ...first, folder: '/' }] })
    assert.deepEqual(states(), { '/': 'no-project' })
  }
})

void test('a deleted profile leaves no rule that could turn to another one, readable or not', (t) => {
  const { dir, profileDir, service, states } = workspace(t)
  const one = dir('one')
  const two = dir('two')
  saved(service.add([one], 'acme', false, []))
  saved(service.add([two], 'studio', false, []))
  const key = readFileSync(join(profileDir('acme'), PROFILE_KEY_FILE_NAME), 'utf8')

  const release = holdFile(t, join('studio', PROFILE_KEY_FILE_NAME))
  assert.equal(service.profileOf(key), null)
  assert.deepEqual(states(), { [one]: 'profile-unavailable', [two]: 'profile-unavailable' })
  assert.deepEqual(service.list().unreadableProfiles, ['studio'])
  service.releaseProfile('studio')
  release()
  // The key that cannot be read may be a copy of any: no rule is kept.
  assert.deepEqual(states(), { [one]: 'profile-gone', [two]: 'profile-gone' })
  saved(service.add([one], 'acme', false, [{ folder: one, profile: null, inside: false }]))

  // A copy keeps the same key: both ask, and deleting either does not hand the rule to the other.
  writeFileSync(join(profileDir('studio'), PROFILE_KEY_FILE_NAME), key)
  service.releaseProfile('studio')
  rmSync(profileDir('studio'), { recursive: true })
  assert.equal(states()[one], 'profile-gone')
})
