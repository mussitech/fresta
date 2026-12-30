import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { codeAt, parseCodeKey } from '../src/main/vault/one-time-code.ts'
import { generatePassword } from '../src/main/vault/generate-password.ts'
import { LoginDesk, type FileRules } from '../src/main/vault/login-desk.ts'
import { PasswordViewer } from '../src/main/vault/password-viewer.ts'
import { Vault, type Cipher } from '../src/main/vault/vault.ts'
import { SECRET_SHOWN_FOR, siteOf, type LoginPrompt } from '../src/shared/logins.ts'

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
const agent = {
  id: 'agent-1',
  client: 'claude-code',
  folder: '~/shop',
  name: 'Claude',
  title: 'Claude',
}
const fileRulesOf = (sites = new Set<string>()): FileRules => ({
  takesFiles: (origin) => sites.has(origin),
  takeFiles: (origin) => sites.add(origin),
})
const deskOf = (vault: Vault, allowsAll = () => false): LoginDesk =>
  new LoginDesk(
    vault,
    () => undefined,
    () => undefined,
    allowsAll,
    fileRulesOf(),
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

void test('files are asked for each time, until the person always allows them on that site', async () => {
  const desk = deskOf(new Vault(newPath(), cipher))
  const files = { origin: site, paths: ['/a'] }
  const once = desk.allowFiles(agent, files, 1000)
  await desk.answer(desk.prompt?.id ?? 0, { type: 'now' })
  assert.equal(await once, 'yes')
  const asked = desk.allowFiles(agent, files, 1000)
  const alsoAsked = desk.allowFiles({ ...agent, id: 'agent-2' }, files, 1000)
  await desk.answer(desk.prompt?.id ?? 0, { type: 'always' })
  assert.deepEqual(await Promise.all([asked, alsoAsked]), ['yes', 'yes'])
  assert.equal(await desk.allowFiles(agent, { origin: site, paths: ['/b'] }, 5), 'yes')
  assert.equal(
    await desk.allowFiles(agent, { origin: 'https://other.test', paths: ['/a'] }, 5),
    'waiting',
  )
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
  await desk.answer(prompt.id, { type: 'save', username: typed.username, name: 'admin' })
  assert.equal(desk.prompt, null)
  desk.offer({ ...typed, password: 'first one' })
  assert.equal(desk.prompt, null)
  desk.offer({ ...typed, password: 'second one' })
  const changed = promptOf(desk)
  assert.equal(changed?.kind, 'update')
  await desk.answer(changed.id, { type: 'now' })
  assert.equal(vault.reveal(vault.list()[0]?.id ?? '').password, 'second one')
})

void test('asks who signed in when the page does not say', async () => {
  const vault = new Vault(newPath(), cipher)
  const desk = deskOf(vault)
  const answer = async (password: string, username: string): Promise<void> => {
    desk.offer({ origin: site, username: '', password })
    const { prompt } = desk
    assert.ok(prompt?.kind === 'save' && prompt.username === '')
    await desk.answer(prompt.id, { type: 'save', username, name: '' })
  }
  await answer('first one', ' ana@shop.test ')
  assert.deepEqual(
    vault.list().map(({ name, username }) => [name, username]),
    [['ana', 'ana@shop.test']],
  )
  // Its own password again is no news; a new one for the same username is a change.
  desk.offer({ origin: site, username: '', password: 'first one' })
  assert.equal(desk.prompt, null)
  await answer('second one', 'ana@shop.test')
  assert.equal(vault.list().length, 1)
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

void test('a site saved with the wrong address moves with its accounts', async () => {
  const path = newPath()
  const vault = new Vault(path, cipher)
  const right = 'https://right.test'
  const { id } = await vault.save({ ...form, code: 'gezd gnbv gy3t qojq' })
  await vault.allow(id, agent)
  const about = { origin: site, group: 'Shop', env: 'Dev', domains: [right] }
  await vault.saveSite(about)
  await vault.save({ ...form, origin: 'https://other.test' })
  await assert.rejects(vault.saveSite(about, 'other.test'), /already an account called/)
  await assert.rejects(vault.saveSite(about, 'not a site'), /not the address/)
  assert.equal(vault.list(site)[0]?.id, id)
  await vault.saveSite(about, 'right.test/login')
  const again = new Vault(path, cipher)
  await again.ready
  assert.deepEqual(again.list(site), [])
  assert.equal(again.list(right)[0]?.id, id)
  assert.equal(again.reveal(id).password, form.password)
  const revealedCode = again.reveal(id).code
  assert.ok(revealedCode)
  assert.equal(revealedCode.period, 30)
  assert.match(revealedCode.at(59_000), /^\d{6}$/)
  assert.ok(again.isAllowed(id, agent))
  assert.deepEqual(again.siteFor(right), { origin: right, group: 'Shop', env: 'Dev', domains: [] })
  assert.equal(again.sites().length, 1)
  // Another site with the wrong address joins the accounts that are there.
  const wrong = 'https://wrong.test'
  await again.save({ ...form, origin: wrong, name: 'second' })
  await again.saveSite({ origin: wrong, group: '', env: '', domains: [] }, right)
  assert.deepEqual(again.list(wrong), [])
  assert.equal(again.list(right).length, 2)
  assert.equal(again.siteFor(right).group, 'Shop')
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

void test('a changed password keeps the old one until the site takes the new one', async () => {
  const path = newPath()
  const vault = new Vault(path, cipher)
  const { id } = await vault.save(form)
  await vault.setNext(id, 'battery staple')
  const again = new Vault(path, cipher)
  await again.ready
  assert.equal(again.reveal(id).password, 'correct horse')
  assert.equal(again.reveal(id).next, 'battery staple')
  assert.deepEqual(again.passwordsOf(site).passwords, ['correct horse', 'battery staple'])
  await again.settleNext(id, false)
  assert.equal(again.reveal(id).password, 'correct horse')
  await again.setNext(id, 'battery staple')
  await again.settleNext(id, true)
  assert.equal(again.reveal(id).password, 'battery staple')
  assert.equal(again.reveal(id).next, null)
})

void test('changing the password of an account of the person is asked every time', async () => {
  const vault = new Vault(newPath(), cipher)
  const desk = deskOf(vault, () => true)
  const login = await vault.save(form)
  assert.equal(await desk.allowChange(agent, login, 1), 'waiting')
  const asked = promptOf(desk)
  assert.equal(asked?.kind, 'change')
  await desk.answer(asked.id, { type: 'now' })
  assert.equal(await desk.allowChange(agent, login, 1), 'yes')
  await desk.settlePassword(agent, login, true)
  assert.equal(await desk.allowChange(agent, login, 1), 'waiting')
})

void test('an agent may go on creating accounts only on the site and in the folder allowed', async () => {
  const vault = new Vault(newPath(), cipher)
  const desk = deskOf(vault)
  const wanted = { origin: site, name: 'buyer', username: 'b@shop.test' }
  assert.equal(await desk.allowNew(agent, wanted, 1), 'waiting')
  await desk.answer(promptOf(desk)?.id ?? 0, { type: 'always' })
  await desk.create(agent, { ...form, ...wanted })
  desk.forget(agent.id)
  assert.equal(await desk.allowNew(agent, wanted, 1), 'yes')
  assert.equal(await desk.allowNew({ ...agent, folder: '~/other' }, wanted, 1), 'waiting')
  assert.equal(await desk.allowNew(agent, { ...wanted, origin: 'https://b.test' }, 1), 'waiting')
})

void test('an account the site refused is forgotten', async () => {
  const vault = new Vault(newPath(), cipher)
  const desk = deskOf(vault)
  await desk.settlePassword(agent, await desk.create(agent, form), false)
  assert.equal(vault.list().length, 0)
})

void test('passwords made up have every kind of character and the length asked for', () => {
  for (let round = 0; round < 200; round++) {
    assert.match(
      generatePassword({}),
      /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[-_!@#*])[-\w!@#*]{20}$/,
    )
    assert.match(generatePassword({ length: 8, symbols: false }), /^[a-zA-Z\d]{8}$/)
  }
})

void test('a password is seen by its owner only, and leaves the clipboard', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const vault = new Vault(newPath(), cipher)
  await vault.ready
  const { id } = await vault.save(form)
  let copied = ''
  let isOwner = false
  let asked = 0
  const clipboard = {
    readText: () => Promise.resolve(copied),
    writeText: (text: string) => {
      copied = text
      return Promise.resolve()
    },
  }
  const viewer = new PasswordViewer(vault, clipboard, () => {
    asked++
    return Promise.resolve(isOwner)
  })
  assert.equal(await viewer.see(id), null)
  assert.equal(await viewer.copy(id), false)
  assert.equal(copied, '')
  isOwner = true
  assert.deepEqual(await viewer.see(id), { password: form.password, next: null })
  assert.equal(await viewer.copy(id), true)
  assert.equal(asked, 3, 'seeing and then copying asks once')
  assert.equal(copied, form.password)
  t.mock.timers.tick(SECRET_SHOWN_FOR)
  await new Promise(setImmediate)
  assert.equal(copied, '')
  await viewer.copy(id)
  assert.equal(asked, 4, 'asks again later')
  copied = 'something of the person'
  await viewer.clear()
  assert.equal(copied, 'something of the person')
})
