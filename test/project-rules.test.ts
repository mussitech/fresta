import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { PROFILE_KEY_FILE_NAME } from '../src/main/profile-key.ts'
import { RULES_FILE_NAME, RULES_MARKER_NAME } from '../src/main/profile-rules.ts'
import { ProjectRules } from '../src/main/project-rules.ts'
import type { AgentAccess, ProjectChange } from '../src/shared/project-rules.ts'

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
  const access = new Map<string, AgentAccess>([
    ['default', { ...ASKS, agentAccounts: 'sign-in' }],
    ['acme', ASKS],
    ['studio', ASKS],
  ])
  const service = new ProjectRules({
    userDataDir: data,
    profiles: () => profiles,
    dataDirOf: profileDir,
    isDeleting: (id) => closed.has(id),
    downloadFolders: () => [],
    accessOf: (id) => access.get(id) ?? null,
    setAccess: (id, next) => void access.set(id, next),
    onChange: () => undefined,
  })
  const states = (): Record<string, string> =>
    Object.fromEntries(service.list().rules.map((rule) => [rule.folder, rule.state]))
  return { root, data, dir, profiles, profileDir, closed, access, service, states }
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
  saved(service.add([one], 'acme', false))
  const first = keyOf('acme')
  saved(service.add([two], 'acme', false))
  assert.equal(keyOf('acme'), first)

  // A new profile under the same id gets none of the old one's rules.
  rmSync(profileDir('acme'), { recursive: true })
  mkdirSync(profileDir('acme'))
  saved(service.add([two], 'acme', false))
  assert.notEqual(keyOf('acme'), first)
  assert.deepEqual(states(), { [one]: 'profile-gone', [two]: 'ok' })

  writeFileSync(join(profileDir('studio'), PROFILE_KEY_FILE_NAME), keyOf('acme'))
  assert.equal(states()[two], 'profile-gone')
  writeFileSync(join(profileDir('studio'), PROFILE_KEY_FILE_NAME), 'not a key')
  assert.deepEqual(service.add([one], 'studio', false), {
    ok: false,
    error: 'profile-unavailable',
    folder: null,
  })
  assert.equal(keyOf(profiles[2] ?? ''), 'not a key')
})

void test('each rule is listed in the state the screen draws', (t) => {
  const { root, data, dir, closed, profileDir, service, states } = workspace(t)
  const [fine, gone, moved, lost, shut] = ['fine', 'gone', 'moved', 'lost', 'shut'].map((name) =>
    dir(name),
  )
  assert.ok(fine && gone && moved && lost && shut)
  saved(service.add([fine, gone, moved], 'acme', false))
  saved(service.add([lost], 'studio', false))
  saved(service.add([shut], 'default', false))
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
  saved(service.useNewPlace(moved, elsewhere))
  assert.equal(states()[elsewhere], 'ok')

  writeFileSync(join(data, RULES_FILE_NAME), '{')
  assert.equal(service.list().file, 'damaged')
})

void test('several folders take one answer or none, and a removed one says what it follows', (t) => {
  const { root, data, dir, service } = workspace(t)
  const studio = dir('studio')
  const lab = dir('studio', 'lab')
  const refused = service.add([studio, homedir()], 'acme', true)
  assert.deepEqual(refused, { ok: false, error: 'too-wide', folder: homedir() })
  const missing = service.add([studio, join(root, 'nothing')], 'acme', true)
  assert.equal(missing.ok ? null : missing.error, 'folder-gone')
  assert.ok(!existsSync(join(data, RULES_MARKER_NAME)))

  assert.equal(saved(service.add([studio, lab], 'acme', true)).list.rules.length, 2)
  assert.equal(saved(service.remove(lab)).follows, studio)
  assert.equal(saved(service.remove(studio)).follows, null)
  assert.equal(service.list().file, 'ok')
})

void test('a save that fails changes nothing and says so', (t) => {
  const { data, dir, service } = workspace(t)
  const one = dir('one')
  // A folder where the temporary file goes: the write cannot happen, on any system.
  const block = dir('data', `${RULES_FILE_NAME}.tmp`)
  assert.deepEqual(service.add([one], 'acme', false), {
    ok: false,
    error: 'not-saved',
    folder: null,
  })
  assert.equal(service.list().file, 'none')
  assert.ok(!existsSync(join(data, RULES_MARKER_NAME)))
  rmSync(block, { recursive: true })
  saved(service.add([one], 'acme', false))
  assert.equal(service.version, 1)
})

void test('deleting a profile sets its rules to ask first, and stops when that fails', (t) => {
  const { data, dir, service, states } = workspace(t)
  const one = dir('one')
  saved(service.add([one], 'acme', false))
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
  assert.ok(!readFileSync(join(data, RULES_FILE_NAME), 'utf8').includes('-4'))
})

void test("a first rule offers Default's access, which is copied once and on request", (t) => {
  const { dir, access, service } = workspace(t)
  const first = saved(service.add([dir('one')], 'acme', false))
  assert.equal(first.offer?.defaults.agentAccounts, 'sign-in')
  assert.deepEqual(access.get('acme'), ASKS)
  assert.equal(saved(service.add([dir('two')], 'acme', false)).offer, null)
  assert.ok(service.copyAccess('acme'))
  assert.deepEqual(access.get('acme'), access.get('default'))
  assert.equal(service.access('acme'), null)
})
