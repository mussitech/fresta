import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { codeAt, parseCodeKey } from '../src/main/vault/one-time-code.ts'
import { LoginDesk } from '../src/main/vault/login-desk.ts'
import { Vault, type Cipher } from '../src/main/vault/vault.ts'
import { siteOf, type LoginPrompt } from '../src/shared/logins.ts'

/** Stands in for the system's keystore: reversible, and nothing readable on disk. */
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
  code: '',
}
const agent = { id: 'agent-1', client: 'claude-code', folder: '~/shop', name: 'Claude' }
const deskOf = (vault: Vault, allowsAll = () => false): LoginDesk =>
  new LoginDesk(
    vault,
    () => undefined,
    () => undefined,
    allowsAll,
  )
const promptOf = (desk: LoginDesk): LoginPrompt | null => desk.prompt
const newPath = (): string => join(mkdtempSync(join(tmpdir(), 'vault-')), 'vault')

void test('2FA codes are the ones of RFC 6238', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ' // the RFC's own example, gitleaks:allow
  const key = parseCodeKey(`otpauth://totp/Shop:ana?secret=${secret}&digits=8`)
  assert.ok(key)
  assert.equal(codeAt(key, 59_000), '94287082')
  assert.equal(codeAt(key, 1_111_111_109_000), '07081804')
  assert.equal(codeAt(key, 20_000_000_000_000), '65353130')
  assert.equal(parseCodeKey('gezd gnbv gy3t qojq')?.digits, 6)
  assert.equal(parseCodeKey('123456'), null)
})

void test('sites are told apart by their whole origin', () => {
  assert.equal(siteOf('shop.test/login'), site)
  assert.equal(siteOf('localhost:3000'), 'http://localhost:3000')
  assert.equal(siteOf('javascript:alert(1)'), null)
  assert.equal(siteOf(''), null)
})

void test('accounts survive a restart, encrypted, and are listed without secrets', async () => {
  const path = newPath()
  await new Vault(path, cipher).save(form)
  assert.ok(!readFileSync(path).includes('correct horse'))
  assert.ok(!readFileSync(path).includes('ana@'))
  const again = new Vault(path, cipher)
  await again.ready
  assert.ok(!JSON.stringify(again.list()).includes('correct horse'))
  const [login] = again.list(site)
  assert.ok(login)
  assert.equal(again.reveal(login.id).password, 'correct horse')
  assert.deepEqual(again.list('https://shop.test.evil'), [])
})

void test('editing keeps the secrets left empty, and a nickname is never taken twice', async () => {
  const vault = new Vault(newPath(), cipher)
  const { id } = await vault.save(form)
  await assert.rejects(vault.save({ ...form, name: form.name.toUpperCase() }), /already/)
  await vault.save({ ...form, id, name: 'renamed', password: '', code: '' })
  assert.deepEqual(
    vault.list().map((login) => login.name),
    ['renamed'],
  )
  assert.equal(vault.reveal(id).password, form.password)
  await assert.rejects(vault.save({ ...form, id, origin: 'https://other.test' }), /no longer/)
})

void test('a file that cannot be read is never replaced', async () => {
  const path = newPath()
  writeFileSync(path, 'damaged')
  const vault = new Vault(path, cipher)
  assert.deepEqual(vault.list(), [])
  await assert.rejects(vault.save(form))
  assert.equal(readFileSync(path, 'utf8'), 'damaged')
})

void test('permission is for one agent program, in one project, on one account', async () => {
  const vault = new Vault(newPath(), cipher)
  const login = await vault.save(form)
  const desk = deskOf(vault)
  assert.equal(await desk.allow(agent, login, 5), 'waiting')
  const asked = desk.allow(agent, login, 1000)
  await desk.answer(desk.prompt?.id ?? 0, { type: 'always' })
  assert.equal(await asked, 'yes')
  assert.ok(vault.isAllowed(login.id, agent))
  assert.ok(!vault.isAllowed(login.id, { ...agent, folder: '~/other/shop' }))
  assert.ok(!vault.isAllowed(login.id, { ...agent, client: 'codex' }))
  // With another username it is another account, even if it keeps the nickname.
  assert.ok(
    !vault.isAllowed(
      (await vault.save({ ...form, id: login.id, username: 'bia@shop.test' })).id,
      agent,
    ),
  )
})

void test('agents ask for no account while the person allows them all, but still for files', async () => {
  const vault = new Vault(newPath(), cipher)
  const login = await vault.save(form)
  let all = false
  const desk = deskOf(vault, () => all)
  const asked = desk.allow(agent, login, 1000)
  all = true
  desk.settle()
  assert.equal(await asked, 'yes')
  assert.equal(await desk.allow({ ...agent, id: 'agent-2' }, login, 5), 'yes')
  assert.equal(await desk.allowFiles(agent, { origin: site, paths: ['/a'] }, 5), 'waiting')
  all = false
  assert.equal(await desk.allow(agent, login, 5), 'waiting')
})

void test('access is taken from one agent at a time, along with what was "for now"', async () => {
  const vault = new Vault(newPath(), cipher)
  const login = await vault.save(form)
  const desk = deskOf(vault)
  const asked = desk.allow(agent, login, 1000)
  await desk.answer(desk.prompt?.id ?? 0, { type: 'now' })
  assert.equal(await asked, 'yes')
  await vault.allow(login.id, agent)
  await vault.allow(login.id, { ...agent, folder: '~/other/shop' })
  const [first = '', second] = vault.list()[0]?.allowed ?? []
  await desk.revoke(login.id, first)
  assert.deepEqual(vault.list()[0]?.allowed, [second])
  assert.equal(await desk.allow(agent, login, 5), 'waiting')
})

void test('"for now" ends when the agent leaves, and a "no" is not asked again', async () => {
  const vault = new Vault(newPath(), cipher)
  const login = await vault.save(form)
  const desk = deskOf(vault)
  const asked = desk.allow(agent, login, 1000)
  await desk.answer(desk.prompt?.id ?? 0, { type: 'now' })
  assert.equal(await asked, 'yes')
  desk.forget(agent.id)
  const again = desk.allow(agent, login, 1000)
  await desk.answer(desk.prompt?.id ?? 0, { type: 'no' })
  assert.equal(await again, 'no')
  assert.equal(await desk.allow(agent, login, 1000), 'no')
  assert.equal(desk.prompt, null)
})

void test('signing in by hand offers to save once, then only a changed password', async () => {
  const vault = new Vault(newPath(), cipher)
  const desk = deskOf(vault)
  const typed = { origin: site, username: 'ana@shop.test' }
  desk.offer({ ...typed, password: '' })
  desk.offer({ ...typed, password: 'first one' })
  const { prompt } = desk
  assert.ok(prompt?.kind === 'save' && prompt.hasPassword)
  assert.ok(!JSON.stringify(prompt).includes('first one'))
  await desk.answer(prompt.id, { type: 'save', name: 'admin' })
  assert.equal(desk.prompt, null)
  desk.offer({ ...typed, password: 'first one' })
  assert.equal(desk.prompt, null)
  desk.offer({ ...typed, password: 'second one' })
  const changed = promptOf(desk)
  assert.equal(changed?.kind, 'update')
  await desk.answer(changed.id, { type: 'now' })
  assert.equal(vault.reveal(vault.list()[0]?.id ?? '').password, 'second one')
})

void test('a site shares its group, environment and domains with all its accounts', async () => {
  const path = newPath()
  const vault = new Vault(path, cipher)
  const about = { origin: site, group: ' Shop ', env: 'dev', domains: ['auth.shop.test', site] }
  await assert.rejects(vault.saveSite(about), /no accounts/)
  const { id } = await vault.save(form)
  await vault.save({ ...form, origin: 'https://other.test' })
  await vault.saveSite(about)
  const auth = 'https://auth.shop.test'
  const again = new Vault(path, cipher)
  await again.ready
  assert.deepEqual(again.siteFor(auth), {
    origin: site,
    group: 'Shop',
    env: 'Dev',
    domains: [auth],
  })
  assert.equal(again.list(auth)[0]?.id, id)
  assert.deepEqual(again.list('https://evil.auth.shop.test'), [])
  // An account added on an associated domain belongs to the site.
  assert.equal((await again.save({ ...form, origin: auth, name: 'two' })).origin, site)
  // No domain is ever claimed twice.
  const other = { ...about, origin: 'https://other.test' }
  await assert.rejects(again.saveSite({ ...other, domains: [auth] }), /already belongs/)
  await assert.rejects(again.saveSite({ ...other, domains: [site] }), /of its own/)
  await assert.rejects(
    again.saveSite({ ...other, domains: ['javascript:alert(1)'] }),
    /not the address/,
  )
  for (const login of again.list(site)) await again.remove(login.id)
  assert.equal(again.homeOf(auth), auth)
})

void test('signing in on an associated domain is the same account', async () => {
  const vault = new Vault(newPath(), cipher)
  await vault.save(form)
  await vault.saveSite({ origin: site, group: '', env: '', domains: ['auth.shop.test'] })
  const desk = deskOf(vault)
  const { username, password } = form
  desk.offer({ origin: 'https://auth.shop.test', username, password })
  assert.equal(desk.prompt, null)
})

void test('an account and the details of its site are saved together, or not at all', async () => {
  const vault = new Vault(newPath(), cipher)
  const details = { group: 'Shop', env: 'Dev', domains: ['not a site'] }
  await assert.rejects(vault.save({ ...form, site: details }), /not the address/)
  assert.deepEqual(vault.list(), [])
  await vault.save({ ...form, site: { ...details, domains: [] } })
  await vault.save({ ...form, name: 'two' })
  assert.equal(vault.siteFor(site).group, 'Shop')
})

void test('is not open while the system has not let it read the file', async () => {
  const path = newPath()
  await new Vault(path, cipher).save(form)
  const { promise, resolve } = Promise.withResolvers<undefined>()
  const vault = new Vault(path, {
    ...cipher,
    decrypt: async (data) => {
      await promise
      return cipher.decrypt(data)
    },
  })
  assert.equal(vault.isOpen, false)
  resolve(undefined)
  await vault.ready
  assert.equal(vault.isOpen, true)
  assert.equal(vault.list().length, 1)
})
