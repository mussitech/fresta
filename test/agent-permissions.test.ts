import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Permissions } from '../src/main/permissions.ts'
import { LoginDesk, type FileLevels } from '../src/main/vault/login-desk.ts'
import { Vault, type Cipher } from '../src/main/vault/vault.ts'
import {
  permissionsToUse,
  type AgentPermission,
  type LoginForm,
  type LoginInfo,
  ownerOf,
} from '../src/shared/logins.ts'
import { parseProfileSettings, type AgentAccounts } from '../src/shared/settings.ts'

/** Stands in for the system's keystore. */
const cipher: Cipher = {
  problem: () => Promise.resolve(null),
  encrypt: (text) => Promise.resolve(Buffer.from(Buffer.from(text).map((byte) => byte ^ 0x5a))),
  decrypt: (data) => Promise.resolve(Buffer.from(data.map((byte) => byte ^ 0x5a)).toString()),
}
const site = 'https://shop.test'
const form = {
  origin: site,
  name: 'admin',
  username: 'ana@shop.test',
  kind: 'password' as const,
  password: 'correct horse',
  code: 'gezd gnbv gy3t qojq',
}
const claude = {
  id: 'agent-1',
  client: 'claude-code',
  folder: '~/shop',
  name: 'Claude',
  title: 'Claude',
  connected: true,
}
const codex = {
  id: 'agent-2',
  client: 'codex',
  folder: '~/other',
  name: 'Codex',
  title: 'Codex',
  connected: true,
}
const wanted = { origin: site, name: 'buyer', username: 'b@shop.test' }
const newAccount = { ...form, ...wanted, password: 'made up secret', code: '' }
const NOW = Date.UTC(2027, 0, 1)
/** Long enough for any "just this time" to be over. */
const LATER = 60 * 60_000

interface Setup {
  path: string
  vault: Vault
  desk: LoginDesk
  level: { value: AgentAccounts }
  files: { -readonly [Key in keyof FileLevels]: FileLevels[Key] }
}

function setup(t: TestContext, path?: string): Setup {
  let own = path
  if (own === undefined) {
    const dir = mkdtempSync(join(tmpdir(), 'fresta-perm-'))
    t.after(() => {
      rmSync(dir, { recursive: true, force: true })
    })
    own = join(dir, 'accounts')
  }
  const vault = new Vault(own, cipher)
  const level: Setup['level'] = { value: 'ask' }
  const files: Setup['files'] = { agentUploads: 'ask', agentDownloads: 'any-site' }
  const desk = new LoginDesk(
    vault,
    () => undefined,
    () => undefined,
    () => level.value,
    () => files,
  )
  t.after(() => {
    desk.dispose()
  })
  return { path: own, vault, desk, level, files }
}

/** Answers the question on screen. */
async function answer(desk: LoginDesk, type: 'no' | 'now' | 'always'): Promise<void> {
  const { prompt } = desk
  assert.ok(prompt, 'there is a question')
  await desk.answer(prompt.id, { type })
}

/** Whether a sign-in may start without a question, leaving no question behind. */
async function asks(desk: LoginDesk, agent: typeof claude, login: LoginInfo): Promise<boolean> {
  return (await desk.allow(agent, login, 0)) === 'waiting'
}

function signIn(desk: LoginDesk, agent: typeof claude, login: LoginInfo, isComplete = true): void {
  const end = desk.startSignIn(agent, login)
  assert.ok(end, 'the sign-in may start')
  end(isComplete)
}

const withoutId = ({
  origin,
  action,
  agent,
  account,
  at,
}: AgentPermission): Omit<AgentPermission, 'id'> => ({ origin, action, agent, account, at })

/** The account `create` saved, or null when it may not. */
const created = async (
  desk: LoginDesk,
  agent: typeof claude,
  form: LoginForm,
): Promise<LoginInfo | null> => (await desk.create(agent, form))?.login ?? null

const byName = (vault: Vault, name: string): LoginInfo => {
  const login = vault.list().find((one) => one.name === name)
  assert.ok(login, name)
  return login
}

void test('A1 A5: nothing may start before a yes, and a no gives no sign-in', async (t) => {
  const { vault, desk } = setup(t)
  const login = await vault.save(form)
  assert.equal(await desk.allow(claude, login, 0), 'waiting')
  assert.equal(desk.startSignIn(claude, login), null)
  await answer(desk, 'no')
  assert.equal(await desk.allow(claude, login, 0), 'no')
  assert.equal(desk.startSignIn(claude, login), null)
  // Unanswered is not a yes either, and it can be asked again.
  assert.equal(await desk.allow(codex, login, 0), 'waiting')
  assert.equal(await desk.allow(codex, login, 0), 'waiting')
})

void test('A2: "just this time" is one complete sign-in, retries included', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW })
  const { vault, desk } = setup(t)
  const login = await vault.save(form)
  assert.equal(await desk.allow(claude, login, 0), 'waiting')
  await answer(desk, 'now')
  assert.equal(await desk.allow(claude, login, 0), 'yes')
  assert.ok(await asks(desk, codex, login), 'only the agent that asked')
  await answer(desk, 'no')

  const first = desk.startSignIn(claude, login)
  assert.ok(first)
  assert.equal(desk.startSignIn(claude, login), null, 'not two sign-ins at once')
  first(false)
  assert.equal(await desk.allow(claude, login, 0), 'yes', 'a retry does not ask twice')
  signIn(desk, claude, login)
  assert.equal(desk.startSignIn(claude, login), null)
  assert.ok(await asks(desk, claude, login), 'the next sign-in asks')
})

void test('A2: a "just this time" that never completes runs out', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW })
  const { vault, desk } = setup(t)
  const login = await vault.save(form)
  await desk.allow(claude, login, 0)
  await answer(desk, 'now')
  signIn(desk, claude, login, false)
  t.mock.timers.setTime(NOW + LATER)
  assert.equal(desk.startSignIn(claude, login), null)
  assert.ok(await asks(desk, claude, login))
})

void test('A3 A4 D1: "always" is the site: every agent and project, later accounts too', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW })
  const { vault, desk } = setup(t)
  const login = await vault.save(form)
  await vault.saveSite({ origin: site, group: '', env: '', domains: ['auth.shop.test'] })
  await desk.allow(claude, login, 0)
  await answer(desk, 'always')
  const later = await vault.save({ ...form, name: 'later', username: 'l@shop.test' })
  assert.equal(await desk.allow(codex, later, 0), 'yes')
  signIn(desk, codex, later)
  signIn(desk, codex, later)
  assert.equal(vault.isSiteAllowed('https://auth.shop.test', 'sign-in'), true)
  assert.equal(vault.isSiteAllowed(site, 'create'), false, 'signing in is not creating')
  for (const origin of ['https://other.test', 'https://x.shop.test', 'http://shop.test']) {
    const other = await vault.save({ ...form, origin })
    assert.ok(await asks(desk, claude, other), origin)
    await answer(desk, 'no')
  }
  assert.deepEqual(vault.permissions().map(withoutId), [
    { origin: site, action: 'sign-in', agent: null, account: null, at: NOW },
  ])
})

void test('A6 A7 D3 D4: each level covers what it says, and releases only that', async (t) => {
  const { vault, desk, level } = setup(t)
  const login = await vault.save(form)
  const use = desk.allow(claude, login, 1000)
  const create = desk.allowNew(claude, wanted, 1000)
  const change = desk.allowChange(claude, login, 1000)
  level.value = 'sign-in'
  desk.settle()
  assert.equal(await use, 'yes')
  assert.deepEqual(
    desk.pendingAgentPrompts().length,
    2,
    'creating and changing the password still ask',
  )
  level.value = 'create'
  desk.settle()
  assert.equal(await create, 'yes')
  assert.equal(desk.prompt?.kind, 'change', 'A10: at every level')
  await answer(desk, 'no')
  assert.equal(await change, 'no')
  assert.ok(await created(desk, claude, newAccount))
  level.value = 'ask'
  desk.settle()
  assert.equal(desk.startSignIn(claude, login), null, 'lowering asks at the next use')
  assert.ok(await asks(desk, claude, login))
})

void test('A8: "just this time" creates one account, and that agent signs in to it', async (t) => {
  const { vault, desk } = setup(t)
  assert.equal(await created(desk, claude, newAccount), null, 'not before a yes')
  await desk.allowNew(claude, wanted, 0)
  await answer(desk, 'now')
  const login = await created(desk, claude, newAccount)
  assert.ok(login)
  // The site refuses it: it was not created, so trying again does not ask.
  await desk.settlePassword(claude, login.id, false)
  assert.equal(await desk.allowNew(claude, wanted, 0), 'yes')
  const again = await created(desk, claude, { ...newAccount, id: login.id })
  assert.ok(again)
  const second = { ...newAccount, name: 'second' }
  assert.equal(await created(desk, claude, second), null, 'one account only')
  await desk.settlePassword(claude, again.id, true)
  assert.equal(await desk.allowNew(claude, { ...wanted, name: 'second' }, 0), 'waiting')
  await answer(desk, 'no')
  assert.equal(await desk.allow(claude, again, 0), 'yes')
  assert.ok(await asks(desk, codex, byName(vault, 'buyer')))
})

void test('A8: two accounts at once do not fit in one "just this time"', async (t) => {
  const { vault, desk } = setup(t)
  for (const [agent, names] of [
    [claude, ['buyer', 'second']],
    [codex, ['third', 'third']],
  ] as const) {
    await desk.allowNew(agent, { ...wanted, name: names[0] }, 0)
    await answer(desk, 'now')
    const both = await Promise.all(
      names.map((name) => created(desk, agent, { ...newAccount, name })),
    )
    assert.equal(both[1], null, names.join())
  }
  assert.equal(vault.list().length, 2)
})

void test('A9: the create grant covers every agent, and only the accounts agents created', async (t) => {
  const { vault, desk } = setup(t)
  const own = await vault.save(form)
  await desk.allowNew(claude, wanted, 0)
  await answer(desk, 'always')
  assert.ok(await created(desk, claude, newAccount))
  assert.ok(await created(desk, codex, { ...newAccount, name: 'second' }))
  const theirs = byName(vault, 'buyer')
  assert.equal(await desk.allow(codex, theirs, 0), 'yes')
  assert.equal(await desk.allowChange(codex, theirs, 0), 'yes', 'A11: follows signing in')
  assert.ok(await asks(desk, claude, own), "the person's account still asks")
  assert.equal(await desk.allowNew(claude, { ...wanted, origin: 'https://b.test' }, 0), 'waiting')
  // With the password typed again, or another username, it is the person's.
  await vault.save({ ...newAccount, id: theirs.id, password: '', username: 'mine@shop.test' })
  assert.equal(byName(vault, 'buyer').byAgent, false)
  assert.ok(await asks(desk, codex, byName(vault, 'buyer')))
})

void test('A10 A11: a password change asks for the person, and follows signing in for an agent', async (t) => {
  const { vault, desk, level } = setup(t)
  level.value = 'create'
  const own = await vault.save(form)
  await vault.allowSite(site, 'sign-in')
  assert.equal(await desk.allowChange(claude, own, 0), 'waiting')
  await answer(desk, 'now')
  assert.equal(await desk.allowChange(claude, own, 0), 'yes')
  assert.ok(await desk.change(claude, own.id, 'another secret'))
  assert.equal(await desk.change(claude, own.id, 'a third'), null, 'the first is kept')
  assert.equal(await desk.settlePassword(codex, own.id, false), false, 'not its to say')
  assert.equal(await desk.settlePassword(claude, own.id, true), true)
  assert.equal(await desk.allowChange(claude, own, 0), 'waiting', 'one change')
  await answer(desk, 'no')
  level.value = 'ask'
  // One an agent created follows signing in: without that, it asks on the card for a change.
  const made = await vault.save({ ...newAccount, origin: 'https://other.test' }, true)
  assert.equal(await desk.allowChange(codex, made, 0), 'waiting')
  assert.equal(desk.prompt?.kind, 'change')
})

void test('A12: the account the person saves for an agent, for all agents or this time', async (t) => {
  const { vault, desk } = setup(t)
  const fill = async (name: string, origin: string, allowAgents: boolean): Promise<LoginInfo> => {
    const asked = desk.request(claude, { ...form, origin, name, password: '' }, 1000)
    const { prompt } = desk
    assert.ok(prompt)
    await desk.answer(prompt.id, {
      type: 'fill',
      username: 'u@shop.test',
      password: 'typed',
      allowAgents,
    })
    assert.equal(await asked, 'yes')
    return byName(vault, name)
  }
  const once = await fill('once', 'https://once.test', false)
  assert.ok(await asks(desk, codex, once))
  await answer(desk, 'no')
  signIn(desk, claude, once)
  assert.ok(await asks(desk, claude, once))
  await answer(desk, 'no')

  const all = await fill('all', site, true)
  assert.equal(await desk.allow(codex, all, 0), 'yes')

  // The same choice on the full form, which Settings shows.
  const asked = desk.request(claude, { ...form, origin: 'https://form.test', password: '' }, 1000)
  await answer(desk, 'now')
  await desk.save({ ...form, origin: 'https://form.test' }, false, { windowId: 0 })
  assert.equal(await asked, 'yes')
  const saved = vault.list('https://form.test')[0]
  assert.ok(saved)
  assert.equal(await desk.allow(claude, saved, 0), 'yes')
  assert.equal(vault.isSiteAllowed('https://form.test', 'sign-in'), false)
})

void test('D5: "always" settles the others waiting, "just this time" only its own', async (t) => {
  const { vault, desk } = setup(t)
  const login = await vault.save(form)
  const first = desk.allow(claude, login, 1000)
  const second = desk.allow(codex, login, 0)
  await answer(desk, 'now')
  assert.equal(await first, 'yes')
  assert.equal(await second, 'waiting')
  const third = desk.allow({ ...claude, id: 'agent-3' }, login, 1000)
  await answer(desk, 'always')
  assert.equal(await third, 'yes')
  assert.equal(desk.prompt, null)
})

void test('the password the person types over an agent account makes it theirs', async (t) => {
  const { vault } = setup(t)
  const made = await vault.save({ ...newAccount, origin: 'https://other.test' }, true)
  await vault.setNext(made.id, 'waiting secret')
  await vault.setNext(made.id, 'another secret')
  assert.equal(vault.reveal(made.id).next, 'waiting secret', 'the first is kept')
  await vault.settleNext(made.id, true)
  assert.equal(byName(vault, 'buyer').byAgent, true, 'the agent change stays its account')
  await typeOver(vault, byName(vault, 'buyer'), { password: 'typed by the person' })
  assert.equal(byName(vault, 'buyer').byAgent, false)
})

void test('a question about an account the person removed or changed no longer stands', async (t) => {
  const { vault, desk } = setup(t)
  const login = await vault.save(form)
  const removed = desk.allow(claude, login, 1000)
  await desk.remove(login.id)
  assert.equal(await removed, 'changed')
  assert.equal(desk.prompt, null)
  assert.equal(await desk.allow(claude, login, 0), 'changed')
})

void test('the first answer on a card wins', async (t) => {
  const { vault, desk } = setup(t)
  const login = await vault.save(form)
  const asked = desk.allow(claude, login, 1000)
  const id = desk.prompt?.id ?? 0
  const both = await Promise.all([
    desk.answer(id, { type: 'always' }),
    desk.answer(id, { type: 'no' }),
  ])
  assert.deepEqual(both, [true, false])
  assert.equal(await asked, 'yes')
})

void test('saving again after the permission failed to be written reuses the account', async (t) => {
  const { vault, desk } = setup(t)
  const asked = desk.request(claude, { ...form, password: '' }, 1000)
  const id = desk.prompt?.id ?? 0
  const fill = {
    type: 'fill',
    username: 'u@shop.test',
    password: 'typed',
    allowAgents: true,
  } as const
  const failing = t.mock.method(vault, 'allowSite', () => Promise.reject(new Error('disk full')))
  await assert.rejects(desk.answer(id, fill), /disk full/)
  failing.mock.restore()
  assert.equal(await desk.answer(id, fill), true)
  assert.equal(await asked, 'yes')
  assert.equal(vault.list().length, 1)
})

void test('a site moved to another address keeps its permissions, and they outlast its accounts', async (t) => {
  const { vault, desk } = setup(t)
  const login = await vault.save(form)
  await vault.allowSite(site, 'sign-in')
  await desk.saveSite(vault.siteFor(site), 'https://store.test')
  assert.equal(vault.isSiteAllowed('https://store.test', 'sign-in'), true)
  assert.equal(vault.isSiteAllowed(site, 'sign-in'), false)
  await desk.remove(login.id)
  const [left] = vault.permissions()
  assert.ok(left)
  // Nothing of the site is saved any more, and the person can still take it back.
  await desk.removePermission(left.id)
  assert.deepEqual(vault.permissions(), [])
})

void test('D2: removing a permission works at once and ends what was for now', async (t) => {
  const { vault, desk } = setup(t)
  const login = await vault.save(form)
  await desk.allow(claude, login, 0)
  await answer(desk, 'now')
  await vault.allowSite(site, 'sign-in')
  const [permission] = vault.permissions()
  assert.ok(permission)
  await desk.removePermission(permission.id)
  assert.deepEqual(vault.permissions(), [])
  assert.equal(desk.startSignIn(claude, login), null)
  assert.ok(await asks(desk, claude, login))
})

/** A vault as 1.1.0 wrote it: grants per account, program and folder, with no date. */
async function oldVault(path: string, canAdd: boolean): Promise<void> {
  const label = 'Claude in ~/shop'
  const grant = { client: claude.client, folder: claude.folder, label, ...(canAdd && { canAdd }) }
  const login = { ...form, id: 'old-1', code: '', grants: [grant] }
  writeFileSync(path, await cipher.encrypt(JSON.stringify({ version: 1, logins: [login] })))
}

void test('E2: an old grant keeps covering that account, program and folder only, undated', async (t) => {
  const { path } = setup(t)
  await oldVault(path, false)
  const { vault, desk } = setup(t, path)
  await vault.ready
  const login = byName(vault, 'admin')
  const other = await vault.save({ ...form, name: 'two', username: 't@shop.test' })
  assert.equal(await desk.allow(claude, login, 0), 'yes')
  assert.ok(await asks(desk, { ...claude, folder: '~/else' }, login))
  assert.ok(await asks(desk, { ...claude, client: 'codex' }, login))
  assert.ok(await asks(desk, claude, other))
  assert.equal(await desk.allowNew(claude, wanted, 0), 'waiting')
  assert.deepEqual(vault.permissions().map(withoutId), [
    {
      origin: site,
      action: 'sign-in',
      agent: { name: 'Claude', folder: '~/shop' },
      account: { id: 'old-1', name: 'admin' },
      at: null,
    },
  ])
})

void test('E3: an old create grant keeps covering that program and folder only', async (t) => {
  const { path } = setup(t)
  await oldVault(path, true)
  const { vault, desk } = setup(t, path)
  await vault.ready
  assert.equal(await desk.allowNew(claude, wanted, 0), 'yes')
  assert.equal(await desk.allowNew(codex, wanted, 0), 'waiting')
  const made = await created(desk, claude, newAccount)
  assert.ok(made)
  assert.ok(await asks(desk, codex, made), 'not widened to the site')
  const create = vault.permissions().find(({ action }) => action === 'create')
  assert.ok(create)
  await desk.removePermission(create.id)
  assert.equal(vault.isAllowed('old-1', claude), true, 'signing in stays')
  assert.equal(await desk.allowNew(claude, { ...wanted, name: 'third' }, 0), 'waiting')
})

void test('E5: the vault stays in the shape 1.1.0 reads, with the site grants apart', async (t) => {
  const { path, vault } = setup(t)
  await vault.save(form)
  await vault.allowSite(site, 'sign-in')
  const stored: unknown = JSON.parse(await cipher.decrypt(readFileSync(path)))
  assert.ok(typeof stored === 'object' && stored !== null && 'version' in stored)
  assert.equal(stored.version, 1)
  assert.ok('logins' in stored && Array.isArray(stored.logins))
  // 1.1.0 reads only per-account grants: with none of them, going back asks.
  assert.match(JSON.stringify(stored.logins), /"grants":\[\]/)
})

void test('E1 E5 E6: old, new and damaged levels', () => {
  const level = (agentAccounts: unknown): AgentAccounts =>
    parseProfileSettings({ agentAccounts }).agentAccounts
  assert.equal(level('allow'), 'sign-in')
  assert.equal(level('sign-in'), 'sign-in')
  assert.equal(level('create'), 'create')
  for (const damaged of ['all', '', 7, null, {}]) assert.equal(level(damaged), 'ask')
})

void test('E7: "always" survives a restart, "just this time" does not', async (t) => {
  const { path, vault, desk } = setup(t)
  const login = await vault.save(form)
  const other = await vault.save({ ...form, origin: 'https://b.test' })
  await desk.allow(claude, login, 0)
  await answer(desk, 'always')
  await desk.allow(claude, other, 0)
  await answer(desk, 'now')
  const restarted = setup(t, path)
  await restarted.vault.ready
  assert.equal(await restarted.desk.allow(codex, login, 0), 'yes')
  assert.ok(await asks(restarted.desk, claude, other))
})

void test('A13: a vault that cannot be read signs nobody in and keeps the permissions', async (t) => {
  const { path, vault } = setup(t)
  await vault.save(form)
  await vault.allowSite(site, 'sign-in')
  const before = readFileSync(path)
  const locked = new Vault(path, {
    ...cipher,
    decrypt: () => Promise.reject(new Error('Keychain denied')),
  })
  t.mock.method(console, 'error', () => undefined)
  await locked.ready
  assert.equal(locked.isReadable, false)
  assert.deepEqual(locked.list(), [])
  await assert.rejects(locked.allowSite(site, 'create'))
  assert.deepEqual(readFileSync(path), before)
})

void test('A14: the list of permissions holds no username, password or 2FA key', async (t) => {
  const { vault, desk } = setup(t)
  const own = await vault.save(form)
  await vault.allow(own.id, claude)
  await vault.allowSite(site, 'create')
  await created(desk, claude, newAccount)
  const listed = JSON.stringify(vault.permissions())
  for (const secret of ['correct horse', 'made up secret', 'gezd', 'ana@', 'b@shop']) {
    assert.ok(!listed.includes(secret), secret)
  }
})

void test('the account editor shows what covers that account', async (t) => {
  const { vault } = setup(t)
  const own = await vault.save(form)
  const other = await vault.save({ ...form, name: 'two' })
  await vault.allow(other.id, claude)
  await vault.allowSite(site, 'create')
  // The grant to create is the site's: every account of it shows it, and its own grant only one.
  const shown = (login: LoginInfo): string[] =>
    permissionsToUse(vault.permissions(), login).map(({ action }) => action)
  assert.deepEqual(shown(own), ['create'])
  assert.deepEqual(shown(other), ['create', 'sign-in'])
})

void test('a password the person gives an account an agent made ends the grants on it', async (t) => {
  const { vault, desk } = setup(t)
  const own = await vault.save(form)
  await vault.allow(own.id, claude)
  const takeOver = [
    (id: string) => vault.save({ ...newAccount, id, password: 'typed by the person' }),
    (id: string) => {
      const own = vault.find(id)
      assert.ok(own)
      return typeOver(vault, own, { password: 'typed by the person' })
    },
  ]
  for (const [index, take] of takeOver.entries()) {
    const name = `made-${index}`
    await desk.allowNew(claude, { ...wanted, name }, 0)
    await answer(desk, 'now')
    const made = await created(desk, claude, { ...newAccount, name })
    assert.ok(made)
    assert.equal(vault.isAllowed(made.id, claude), true)
    await take(made.id)
    assert.equal(vault.isAllowed(made.id, claude), false, name)
  }
  await typeOver(vault, own, { password: 'changed by the person' })
  assert.equal(vault.isAllowed(own.id, claude), true, 'always theirs: the grant stays')
})

void test('a "no" to creating holds for that agent and site, whatever name comes next', async (t) => {
  const { desk } = setup(t)
  const first = desk.allowNew(claude, wanted, 1000)
  const second = desk.allowNew(claude, { ...wanted, name: 'second' }, 1000)
  await answer(desk, 'no')
  assert.deepEqual([await first, await second], ['no', 'no'])
  assert.equal(await desk.allowNew(claude, { ...wanted, username: 'c@shop.test' }, 0), 'no')
  assert.equal(await desk.allowNew(codex, wanted, 0), 'waiting')
})

void test('"always" does not reach the accounts of an address a site moves onto', async (t) => {
  const { vault, desk } = setup(t)
  await vault.save({ ...form, name: 'moving' })
  const there = await vault.save({ ...form, origin: 'https://store.test' })
  await vault.allowSite(site, 'sign-in')
  await desk.saveSite(vault.siteFor(site), 'https://store.test')
  assert.ok(await asks(desk, claude, there))
})

void test('a site that could not be moved keeps what waits to be confirmed', async (t) => {
  const { vault, desk } = setup(t)
  await vault.save({ ...form, origin: 'https://store.test' })
  await desk.allowNew(claude, { ...wanted, name: 'admin' }, 0)
  await answer(desk, 'now')
  const made = await created(desk, claude, { ...newAccount, name: 'admin' })
  assert.ok(made)
  await assert.rejects(desk.saveSite(vault.siteFor(site), 'https://store.test'))
  assert.deepEqual(desk.claimOf(claude, made.id), { isOwn: true, isNew: true })
})

void test('an agent that left gets no question, and one already open goes with it', async (t) => {
  const { vault, desk } = setup(t)
  const login = await vault.save(form)
  const leaving = { ...claude }
  const open = desk.allow(leaving, login, 1000)
  leaving.connected = false
  desk.forget(leaving.id)
  assert.equal(await open, 'closed')
  assert.equal(await desk.allow(leaving, login, 0), 'no', 'a call still running')
  assert.equal(await desk.allowNew(leaving, wanted, 0), 'no')
  assert.equal(desk.prompt, null)
})

void test('an old create grant does not follow its account onto a site with accounts', async (t) => {
  const { path } = setup(t)
  await oldVault(path, true)
  const { vault, desk } = setup(t, path)
  await vault.ready
  const there = 'https://store.test'
  await vault.save({ ...form, origin: there, name: 'theirs' })
  await desk.saveSite(vault.siteFor(site), there)
  assert.equal(await desk.allowNew(claude, { ...wanted, origin: there }, 0), 'waiting')
})

void test('an agent that writes while the person does gets nowhere', async (t) => {
  const { vault, desk, level } = setup(t)
  level.value = 'create'
  const made = await created(desk, claude, newAccount)
  assert.ok(made)
  const person = desk.save({ ...newAccount, id: made.id, password: 'of the person' }, false)
  const agent = await created(desk, claude, { ...newAccount, id: made.id })
  await person
  assert.equal(agent, null)
  assert.equal(vault.reveal(made.id).password, 'of the person')
})

/** A new account of the agent, and the card that offers to keep what the person then typed over it. */
async function madeThenTyped(t: TestContext) {
  const tools = setup(t)
  const { vault, desk, level } = tools
  level.value = 'create'
  const claim = await desk.create(claude, newAccount)
  assert.ok(claim)
  desk.offer({ origin: site, username: wanted.username, password: 'of the person' })
  const { prompt } = desk
  assert.equal(prompt?.kind, 'update')
  /** Presses the card as it reads now. */
  const update = (): Promise<boolean> => {
    const shown = desk.prompt
    const isCopy = shown?.kind === 'update' && shown.isCopy === true
    return desk.answer(prompt.id, { type: 'now', isCopy })
  }
  const saved = (): string[] => vault.list().map(({ id }) => vault.reveal(id).password)
  return { ...tools, claim, update, saved }
}

void test('a fill that got nothing leaves the account the person is writing', async (t) => {
  const { desk, claim, update, saved } = await madeThenTyped(t)
  const typed = update()
  await desk.withdraw(claim)
  await typed
  assert.deepEqual(saved(), ['of the person'])
})

void test('what the person typed is not lost to an account being withdrawn', async (t) => {
  const { desk, claim, update, saved } = await madeThenTyped(t)
  const withdrawn = desk.withdraw(claim)
  await update()
  await withdrawn
  assert.deepEqual(saved(), ['of the person'])
})

void test('an account withdrawn before the person answered is saved with what they typed', async (t) => {
  const { vault, desk, claim, update, saved } = await madeThenTyped(t)
  await desk.withdraw(claim)
  assert.equal(vault.find(claim.login.id), undefined)
  await update()
  assert.deepEqual(saved(), ['of the person'])
})

void test('a create grant taken back while the account is written gives no sign-in', async (t) => {
  const { path } = setup(t)
  await oldVault(path, true)
  const { vault, desk } = setup(t, path)
  await vault.ready
  const grant = vault.permissions().find(({ action }) => action === 'create')
  assert.ok(grant)
  const making = desk.create(claude, newAccount)
  await desk.removePermission(grant.id)
  const claim = await making
  assert.ok(claim)
  assert.equal(vault.isAllowed(claim.login.id, claude), false)
})

void test('a change that could not be written leaves the claim as it was', async (t) => {
  const { vault, desk, level } = setup(t)
  level.value = 'create'
  const made = await created(desk, claude, newAccount)
  assert.ok(made)
  t.mock.method(vault, 'setNext', () => Promise.reject(new Error('disk full')))
  await assert.rejects(desk.change(claude, made.id, 'another'), /disk full/)
  assert.deepEqual(desk.claimOf(claude, made.id), { isOwn: true, isNew: true })
})

void test('a refused account whose change the site took is not refused any more', async (t) => {
  const { vault } = setup(t)
  const { id } = await vault.save(newAccount, true)
  await vault.setRefused(id, true)
  await vault.setNext(id, 'another')
  await vault.settleNext(id, true)
  assert.equal(vault.find(id)?.isRefused, false)
})

void test('a file of 1.1.0 says nothing of which accounts are still the agent’s', async (t) => {
  const { path, vault } = setup(t)
  const { id } = await vault.save(newAccount, true)
  await vault.allow(id, claude)
  const text = await cipher.decrypt(readFileSync(path))
  const old = text.replace(',"permissions":[]', '')
  assert.notEqual(old, text)
  writeFileSync(path, await cipher.encrypt(old))
  const restarted = setup(t, path)
  await restarted.vault.ready
  assert.equal(byName(restarted.vault, 'buyer').byAgent, false)
  assert.equal(restarted.vault.isAllowed(id, claude), false, 'given to its creator unasked')
})

void test('a withdrawn password change does not free the "just this time" that created', async (t) => {
  const { desk } = setup(t)
  await desk.allowNew(claude, wanted, 0)
  await answer(desk, 'now')
  const made = await created(desk, claude, newAccount)
  assert.ok(made)
  const change = await desk.change(claude, made.id, 'another secret')
  assert.ok(change)
  await desk.withdraw(change)
  // The account exists: the yes is spent on it, and goes with it.
  await desk.remove(made.id)
  assert.equal(await created(desk, claude, newAccount), null)
})

/** The account and password of each one saved. */
const savedAs = (vault: Vault): string[] =>
  vault.list().map((one) => `${one.name} ${one.username} ${vault.reveal(one.id).password}`)

/** The person types over an account, in its editor. */
const typeOver = (vault: Vault, login: LoginInfo, changes: Partial<LoginForm>) =>
  vault.save({ ...login, password: '', code: '', ...changes })

/**
 * Signs in by hand as the first account, changes something meanwhile, and presses Update. Gives what
 * was saved right after a press that was refused, and null when it was taken.
 */
async function updateAfter(
  desk: LoginDesk,
  vault: Vault,
  meanwhile: () => Promise<unknown>,
): Promise<string[] | null> {
  desk.offer({ origin: site, username: form.username, password: 'typed by hand' })
  const { prompt } = desk
  assert.equal(prompt?.kind, 'update')
  await meanwhile()
  // The press on "Update" that finds another account writes nothing: the card says so, and stays.
  if (await desk.answer(prompt.id, { type: 'now' })) return null
  const held = savedAs(vault)
  const told = desk.prompt
  assert.ok(told?.kind === 'update' && told.isCopy)
  assert.equal(await desk.answer(prompt.id, { type: 'now', isCopy: true }), true)
  return held
}

void test('Update never writes an account that is not the one on the card', async (t) => {
  const { vault, desk } = setup(t)
  const work = await vault.save({ ...form, name: 'Work' })
  await vault.save({ ...form, name: 'Personal', password: 'of home' })
  const held = await updateAfter(desk, vault, () => vault.remove(work.id))
  assert.deepEqual(held, ['Personal ana@shop.test of home'])
  assert.deepEqual(savedAs(vault), [
    'Personal ana@shop.test of home',
    'Work ana@shop.test typed by hand',
  ])
})

void test('Update leaves an account that is no longer what the card showed', async (t) => {
  for (const changes of [
    { username: 'bob@shop.test', password: 'of bob' },
    { name: 'other' },
    { password: 'newer' },
  ]) {
    const { vault, desk } = setup(t)
    const login = await vault.save(form)
    // Still being written at the press: "Update" is refused there too, never turned into a copy.
    let writing: Promise<unknown> = Promise.resolve()
    const held = await updateAfter(desk, vault, () => {
      writing = typeOver(vault, login, changes)
      return Promise.resolve()
    })
    await writing
    const { name, username, password } = { ...form, ...changes }
    assert.deepEqual(held, [`${name} ${username} ${password}`])
    assert.deepEqual(savedAs(vault), [
      `${name} ${username} ${password}`,
      `${name === 'admin' ? 'admin-2' : 'admin'} ana@shop.test typed by hand`,
    ])
  }
})

void test('Update that the account already holds makes no second one', async (t) => {
  const { vault, desk } = setup(t)
  const login = await vault.save(form)
  const held = await updateAfter(desk, vault, () =>
    typeOver(vault, login, { password: 'typed by hand' }),
  )
  assert.equal(held, null)
  assert.deepEqual(savedAs(vault), ['admin ana@shop.test typed by hand'])
  // The card said it saves a new one: it does, though the account is as it was again.
  desk.offer({ origin: site, username: form.username, password: 'typed again' })
  const id = desk.prompt?.id ?? 0
  assert.equal(await desk.answer(id, { type: 'now', isCopy: true }), true)
  assert.deepEqual(savedAs(vault), [
    'admin ana@shop.test typed by hand',
    'admin-2 ana@shop.test typed again',
  ])
})

void test('Save writes over an account only when the username points at one', async (t) => {
  const { vault, desk } = setup(t)
  await vault.save({ ...form, name: 'router', username: '' })
  await vault.save(form)
  const save = async (username: string, name: string, password: string): Promise<void> => {
    desk.offer({ origin: site, username: 'guessed by the page', password })
    const { prompt } = desk
    assert.ok(prompt?.kind === 'save')
    const over = ownerOf(prompt.accounts ?? [], username, name)
    await desk.answer(prompt.id, { type: 'save', username, name, over })
  }
  await save('', '', 'typed')
  await save(form.username, 'second', 'of the second')
  await save(form.username, '', 'which one')
  await save(form.username, 'second', 'for the second')
  assert.deepEqual(savedAs(vault), [
    'router  correct horse',
    'admin ana@shop.test correct horse',
    'shop.test  typed',
    'second ana@shop.test for the second',
    'ana ana@shop.test which one',
  ])
})

void test('a retry does not write over what the person changed meanwhile', async (t) => {
  for (const way of ['card', 'form']) {
    const { vault, desk } = setup(t)
    const asked = desk.request(claude, { ...form, password: '' }, 1000)
    const id = desk.prompt?.id ?? 0
    if (way === 'form') await desk.answer(id, { type: 'now' })
    const attempt = async (password: string): Promise<unknown> =>
      way === 'card'
        ? desk.answer(id, { type: 'fill', username: form.username, password, allowAgents: true })
        : desk.save({ ...form, password }, true, { windowId: 0 })
    const failing = t.mock.method(vault, 'allowSite', () => Promise.reject(new Error('disk full')))
    await assert.rejects(attempt('first try'), /disk full/)
    failing.mock.restore()
    await typeOver(vault, byName(vault, 'admin'), { username: 'bob@shop.test', password: 'of bob' })
    await attempt('second try')
    assert.deepEqual(
      savedAs(vault),
      ['admin bob@shop.test of bob', 'admin-2 ana@shop.test second try'],
      way,
    )
    assert.deepEqual(await asked, { savedAs: 'admin-2' }, way)
  }
})

void test('an account saved under another nickname answers the request, and says so', async (t) => {
  // The second call comes while the card is up, or once the full form is.
  for (const joins of ['card', 'form']) {
    const { vault, desk } = setup(t)
    const request = () => desk.request(claude, { ...form, password: '' }, 1000)
    const first = request()
    const early = joins === 'card' ? request() : null
    await answer(desk, 'now')
    const second = early ?? request()
    await desk.save({ ...form, name: 'boss' }, false, { windowId: 0 })
    assert.deepEqual([await first, await second], [{ savedAs: 'boss' }, { savedAs: 'boss' }], joins)
    assert.equal(vault.list().length, 1)
  }
})

void test('a call that joined a request does not freeze when the account is not found', async (t) => {
  const { vault, desk } = setup(t)
  const first = desk.request(claude, { ...form, password: '' }, 500)
  const second = desk.request(claude, { ...form, password: '' }, 500)
  await answer(desk, 'now')
  // The form wakes those waiting, and the account is not there for them to see.
  t.mock.method(vault, 'list', () => [])
  const started = Date.now()
  await desk.save(form, false, { windowId: 0 })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.ok(Date.now() - started < 400, 'timers still run while they wait')
  assert.deepEqual([await first, await second], ['waiting', 'waiting'])
})

void test('an account the person saved for another site is not a question closed unanswered', async (t) => {
  const { desk } = setup(t)
  const asked = desk.request(claude, { ...form, password: '' }, 1000)
  await answer(desk, 'now')
  await desk.save({ ...form, origin: 'https://other.test' }, false, { windowId: 0 })
  assert.equal(await asked, 'elsewhere')
})

const docs = { origin: 'https://docs.test', paths: ['/a'] }

void test('B1 B3 D3 D4: uploads ask until the level or the site says otherwise', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW })
  const { vault, desk, files } = setup(t)
  await vault.save({ ...form, origin: docs.origin })
  await vault.saveSite({ origin: docs.origin, group: '', env: '', domains: ['https://a.test'] })
  assert.equal(await desk.allowFiles(claude, docs, 0), 'waiting')
  assert.deepEqual(desk.prompt?.kind === 'files' && desk.prompt.paths, ['/a'])
  await answer(desk, 'always')
  assert.equal(await desk.allowFiles(codex, { ...docs, paths: ['/b'] }, 0), 'yes')
  assert.equal(desk.maySend('https://a.test'), false, 'files are for that address only')
  assert.deepEqual(vault.permissions().map(withoutId), [
    { origin: docs.origin, action: 'upload', agent: null, account: null, at: NOW },
  ])

  const other = desk.allowFiles(claude, { ...docs, origin: 'https://b.test' }, 1000)
  files.agentUploads = 'any-site'
  desk.settle()
  assert.equal(await other, 'yes')
  files.agentUploads = 'ask'
  assert.equal(desk.maySend('https://b.test'), false, 'lowering asks at the next use')
  assert.equal(desk.maySend(docs.origin), true, 'the site permission stays')

  const [permission] = vault.permissions()
  assert.ok(permission)
  await desk.removePermission(permission.id)
  assert.equal(desk.maySend(docs.origin), false)
})

void test('B2 D5: "just this time" is one send of those files by that agent', async (t) => {
  const { desk } = setup(t)
  const send = { ...docs, stamps: ['one'] }
  const first = desk.allowFiles(claude, send, 1000)
  const twin = desk.allowFiles(claude, send, 1000)
  const other = desk.allowFiles(codex, send, 0)
  await answer(desk, 'now')
  assert.deepEqual([await first, await twin], ['yes', 'waiting'])
  assert.equal(await other, 'waiting')
  await answer(desk, 'no')
  assert.equal(await desk.allowFiles(claude, send, 0), 'waiting', 'spent')
  // Answered after the call returned: the retry has it, unless the file is another by then.
  await answer(desk, 'now')
  assert.equal(await desk.allowFiles(claude, { ...docs, stamps: ['two'] }, 0), 'waiting')
  assert.equal(await desk.allowFiles(claude, send, 0), 'yes')
})

void test('E4: the upload rules of 1.1.0 move to the record, and stay until they are there', async (t) => {
  const { path, vault } = setup(t)
  const rules = `${path}.rules`
  const rule = { origin: docs.origin, permission: 'files', app: '', answer: 'always' }
  writeFileSync(rules, JSON.stringify([rule]))
  const open = (): Permissions =>
    new Permissions(
      rules,
      () => false,
      () => undefined,
    )
  const before = open()
  assert.deepEqual(before.rules, [], 'not shown in two places')
  before.forgetAll()
  assert.deepEqual(before.uploadSites, [docs.origin], '"Clear data" does not drop them')
  assert.deepEqual(open().uploadSites, [docs.origin], 'nor does what is saved then')

  const broken = new Vault(path, { ...cipher, problem: () => Promise.resolve('No keyring.') })
  await assert.rejects(broken.adoptUploadSites(before.uploadSites), /keyring/)
  assert.equal(broken.isSiteAllowed(docs.origin, 'upload'), false)

  await vault.adoptUploadSites(before.uploadSites)
  // A stop here, before the rules are dropped, moves them again.
  await vault.adoptUploadSites(before.uploadSites)
  before.forgetUploadSites(before.uploadSites)
  assert.deepEqual(open().uploadSites, [])
  const again = new Vault(path, cipher)
  await again.ready
  assert.deepEqual(again.permissions().map(withoutId), [
    { origin: docs.origin, action: 'upload', agent: null, account: null, at: null },
  ])
})

void test('a permission that cannot be saved as removed is still there', (t) => {
  const path = `${setup(t).path}.rules`
  const rule = { origin: docs.origin, permission: 'camera', app: '', answer: 'always' } as const
  writeFileSync(path, JSON.stringify([rule]))
  const permissions = new Permissions(
    path,
    () => false,
    () => undefined,
  )
  // Nothing can be written over a folder.
  rmSync(path)
  mkdirSync(path)
  assert.throws(() => {
    permissions.forget(rule)
  })
  assert.throws(() => {
    permissions.forgetAll()
  })
  assert.deepEqual(permissions.rules, [rule])
})

void test('E6: a file level that is there and unknown asks', () => {
  const read = (value: unknown) => {
    const settings = parseProfileSettings({ agentUploads: value, agentDownloads: value })
    return [settings.agentUploads, settings.agentDownloads]
  }
  assert.deepEqual(read(undefined), ['ask', 'any-site'])
  for (const damaged of ['all', 7, null]) assert.deepEqual(read(damaged), ['ask', 'ask'])
})

const download = { origin: docs.origin, name: 'a.csv', isRetry: false }

void test('C1 C3 C5 D5: one card per site lists the downloads, and answers them', async (t) => {
  const { vault, desk, files } = setup(t)
  files.agentDownloads = 'any-site'
  assert.equal(desk.allowDownload(claude, download), true)
  files.agentDownloads = 'ask'
  const first = desk.allowDownload(claude, download)
  const second = desk.allowDownload(claude, { ...download, name: 'b.csv' })
  const other = desk.allowDownload(codex, download)
  assert.deepEqual(desk.prompt?.kind === 'download' && desk.prompt.names, ['a.csv', 'b.csv'])
  await answer(desk, 'now')
  assert.deepEqual([await first, await second], [true, true])
  const next = desk.allowDownload(claude, download)
  assert.notEqual(next, true, 'just this time')
  assert.equal(desk.pendingAgentPrompts().length, 2)
  await answer(desk, 'always')
  assert.deepEqual([await other, await next], [true, true])
  assert.equal(desk.prompt, null)
  assert.equal(desk.allowDownload(claude, download), true)
  assert.equal(vault.permissions()[0]?.action, 'download')
})

void test('C4: no answer in time, a no, or its tab closed, and it is not downloaded', async (t) => {
  const { desk, files } = setup(t)
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOW })
  files.agentDownloads = 'ask'
  const closed = desk.allowDownload(claude, download, { tabId: 3 })
  desk.dropForTab(3)
  assert.equal(await closed, false)
  const late = desk.allowDownload(claude, download)
  t.mock.timers.tick(LATER)
  assert.equal(await late, false)
  assert.equal(desk.prompt, null)
  const refused = desk.allowDownload(claude, download)
  await answer(desk, 'no')
  assert.equal(await refused, false)
})

void test('C2 C3: each file has the whole time to be answered, and leaves with its tab', async (t) => {
  const { desk, files } = setup(t)
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOW })
  files.agentDownloads = 'ask'
  const almost = 5 * 60_000 - 10_000
  const first = desk.allowDownload(claude, download, { tabId: 3 })
  t.mock.timers.tick(almost)
  const second = desk.allowDownload(claude, { ...download, name: 'b.csv' }, { tabId: 4 })
  t.mock.timers.tick(almost)
  desk.dropForTab(3)
  assert.equal(await first, false)
  assert.deepEqual(desk.prompt?.kind === 'download' && desk.prompt.names, ['b.csv'])
  await answer(desk, 'now')
  assert.equal(await second, true)
})

void test('S6: a card takes ten files, and a yes that crosses a new one is for those shown', async (t) => {
  const { desk, files } = setup(t)
  files.agentDownloads = 'ask'
  const first = desk.allowDownload(claude, download)
  const seen = desk.prompt?.id ?? 0
  const late = desk.allowDownload(claude, { ...download, name: 'late.csv' })
  assert.equal(await desk.answer(seen, { type: 'now' }), true)
  assert.equal(await first, true)
  assert.deepEqual(desk.prompt?.kind === 'download' && desk.prompt.names, ['late.csv'])
  const more = Array.from({ length: 8 }, () => desk.allowDownload(claude, download))
  const over = desk.allowDownload(claude, download)
  assert.notEqual(over, true)
  assert.equal(await over, 'too-many')
  await answer(desk, 'no')
  assert.deepEqual([...new Set(await Promise.all([late, ...more]))], [false])
})

/** Removes the first permission listed that `pick` takes, and says what still allows it. */
async function removed(
  { vault, desk }: Setup,
  pick: (permission: AgentPermission) => boolean,
): Promise<unknown> {
  const permission = vault.permissions().find(pick)
  assert.ok(permission)
  return desk.removePermission(permission.id)
}

const isSite = (action: string) => (permission: AgentPermission) =>
  permission.action === action && permission.agent === null

void test('a removal says what else still allows it', async (t) => {
  const one = setup(t)
  const login = await one.vault.save(form)
  await one.vault.allowSite(site, 'sign-in')
  assert.equal(await removed(one, isSite('sign-in')), 'no')
  assert.ok(await asks(one.desk, claude, login))

  await one.vault.allowSite(site, 'sign-in')
  await one.vault.allow(login.id, claude)
  assert.equal(await removed(one, isSite('sign-in')), 'part')
  await one.vault.allowSite(site, 'sign-in')
  assert.equal(await removed(one, ({ agent }) => agent !== null), 'permission')

  one.level.value = 'sign-in'
  await one.vault.allowSite(site, 'sign-in')
  assert.equal(await removed(one, isSite('sign-in')), 'choice')
})

void test('creating accounts on a site also covers signing in to the ones agents made', async (t) => {
  const one = setup(t)
  const made = await one.vault.save(form, true)
  await one.vault.allow(made.id, claude)
  await one.vault.allowSite(site, 'create')
  assert.equal(await removed(one, ({ agent }) => agent !== null), 'permission')
  await one.vault.allowSite(site, 'sign-in')
  assert.equal(await removed(one, isSite('sign-in')), 'part')
})

void test('removing an old sign-in keeps its creating, and names program and folder apart', async (t) => {
  const { path } = setup(t)
  const folder = '~/work in progress/shop'
  const grant = { client: claude.client, folder, label: `Claude in ${folder}`, canAdd: true }
  const login = { ...form, id: 'old-1', code: '', grants: [grant] }
  writeFileSync(path, await cipher.encrypt(JSON.stringify({ version: 1, logins: [login] })))
  const one = setup(t, path)
  await one.vault.ready
  assert.deepEqual(one.vault.permissions()[0]?.agent, { name: 'Claude', folder })
  assert.equal(await removed(one, ({ action }) => action === 'sign-in'), 'no')
  const again = setup(t, path)
  await again.vault.ready
  assert.equal(again.vault.isAllowed('old-1', { ...claude, folder }), false)
  assert.equal(again.vault.mayAdd(site, { ...claude, folder }), true)
  assert.equal(await removed(again, ({ action }) => action === 'create'), 'no')
  assert.deepEqual(again.vault.permissions(), [])
})

void test('two programs and folders that read alike are two permissions, each removable', async (t) => {
  const { path, vault } = setup(t)
  const { id } = await vault.save(form)
  await vault.allow(id, { client: 'one', name: 'a', folder: 'b in c' })
  await vault.allow(id, { client: 'two', name: 'a in b', folder: 'c' })
  // Ids are not kept in the file: what is saved is read again, and removed by the id of now.
  const again = setup(t, path)
  await again.vault.ready
  const given = again.vault.permissions()
  assert.equal(given.length, 2)
  await again.desk.removePermission(given[0]?.id ?? '')
  assert.deepEqual(again.vault.permissions(), given.slice(1))
})
