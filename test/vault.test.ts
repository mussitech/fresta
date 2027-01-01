import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { codeAt, parseCodeKey } from '../src/main/vault/one-time-code.ts'
import { generatePassword } from '../src/main/vault/generate-password.ts'
import { LoginDesk } from '../src/main/vault/login-desk.ts'
import { PasswordViewer } from '../src/main/vault/password-viewer.ts'
import { Vault, type Cipher } from '../src/main/vault/vault.ts'
import type { AgentAccounts } from '../src/shared/settings.ts'
import {
  editedSignIn,
  typedInto,
  signInAccessOf,
  SECRET_SHOWN_FOR,
  ownerOf,
  siteOf,
  type LoginForm,
  type LoginPrompt,
  type ShownAccount,
  type ShownOwner,
} from '../src/shared/logins.ts'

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
const deskOf = (vault: Vault, level: () => AgentAccounts = () => 'ask'): LoginDesk =>
  new LoginDesk(
    vault,
    () => undefined,
    () => undefined,
    level,
    () => ({ agentUploads: 'ask', agentDownloads: 'any-site' }),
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

void test('an editor saves only what the person changed, and never over a change it did not show', async () => {
  const vault = new Vault(newPath(), cipher)
  const { id } = await vault.save(form)
  /** What an editor opened now would show, and send back untouched. */
  const open = (): LoginForm => {
    const login = vault.find(id)
    assert.ok(login)
    const { origin, name, username, kind, revisions } = login
    const details = { group: '', env: '', domains: [] }
    const shown = { name, username, kind, password: 0, code: 0, ...details, ...revisions }
    return { id, origin, name, username, kind, password: '', code: '', shown }
  }
  const first = open()
  await vault.save({ ...open(), name: 'renamed' })
  await vault.save({ ...first, password: 'typed later' })
  assert.equal(vault.find(id)?.name, 'renamed')
  assert.equal(vault.reveal(id).password, 'typed later')

  const stale = open()
  await vault.save({ ...open(), password: 'from the other window' })
  await assert.rejects(vault.save({ ...stale, password: 'mine' }), /elsewhere/)
  await assert.rejects(
    vault.save({ ...first, name: 'mine', username: 'mine@shop.test' }),
    /elsewhere/,
  )
  assert.equal(vault.reveal(id).password, 'from the other window')
  assert.equal(vault.find(id)?.username, form.username)
})

void test('no write loses a password that may be the only copy', async () => {
  type Held = ReturnType<Vault['reveal']>
  type Write = (vault: Vault, id: string, before: Held) => Promise<unknown>
  const edit = (vault: Vault, id: string, changes: Partial<LoginForm>) => {
    const login = vault.find(id)
    assert.ok(login)
    return vault.save({ ...login, password: '', code: '', ...changes })
  }
  const type =
    (password: (before: Held) => string): Write =>
    (vault, id, before) =>
      edit(vault, id, { password: password(before) })
  /** What the Update and Save cards do, with the account as they showed it. */
  const card =
    (password: (before: Held) => string): Write =>
    (vault, id, before) => {
      const login = vault.find(id)
      assert.ok(login)
      const seen = { ...login, password: before.password }
      return vault.save({ ...login, code: '', password: password(before) }, false, seen)
    }
  /** Every public write of the vault, by its method. */
  const writes: Record<string, Record<string, Write>> = {
    save: {
      'typed: a new one': type(() => 'typed'),
      'typed: the one in use': type((before) => before.password),
      'typed: one set aside': type((before) => before.discarded[0] ?? 'typed'),
      'typed: the one waiting': type((before) => before.next ?? 'typed'),
      'typed: none, renamed': (vault, id) => edit(vault, id, { name: 'renamed' }),
      'typed: another username': (vault, id) =>
        edit(vault, id, { username: 'eve', password: 'typed' }),
      'typed: signs in by email now': (vault, id) => edit(vault, id, { kind: 'email' }),
      'card: a new one': card(() => 'typed'),
      'card: the one in use': card((before) => before.password),
      'agent: writes over': async (vault, id) => {
        const login = vault.find(id)
        assert.ok(login)
        if (!vault.isFull(id)) await vault.save({ ...login, code: '', password: 'made up' }, true)
      },
    },
    importLogins: {
      import: (vault) =>
        vault.importLogins([
          { url: site, name: 'admin', username: form.username, password: 'imported', code: '' },
        ]),
    },
    setNext: { another: (vault, id) => vault.setNext(id, 'another') },
    refuseNext: { refuse: (vault, id, { next }) => vault.refuseNext(id, next ?? '') },
    setRefused: { refused: (vault, id) => vault.setRefused(id, true) },
    settleNext: {
      accepted: (vault, id) => vault.settleNext(id, true),
      refused: (vault, id) => vault.settleNext(id, false),
    },
    withdrawNext: {
      'of another': (vault, id) => vault.withdrawNext(id, 'another', () => true),
      'never sent': (vault, id, { next }) => vault.withdrawNext(id, next ?? '', () => true),
    },
    withdrawNew: {
      'never sent': async (vault, id, { password }) => {
        const login = vault.find(id)
        assert.ok(login)
        await vault.withdrawNew(login, password, () => true)
      },
    },
    signedIn: {
      'with the one waiting': (vault, id, { next }) =>
        vault.signedIn(id, { typed: next ?? '', refused: null }, () => false),
      'with the one in use': (vault, id, { password, next }) =>
        vault.signedIn(id, { typed: password, refused: next }, () => false),
    },
    allow: { allow: (vault, id) => vault.allow(id, agent) },
    allowSite: { allow: (vault) => vault.allowSite(site, 'sign-in') },
    adoptUploadSites: { adopt: (vault) => vault.adoptUploadSites([site]) },
    removePermission: {
      remove: async (vault, id) => {
        await vault.allow(id, agent)
        await vault.removePermission(vault.permissions()[0]?.id ?? '')
      },
    },
    saveSite: { move: (vault) => vault.saveSite(vault.siteFor(site), 'https://store.test') },
  }
  const readers = [
    ...['constructor', 'ready', 'isOpen', 'isReadable', 'homeOf', 'siteFor', 'sites', 'list'],
    ...['find', 'isFull', 'isSiteAllowed', 'permissions', 'isAllowed', 'mayAdd', 'passwordsOf'],
    'reveal',
    'isAsSeen',
    'askers',
    'agentsWords',
    'isKeyringClosed',
    'checkCanSave',
    'isExposed',
    'knownProblem',
    'checkKnown',
  ]
  // `remove` is the person deleting the account, passwords and all; `clearSetAside`, the person
  // throwing away those set aside. Both have a test of their own. So has `reseal`, which writes the
  // same text again, in keyring.test.ts.
  assert.deepEqual(
    Object.getOwnPropertyNames(Vault.prototype).sort(),
    [...Object.keys(writes), ...readers, 'remove', 'clearSetAside', 'reseal'].sort(),
    'a new write belongs in the table',
  )

  /** An account with the one in use, `in use`, and one set aside. */
  const make = async (byAgent: boolean, path = newPath()) => {
    const vault = new Vault(path, cipher)
    const { id } = await vault.save({ ...form, password: 'in use' }, byAgent)
    await vault.setNext(id, 'put aside')
    await vault.settleNext(id, false)
    return { vault, id }
  }
  /** The file as another version left it. */
  const rewritten = async (path: string, logins: object[]) => {
    writeFileSync(path, await cipher.encrypt(JSON.stringify({ version: 1, logins })))
    const vault = new Vault(path, cipher)
    await vault.ready
    return vault
  }
  const old = { id: 'old', origin: site, name: 'admin', username: form.username, grants: [] }
  const oldFile = async (byAgent: boolean) => {
    const login = { ...old, kind: 'password', password: 'in use', code: '', byAgent }
    return { vault: await rewritten(newPath(), [login]), id: old.id }
  }
  const states: Record<string, () => Promise<{ vault: Vault; id: string }>> = {
    'typed by the person': () => make(false),
    'made by an agent': () => make(true),
    'made by an agent, renamed by the person': async () => {
      const made = await make(true)
      await edit(made.vault, made.id, { username: 'bob' })
      return made
    },
    'changed by an agent, confirmed': async () => {
      const made = await make(false)
      await made.vault.setNext(made.id, 'new')
      await made.vault.settleNext(made.id, true)
      return made
    },
    'changed by an agent, seen by a sign-in': async () => {
      const made = await make(false)
      await made.vault.setNext(made.id, 'new')
      await made.vault.signedIn(made.id, { typed: 'new', refused: null }, () => false)
      return made
    },
    'the person typed one set aside': async () => {
      const made = await make(false)
      await edit(made.vault, made.id, { password: 'put aside' })
      return made
    },
    'the person typed the one waiting': async () => {
      const made = await make(false)
      await made.vault.setNext(made.id, 'new')
      await edit(made.vault, made.id, { password: 'new' })
      return made
    },
    'a file of 1.1.0': () => oldFile(false),
    'a file of 1.1.0, made by an agent': () => oldFile(true),
    'changed by an older version, which kept the mark': async () => {
      const path = newPath()
      await make(false, path)
      const file: unknown = JSON.parse(await cipher.decrypt(readFileSync(path)))
      assert.ok(typeof file === 'object' && file && 'logins' in file && Array.isArray(file.logins))
      const changed = file.logins.map((login: unknown) => {
        assert.ok(typeof login === 'object' && login)
        return { ...login, password: 'of the older version' }
      })
      const vault = await rewritten(path, changed)
      return { vault, id: vault.list()[0]?.id ?? '' }
    },
  }

  const held = ({ password, next, discarded }: Held) =>
    [password, next ?? '', ...discarded].filter((one) => one !== '')
  const failures: string[] = []
  for (const [state, start] of Object.entries(states)) {
    for (const isWaiting of [false, true]) {
      for (const [method, cases] of Object.entries(writes)) {
        for (const [name, write] of Object.entries(cases)) {
          const label = `${state}${isWaiting ? ', one waiting' : ''} > ${method} ${name}`
          const { vault, id } = await start()
          if (isWaiting) await vault.setNext(id, 'waiting')
          const before = vault.reveal(id)
          await write(vault, id, before)
          if (!vault.find(id)) {
            // Only a new account that holds nothing else, which no page got.
            assert.deepEqual([method, held(before).length], ['withdrawNew', 1], label)
            continue
          }
          const after = vault.reveal(id)
          const mayGo = new Set<string>()
          // The person's own, which they replace themselves.
          const isTheirs = state === 'typed by the person' && !name.startsWith('agent')
          // Only by saving another password, or signing in by email, do they give theirs up.
          const isReplaced = method === 'save' && after.password !== before.password
          if (isTheirs && isReplaced && after.password !== before.next) mayGo.add(before.password)
          if (method === 'withdrawNext') mayGo.add(before.next ?? '')
          const kept = held(after)
          const lost = held(before).filter((one) => !kept.includes(one) && !mayGo.has(one))
          if (lost.length > 0) failures.push(`${label}: lost ${lost.join(', ')}`)
          assert.equal(new Set(kept).size, kept.length, label)
          // What was typed to take its place is held.
          const typed: Record<string, string | undefined> = {
            'typed: a new one': 'typed',
            'typed: another username': 'typed',
            'card: a new one': 'typed',
            'typed: one set aside': before.discarded[0] ?? 'typed',
            'typed: the one waiting': before.next ?? 'typed',
          }
          const written = method === 'save' ? typed[name] : undefined
          if (written !== undefined) assert.ok(kept.includes(written), label)
          if (isTheirs && name === 'typed: a new one') assert.ok(!kept.includes('in use'), label)
        }
      }
    }
  }
  assert.deepEqual(failures, [])
})

void test('V1: a password the vault had in another account is not marked as typed', async () => {
  const vault = new Vault(newPath(), cipher)
  await vault.save({ ...form, password: 'made up' }, true)
  // Copied from there by the person, by hand and from a file.
  await vault.save({ ...form, name: 'two', username: 'bob', password: 'made up' })
  await vault.importLogins([
    { url: site, name: 'three', username: 'eve', password: 'made up', code: '' },
  ])
  for (const { id } of vault.list().filter((login) => !login.byAgent)) {
    await vault.save({ ...form, id, name: id, username: 'ana', password: 'typed' })
    assert.deepEqual(vault.reveal(id).discarded, ['made up'])
  }
})

void test('V2: what says the person typed a password goes with it', async () => {
  const path = newPath()
  const vault = new Vault(path, cipher)
  const { id } = await vault.save(form)
  const marked = async () => (await cipher.decrypt(readFileSync(path))).includes('typedByPerson')
  assert.equal(await marked(), true)
  await vault.save({ ...form, id, kind: 'email', password: '' })
  assert.equal(await marked(), false)
})

void test('agents stop while one place is free, and what is typed still fits', async () => {
  for (const byAgent of [false, true]) {
    const vault = new Vault(newPath(), cipher)
    const { id } = await vault.save(form, byAgent)
    for (let count = 0; !vault.isFull(id); count++) {
      await vault.setNext(id, `made ${count}`)
      // The last one is taken by the site: the one before it is set aside, and this one typed over.
      await vault.settleNext(id, count === 8)
    }
    await assert.rejects(vault.setNext(id, 'one more'), /all the other passwords/)
    await vault.save({ ...form, id, password: 'typed' })
    assert.equal(vault.reveal(id).discarded.length, 10)
  }
})

void test('a damaged file puts none of what was decrypted in the log', async (t) => {
  const path = newPath()
  writeFileSync(path, await cipher.encrypt('hunter2 is not JSON'))
  const log = t.mock.method(console, 'error', () => undefined)
  await new Vault(path, cipher).ready
  assert.deepEqual(log.mock.calls[0]?.arguments, ['The accounts cannot be read:', 'SyntaxError'])
})

void test('a file that cannot be read is never replaced', async () => {
  const path = newPath()
  writeFileSync(path, 'damaged')
  const vault = new Vault(path, cipher)
  assert.deepEqual(vault.list(), [])
  await assert.rejects(vault.save(form))
  assert.equal(readFileSync(path, 'utf8'), 'damaged')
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

void test('an agent cannot create an account that reads as another of the site', async () => {
  const vault = new Vault(newPath(), cipher)
  await vault.save({ ...form, name: 'admin one' })
  // Full width letters and two spaces: another name to the vault, the same to the eye.
  const twin = { ...form, name: 'ａdmin  one' }
  await assert.rejects(vault.save(twin, true), /reads the same as "admin one"/)
  // A variation selector shows nothing after a letter.
  const unseen = { ...form, name: 'admin\uFE0F one' }
  await assert.rejects(vault.save(unseen, true), /reads the same as "admin one"/)
  await vault.save(twin)
  assert.equal(vault.list(site).length, 2)
})

void test('an account an agent made says so once the host has another', async () => {
  const vault = new Vault(newPath(), cipher)
  const made = await vault.save(form, true)
  const desk = deskOf(vault)
  const ask = async (): Promise<unknown> => {
    const asked = desk.allow(agent, made, 1000)
    const prompt = promptOf(desk)
    assert.ok(prompt?.kind === 'use')
    await desk.answer(prompt.id, { type: 'now' })
    await asked
    desk.forget(agent.id)
    return [prompt.username, prompt.agentMark]
  }
  assert.deepEqual(await ask(), [form.username, null])
  // Another username and http: it still reads as a neighbour.
  await vault.save({ ...form, origin: 'http://shop.test', name: 'mine', username: 'аna' })
  assert.deepEqual(await ask(), [form.username, 'made'])
  await vault.save({ ...form, name: 'mine too' })
  desk.offer({ origin: site, username: form.username, password: 'typed by hand' })
  const offered = promptOf(desk)
  assert.ok(offered?.kind === 'update')
  assert.equal(offered.agentMark, 'made')
  // A question already up says what holds now: alone on its host again, there is nothing to tell.
  for (const { id, byAgent } of vault.list()) if (!byAgent) await vault.remove(id)
  const read = promptOf(desk)
  assert.equal(read?.kind === 'update' && read.agentMark, null)
})

void test('an agent cannot ask for an account that reads as another of the site', async () => {
  const vault = new Vault(newPath(), cipher)
  await vault.save({ ...form, name: 'admin one' })
  const desk = deskOf(vault)
  const twin = { ...form, name: 'ａdmin\uFFFC  one\u070F', password: '' }
  await assert.rejects(desk.request(agent, twin, 5), /reads the same as "admin one"/)
  assert.equal(desk.prompt, null)
})

void test('an account an agent asked for says so, and may do no more for it', async () => {
  const path = newPath()
  const vault = new Vault(path, cipher)
  await vault.save({ ...form, name: 'buyer' })
  const desk = deskOf(vault)
  // A Cyrillic "у": another name to the vault, the same to the eye.
  const name = 'bu\u0443er'
  const asked = desk.request(agent, { ...form, name, password: '' }, 1000)
  const card = promptOf(desk)
  assert.equal(card?.kind === 'add' && card.saved, 1)
  const filled = { type: 'fill' as const, username: form.username, password: 'typed' }
  await desk.answer(card?.id ?? 0, { ...filled, allowAgents: false })
  assert.equal(await asked, 'yes')
  desk.forget(agent.id)

  const labelOf = async (from: Vault): Promise<unknown[]> => {
    const again = deskOf(from)
    const saved = from
      .list(site)
      .find((login) => login.username === form.username && login.name !== 'buyer')
    assert.ok(saved)
    // Nothing is allowed by it: the agent is asked, as for any account of the person.
    assert.equal(await again.allow(agent, saved, 0), 'waiting')
    const prompt = promptOf(again)
    assert.ok(prompt?.kind === 'use')
    return [saved.byAgent, prompt.agentMark]
  }
  const restarted = new Vault(path, cipher)
  await restarted.ready
  assert.deepEqual(await labelOf(restarted), [false, 'asked'])

  // With a name and a username of the person it is theirs alone.
  const [, second] = restarted.list(site)
  assert.ok(second)
  const renamed = { ...form, id: second.id, password: '' }
  await restarted.save({ ...renamed, name: 'mine' })
  assert.deepEqual(await labelOf(restarted), [false, 'asked'], 'the username is still the agent’s')
  await restarted.save({ ...renamed, name: 'mine', username: 'me@shop.test' })
  assert.equal(restarted.list(site)[1]?.namedByAgent, undefined)
})

void test('the words an agent chose stay marked once the account is the person’s', async () => {
  const mine = { ...form, password: 'typed by the person' }
  const takeOver = async (vault: Vault, change: Partial<LoginForm> = {}): Promise<unknown[]> => {
    const [login] = vault.list()
    assert.ok(login)
    await vault.save({ ...mine, id: login.id, ...change })
    const [after] = vault.list()
    return [after?.byAgent, after?.namedByAgent === true]
  }
  /** A vault as a version that did not keep those words left it. */
  const older = async (extra: object): Promise<Vault> => {
    const path = newPath()
    const login = { ...form, id: 'old', grants: [], byAgent: true }
    const text = JSON.stringify({ version: 1, logins: [login], ...extra })
    writeFileSync(path, await cipher.encrypt(text))
    const vault = new Vault(path, cipher)
    await vault.ready
    return vault
  }
  const made = new Vault(newPath(), cipher)
  await made.save(form, true)
  assert.deepEqual(await takeOver(made), [false, true])
  assert.deepEqual(await takeOver(await older({ permissions: [] })), [false, true])
  // 1.1.0: `byAgent` is not believed, but the words are still the ones an agent chose.
  assert.equal((await older({})).list()[0]?.namedByAgent, true)
  // Another form of the same word is still the agent's; words of the person are not.
  assert.deepEqual(await takeOver(made, { name: 'Admin', username: 'me' }), [false, true])
  const renamed = new Vault(newPath(), cipher)
  await renamed.save(form, true)
  await renamed.save({ ...form, id: renamed.list()[0]?.id ?? '', name: 'mine', username: 'me' })
  assert.deepEqual(await takeOver(renamed, { name: 'mine', username: 'me' }), [false, false])

  // Only a nickname is cut to 60 characters: a longer username is still the agent's.
  const long = { ...form, username: 'a'.repeat(61) }
  const kept = { name: 'mine', username: long.username }
  const longMade = new Vault(newPath(), cipher)
  await longMade.save(long, true)
  assert.deepEqual(await takeOver(longMade, kept), [false, true], 'created')
  // A card about an account that is gone by the time of the answer saves a copy, marked as well.
  const vault = new Vault(newPath(), cipher)
  const { id } = await vault.save(form, true)
  const desk = deskOf(vault)
  desk.offer({ origin: site, username: form.username, password: 'typed by hand' })
  await vault.save({ ...form, name: 'mine' })
  await vault.save({ ...form, id, name: 'renamed', password: '' })
  const old = promptOf(desk)
  assert.deepEqual(old?.kind === 'update' && [old.isCopy, old.agentMark], [true, 'asked'])
  await vault.remove(id)
  const gone = promptOf(desk)
  assert.equal(gone?.kind === 'update' && gone.agentMark, 'asked', 'the copy will say so')
  // A press that came before the card said so writes nothing: the question stays.
  assert.equal(await desk.answer(gone?.id ?? 0, { type: 'now' }), false)
  assert.equal(vault.list().length, 1)
  await desk.answer(gone?.id ?? 0, { type: 'now', isCopy: true })
  assert.equal(vault.list().find(({ name }) => name === form.name)?.namedByAgent, true)
})

void test('of two requests that read alike, only one is saved under the name asked for', async () => {
  let writes = Infinity
  const vault = new Vault(newPath(), {
    ...cipher,
    encrypt: (text) =>
      writes-- > 0 ? cipher.encrypt(text) : Promise.reject(new Error('disk full')),
  })
  const desk = deskOf(vault)
  const request = (name: string): Promise<unknown> =>
    desk.request(agent, { ...form, name, password: '' }, 1000)
  const first = request('admin one')
  const second = request('ａdmin  one')
  const filled = { type: 'fill' as const, username: 'u', password: 'typed', allowAgents: false }
  const cardId = (): number => promptOf(desk)?.id ?? 0
  // The account is written and the permission is not: its own name is not another's.
  writes = 1
  await assert.rejects(desk.answer(cardId(), { ...filled, allowAgents: true }), /disk full/)
  const again = promptOf(desk)
  assert.deepEqual(again?.kind === 'add' && [again.saved, again.isNameTaken], [0, false])
  writes = Infinity
  await desk.answer(cardId(), filled)
  assert.equal(await first, 'yes')
  const left = cardId()
  await assert.rejects(desk.answer(left, filled), /ａdmin {2}one.*admin one/)
  assert.equal(cardId(), left, 'the question stays, with what was typed')
  // The full form is held to the same.
  await desk.answer(left, { type: 'now' })
  await assert.rejects(
    desk.save({ ...form, name: 'ａdmin  one' }, false, { windowId: 0 }),
    /admin one/,
  )
  await desk.save({ ...form, name: 'other' }, false, { windowId: 0 })
  assert.deepEqual(await second, { savedAs: 'other' })
  assert.equal(vault.list().length, 2)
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
    const over = ownerOf(prompt.accounts ?? [], username, '')
    await desk.answer(prompt.id, { type: 'save', username, name: '', over })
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

void test('the card to save one writes over only the account it named', async () => {
  const vault = new Vault(newPath(), cipher)
  const { id } = await vault.save(form)
  const desk = deskOf(vault)
  const typed = { type: 'save' as const, username: form.username, name: '' }
  const offer = (password: string): { id: number; over: ShownOwner | undefined } => {
    desk.offer({ origin: site, username: '', password })
    const prompt = promptOf(desk)
    assert.ok(prompt?.kind === 'save')
    return { id: prompt.id, over: ownerOf(prompt.accounts ?? [], form.username, '') }
  }
  const unsaid = offer('second one')
  await desk.answer(unsaid.id, typed)
  assert.equal(vault.reveal(id).password, form.password)
  assert.equal(vault.list().length, 2)
  await vault.remove(vault.list()[1]?.id ?? '')
  // Renamed, or its password changed, between the card and the press: the card says first that a
  // new one is saved.
  for (const change of [{ name: 'renamed', password: '' }, { password: 'from Settings' }]) {
    const stale = offer('third one')
    assert.equal(stale.over?.id, id)
    await vault.save({ ...form, id, name: 'renamed', ...change })
    const kept = vault.reveal(id).password
    const count = vault.list().length
    await desk.answer(stale.id, { ...typed, over: stale.over })
    assert.equal(vault.list().length, count)
    const told = promptOf(desk)
    assert.ok(told?.kind === 'save' && told.isCopy)
    await desk.answer(stale.id, typed)
    assert.equal(vault.reveal(id).password, kept)
    assert.equal(vault.list().length, count + 1)
    await vault.remove(vault.list().find((login) => login.id !== id)?.id ?? '')
  }
  // By email alone there is nothing to keep for a saved account, and the person is told.
  const email = { origin: site, username: form.username, password: '' }
  desk.offer({ ...email, username: 'other@shop.test' })
  await assert.rejects(desk.answer(desk.prompt?.id ?? 0, typed), /renamed.*already saved/)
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

void test('passwords made up have every kind of character and the length asked for', () => {
  for (let round = 0; round < 200; round++) {
    assert.match(
      generatePassword({}),
      /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[-_!@#*])[-\w!@#*]{20}$/,
    )
    assert.match(generatePassword({ length: 8, symbols: false }), /^[a-zA-Z\d]{8}$/)
  }
})

void test('the system is asked about a password by a name that hides nothing', async () => {
  const vault = new Vault(newPath(), cipher)
  await vault.ready
  const { id } = await vault.save({ ...form, name: 'admin\u202E' })
  let named = ''
  const clipboard = { readText: () => Promise.resolve(''), writeText: () => Promise.resolve() }
  const viewer = new PasswordViewer(vault, clipboard, (name) => {
    named = name
    return Promise.resolve(false)
  })
  await viewer.see(id)
  // Anything but plain ASCII keeps its direction to itself.
  assert.equal(named, `“\u2068admin⟨U+202E⟩\u2069” (“${form.username}”) on shop.test`)
  // A username cannot pass for the site, and one without encryption says so.
  const plain = { ...form, origin: 'http://shop.test', username: 'ana) on bank.test (' }
  await viewer.see((await vault.save(plain)).id)
  assert.equal(named, '“admin” (“ana) on bank.test (”) on http://shop.test')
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
  assert.deepEqual(await viewer.see(id), { password: form.password, next: null, discarded: [] })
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

void test('clearing the passwords set aside takes those of one account and nothing else', async () => {
  const path = newPath()
  const vault = new Vault(path, cipher)
  const one = await vault.save(form, true)
  const two = await vault.save({ ...form, name: 'other' }, true)
  for (const { id } of [one, two]) {
    await vault.setNext(id, 'refused by the site')
    await vault.settleNext(id, true)
    await vault.setNext(id, 'waiting')
  }
  assert.equal(vault.find(one.id)?.setAside, 1)
  await vault.clearSetAside(one.id, vault.find(one.id)?.setAsideRevision ?? 0)
  const again = new Vault(path, cipher)
  await again.ready
  assert.equal(again.find(one.id)?.setAside, undefined)
  const { password, next, discarded } = again.reveal(one.id)
  assert.deepEqual([password, next, discarded], ['refused by the site', 'waiting', []])
  assert.deepEqual(again.reveal(two.id).discarded, [form.password])
  await assert.rejects(again.clearSetAside('no-such-account', 0), /no longer/)
})

/** What an editor opened now would show of an account, and send back untouched. */
function opened(vault: Vault, id: string): LoginForm & { shown: ShownAccount } {
  const login = vault.find(id)
  assert.ok(login)
  const { origin, name, username, kind, revisions } = login
  const details = { group: '', env: '', domains: [] }
  const shown = { name, username, kind, password: 0, code: 0, ...details, ...revisions }
  return { id, origin, name, username, kind, password: '', code: '', shown }
}

void test('signing in by email never discards a password saved elsewhere meanwhile', async () => {
  const vault = new Vault(newPath(), cipher)
  const { id } = await vault.save(form)
  const stale = opened(vault, id)
  await vault.save({ ...opened(vault, id), password: 'from the other window' })
  await assert.rejects(vault.save({ ...stale, kind: 'email' }), /elsewhere/)
  assert.equal(vault.reveal(id).password, 'from the other window')
})

void test('a typed password is not dropped because the account turned to email', async () => {
  const vault = new Vault(newPath(), cipher)
  const { id } = await vault.save(form)
  await vault.save({ ...opened(vault, id), kind: 'email' })
  // The editor keeps the password field of what was typed and sends that kind: see editedSignIn.
  await vault.save({ ...opened(vault, id), password: 'typed by me' })
  const { password, discarded } = vault.reveal(id)
  assert.ok([password, ...discarded].includes('typed by me'))
})

void test('only the passwords the person was shown are cleared', async () => {
  const vault = new Vault(newPath(), cipher)
  const { id } = await vault.save(form, true)
  await vault.setNext(id, 'first')
  await vault.settleNext(id, false)
  const shown = vault.find(id)?.setAsideRevision ?? 0
  await vault.setNext(id, 'second')
  await vault.settleNext(id, false)
  await assert.rejects(vault.clearSetAside(id, shown), /changed/)
  assert.deepEqual(vault.reveal(id).discarded, ['first', 'second'])
  await vault.clearSetAside(id, vault.find(id)?.setAsideRevision ?? 0)
  assert.deepEqual(vault.reveal(id).discarded, [])
})

void test('an editor keeps what the person acted on while the account changes under it', async () => {
  const vault = new Vault(newPath(), cipher)
  const { id } = await vault.save(form)
  const before = opened(vault, id)
  const typed = new Map([['password', { value: 'typed by me', was: before.shown }]] as const)
  const chosen = new Map([['kind', { value: 'email', was: before.shown }]] as const)
  await vault.save({ ...before, password: 'from the other window' })
  // Email chosen before the password changed elsewhere: that one was never seen.
  const email = editedSignIn(chosen, opened(vault, id).shown)
  await assert.rejects(vault.save({ ...before, ...email }), /elsewhere/)
  await vault.save({ ...opened(vault, id), kind: 'email' })
  // The typed password keeps its field, and is not lost with it.
  const edited = editedSignIn(typed, opened(vault, id).shown)
  assert.deepEqual([edited.kind, edited.password], ['password', 'typed by me'])
  await assert.rejects(vault.save({ ...before, ...edited }), /elsewhere/)
})

void test('choosing email after the account turned to a password keeps the choice', async () => {
  const vault = new Vault(newPath(), cipher)
  const { id } = await vault.save({ ...form, kind: 'email', password: '' })
  const before = opened(vault, id)
  const kind = (account: ShownAccount): string => account.kind
  const chosen = typedInto(new Map(), 'kind', 'password', before.shown, kind)
  const typed = typedInto(chosen, 'password', 'typed by me', before.shown, () => '')
  await vault.save({ ...opened(vault, id), kind: 'password', password: 'from the other window' })
  const now = opened(vault, id).shown
  // One click on Email: it is what the person now asks for, and what the radio shows.
  const edits = typedInto(typed, 'kind', 'email', now, kind)
  assert.equal(editedSignIn(edits, now).kind, 'email')
  assert.equal(edits.get('password')?.value, 'typed by me', 'what was typed is not dropped')
})

void test('two editors that choose email do not conflict', async () => {
  const vault = new Vault(newPath(), cipher)
  const { id } = await vault.save(form)
  const stale = opened(vault, id)
  await vault.save({ ...opened(vault, id), kind: 'email' })
  await vault.save({ ...stale, kind: 'email' })
  assert.equal(vault.find(id)?.kind, 'email')
})

void test('an account names every place that lets agents sign in to it', async () => {
  const either = [false, true]
  for (const isChosen of either) {
    for (const byAgent of either) {
      for (const [forSite, forCreate, own] of either.flatMap((one) =>
        either.flatMap((two) => either.map((three) => [one, two, three] as const)),
      )) {
        const vault = new Vault(newPath(), cipher)
        const { id } = await vault.save(form, byAgent)
        if (forSite) await vault.allowSite(site, 'sign-in')
        if (forCreate) await vault.allowSite(site, 'create')
        if (own) await vault.allow(id, agent)
        const level = isChosen ? 'sign-in' : 'ask'
        const desk = deskOf(vault, () => level)
        const login = vault.find(id)
        assert.ok(login)
        const { screens } = signInAccessOf(vault.permissions(), login, level)
        const given = forSite || (forCreate && byAgent) || own
        const what = JSON.stringify({ isChosen, byAgent, forSite, forCreate, own })
        assert.deepEqual(
          screens,
          [...(isChosen ? ['agents/accounts'] : []), ...(given ? ['agents/permissions'] : [])],
          what,
        )
        // The same rule as an agent at work.
        assert.equal(desk.reserveTab(agent, login) !== null, screens.length > 0, what)
      }
    }
  }
})
