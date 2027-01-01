/** What an agent gets through its tools: the real desk and vault, with no page behind them. */
import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { SignIn } from '../src/main/agents/sign-in.ts'
import type { ToolPage, ToolTabs } from '../src/main/agents/run-tool.ts'
import { Agent } from '../src/main/agents/agents.ts'
import { ApprovedFiles, contentStamp, fileToSend } from '../src/main/agents/approved-files.ts'
import { LoginDesk } from '../src/main/vault/login-desk.ts'
import { Vault, type Cipher } from '../src/main/vault/vault.ts'
import type { LoginAnswer, LoginPrompt } from '../src/shared/logins.ts'
import type { AgentAccounts } from '../src/shared/settings.ts'

// The tools ask Electron whether the browser is hidden: here it is not, and there is no Electron.
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === 'electron'
      ? {
          url: 'data:text/javascript,export const app={commandLine:{hasSwitch:()=>false}}',
          shortCircuit: true,
        }
      : nextResolve(specifier, context),
})
const { ToolRunner } = await import('../src/main/agents/run-tool.ts')
const { AgentPage } = await import('../src/main/agents/agent-page.ts')

const cipher: Cipher = {
  problem: () => Promise.resolve(null),
  encrypt: (text) => Promise.resolve(Buffer.from(Buffer.from(text).map((byte) => byte ^ 0x5a))),
  decrypt: (data) => Promise.resolve(Buffer.from(data.map((byte) => byte ^ 0x5a)).toString()),
}
const site = 'https://shop.test'
const own = {
  origin: site,
  name: 'admin',
  username: 'ana@shop.test',
  kind: 'password' as const,
  password: 'correct horse',
  code: '',
}
const creating = { account: 'buyer', username: 'b@shop.test' }

/** What the site does: where its tab is, and how it answers. */
interface Site {
  url: string
  longest: number | null
  signIn: (password: string) => Promise<SignIn>
  fill: () => Promise<boolean | null>
  openFails: boolean
}

/** Tabs with no page in them. A pop-up is a tab that another one opened. */
function fakeTabs(web: Site) {
  const owners = new Map<number, string>()
  const openers = new Map<number, number>()
  const page: ToolPage = {
    debugger: {
      on: () => undefined,
      attach: () => undefined,
      isAttached: () => true,
      sendCommand: () => Promise.resolve({}),
    },
    loadURL: () => Promise.resolve(),
    isDestroyed: () => false,
    isLoading: () => false,
    isLoadingMainFrame: () => false,
    once: () => undefined,
    session: { fetch: () => Promise.reject(new Error('no network')) },
  }
  const add = (owner: string): number => {
    const id = owners.size + 1
    owners.set(id, owner)
    return id
  }
  const tabs: ToolTabs = {
    ownerOf: (id) => owners.get(id),
    ownedBy: (agentId) => [...owners].filter(([, owner]) => owner === agentId).map(([id]) => id),
    accountOf: () => undefined,
    openerOf: (id) => openers.get(id),
    stateOf: () => ({ url: web.url, title: 'Shop', account: null, error: null, loading: false }),
    contentsOf: () => page,
    isOnScreen: () => false,
    isLastSeen: () => false,
    isAdBlockHostAllowed: () => false,
    openFor: (agentId) =>
      web.openFails ? Promise.reject(new Error('no window')) : Promise.resolve(add(agentId)),
    close: (id) => void owners.delete(id),
    release: (id) => void owners.delete(id),
    blockAgentCertificate: () => false,
  }
  const popUp = (opener: number): number => {
    const id = add(owners.get(opener) ?? '')
    openers.set(id, opener)
    return id
  }
  return { tabs, popUp }
}

function setup(t: TestContext, { damaged = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fresta-tools-'))
  const path = join(dir, 'accounts')
  if (damaged) writeFileSync(path, 'damaged')
  // The wait for the keystore would otherwise keep the test running after it ended.
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(console, 'error', () => undefined)
  const vault = new Vault(path, cipher)
  const level: { value: AgentAccounts } = { value: 'ask' }
  const web: Site = {
    url: `${site}/`,
    longest: null,
    signIn: () => Promise.resolve({ end: 'done' }),
    fill: () => Promise.resolve(true),
    openFails: false,
  }
  let asked: ((prompt: LoginPrompt) => void) | null = null
  const desk: LoginDesk = new LoginDesk(
    vault,
    () => {
      const { prompt } = desk
      if (prompt) asked?.(prompt)
    },
    () => undefined,
    () => level.value,
    () => ({ agentUploads: 'ask', agentDownloads: 'any-site' }),
  )
  const here = (): string => new URL(web.url).origin
  t.mock.method(AgentPage.prototype, 'do', <T>(step: () => Promise<T>): Promise<T> => step())
  t.mock.method(AgentPage.prototype, 'navigate', () => Promise.resolve())
  t.mock.method(AgentPage.prototype, 'signInSites', () =>
    Promise.resolve({ secret: [here()], other: [] }),
  )
  t.mock.method(AgentPage.prototype, 'signIn', ({ password }: { password: string }) =>
    web.signIn(password),
  )
  t.mock.method(AgentPage.prototype, 'viewNewPassword', () =>
    Promise.resolve({ origin: here(), longest: web.longest }),
  )
  t.mock.method(AgentPage.prototype, 'fillNewPassword', () => web.fill())
  const { tabs, popUp } = fakeTabs(web)
  const shownFiles: string[] = []
  const runner = new ToolRunner(
    tabs,
    {
      vault,
      desk,
      approvedFolder: join(dir, 'approved'),
      showFile: (path) => void shownFiles.push(path),
    },
    () => undefined,
  )
  const newAgent = (id: string, client: string): InstanceType<typeof Agent> =>
    new Agent({ id, name: client, folder: '~/shop', color: '#5aa9ff', client }, () => undefined)
  const agent = newAgent('agent-1', 'claude-code')
  const other = newAgent('agent-2', 'codex')
  t.after(() => {
    agent.dispose()
    other.dispose()
    runner.dispose()
    desk.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  /** Runs a tool, answering what it asks; says which questions came up. */
  const call = async (
    tool: string,
    input: object,
    answer: Exclude<LoginAnswer['type'], 'save' | 'fill'> = 'no',
    by = agent,
  ): Promise<{ text: string; isError: boolean; asked: string[] }> => {
    const questions: string[] = []
    const seen = new Set<number>()
    asked = (prompt) => {
      if (seen.has(prompt.id)) return
      seen.add(prompt.id)
      questions.push(prompt.kind)
      queueMicrotask(() => void desk.answer(prompt.id, { type: answer }))
    }
    const { content, isError = false } = await runner.run(by, tool, input)
    const text = content.map((part) => (part.type === 'text' ? part.text : '')).join('\n')
    return { text, isError, asked: questions }
  }
  /** A tool that asks nothing and works. */
  const done = async (tool: string, input: object): Promise<void> => {
    const result = await call(tool, input)
    assert.deepEqual([result.isError, result.asked], [false, []], result.text)
  }
  const approved = join(dir, 'approved')
  return { vault, desk, level, call, done, web, popUp, agent, other, runner, approved, shownFiles }
}

void test('what the person saved over an account an agent created is out of its reach', async (t) => {
  const { vault, desk, level, call, done } = setup(t)
  level.value = 'create'
  await done('open_tab', { url: site })
  await done('set_password', creating)
  const [made] = vault.list()
  assert.ok(made)
  await desk.save({ ...own, id: made.id, name: 'buyer', password: 'mine' }, false, {
    consumeDraft: false,
  })
  await call('confirm_password', { account: 'buyer', accepted: false })
  const again = await call('set_password', creating)
  assert.equal(again.isError, true, again.text)
  assert.equal(vault.reveal(made.id).password, 'mine')
})

void test('one "just this time" is one tab opened as the account, and the sign-in in it', async (t) => {
  const { vault, call, done } = setup(t)
  await vault.save(own)
  const first = await call('open_tab', { url: site, as: 'admin' }, 'now')
  assert.deepEqual([first.isError, first.asked], [false, ['use']], first.text)
  const second = await call('open_tab', { url: site, as: 'admin' })
  assert.deepEqual(second.asked, ['use'], second.text)
  await done('login', { account: 'admin', tab: 1 })
  const after = await call('login', { account: 'admin', tab: 1 })
  // The sign-in spent it, and the "no" to the second tab still stands.
  assert.match(after.text, /did not allow/)
})

void test('a sign-in that stops at a code to type is the one use', async (t) => {
  const { vault, call, web } = setup(t)
  await vault.save(own)
  await call('open_tab', { url: site })
  web.signIn = () => Promise.resolve({ end: 'needs-code' })
  assert.deepEqual((await call('login', { account: 'admin' }, 'now')).asked, ['use'])
  assert.deepEqual((await call('login', { account: 'admin' })).asked, ['use'])
})

void test('an account made under a level or a site permission keeps no grant of its own', async (t) => {
  const { level, call, done } = setup(t)
  level.value = 'create'
  await done('open_tab', { url: site })
  await done('set_password', creating)
  await done('confirm_password', { account: 'buyer', accepted: true })
  level.value = 'ask'
  assert.deepEqual((await call('login', { account: 'buyer' })).asked, ['use'])
})

void test('the agent is told why no account can be used while the vault cannot be read', async (t) => {
  const { call } = setup(t, { damaged: true })
  const result = await call('list_logins', { url: site })
  assert.equal(result.isError, true)
  assert.match(result.text, /cannot be read/)
})

const changing = { account: 'admin', change: true }

/** The person's account, with a change of password that this agent made and did not confirm. */
async function withChange(t: TestContext) {
  const tools = setup(t)
  const { id } = await tools.vault.save(own)
  await tools.call('open_tab', { url: site })
  const first = await tools.call('set_password', changing, 'now')
  assert.deepEqual([first.isError, first.asked], [false, ['change']], first.text)
  tools.level.value = 'sign-in'
  const waiting = (): string => tools.vault.reveal(id).next ?? ''
  return { ...tools, id, waiting }
}

const refused: SignIn = { end: 'refused', reason: 'wrong password' }

void test('a sign-in that began before a change says nothing of the new password', async (t) => {
  const { vault, level, call, done, web } = setup(t)
  const { id } = await vault.save(own)
  level.value = 'sign-in'
  await done('open_tab', { url: site })
  web.signIn = async () => {
    await call('set_password', changing, 'now')
    return { end: 'done' }
  }
  await done('login', { account: 'admin' })
  assert.equal(vault.reveal(id).password, own.password)
  assert.notEqual(vault.reveal(id).next, null)
})

void test('a sign-in does not settle a password that replaced the one it typed', async (t) => {
  const { vault, call, done, web, id, waiting } = await withChange(t)
  const first = waiting()
  web.signIn = async () => {
    await done('confirm_password', { account: 'admin', accepted: false })
    await call('set_password', changing, 'now')
    return { end: 'done' }
  }
  await done('login', { account: 'admin' })
  assert.equal(vault.reveal(id).password, own.password)
  assert.ok(waiting() !== '' && waiting() !== first)
})

void test('the old password working drops the new one only once its agent is gone', async (t) => {
  const { vault, desk, done, web, agent, id, waiting } = await withChange(t)
  const next = waiting()
  web.signIn = (password) => Promise.resolve(password === own.password ? { end: 'done' } : refused)
  await done('login', { account: 'admin' })
  assert.equal(waiting(), next, 'the agent that made it may still know better')
  agent.disconnect()
  desk.forget(agent.id)
  await done('login', { account: 'admin' })
  assert.deepEqual([waiting(), vault.reveal(id).discarded], ['', [next]])
})

void test('a sign-in that stops at a code proves the password it typed', async (t) => {
  const { vault, done, web, id, waiting } = await withChange(t)
  const next = waiting()
  web.signIn = () => Promise.resolve({ end: 'needs-code' })
  await done('login', { account: 'admin' })
  assert.deepEqual([vault.reveal(id).password, waiting()], [next, ''])
})

void test('a refused change spends the yes, and the refused one is kept', async (t) => {
  const { vault, call, done, id, waiting } = await withChange(t)
  const next = waiting()
  await done('confirm_password', { account: 'admin', accepted: false })
  assert.deepEqual(vault.reveal(id).discarded, [next])
  const again = await call('set_password', { ...changing, length: 12 }, 'now')
  assert.deepEqual([again.isError, again.asked], [false, ['change']], again.text)
  await done('confirm_password', { account: 'admin', accepted: true })
  assert.deepEqual(
    vault.reveal(id).discarded,
    [next, own.password],
    'a wrong "yes" or "no" loses neither',
  )
})

void test('every password set aside is kept and hidden, up to a limit that stops new ones', async (t) => {
  const { vault, call, done, waiting } = await withChange(t)
  const all = [own.password]
  for (let count = 0; count < 9; count++) {
    if (count > 0) await call('set_password', changing, 'now')
    all.push(waiting())
    await done('confirm_password', { account: 'admin', accepted: false })
  }
  assert.deepEqual(vault.passwordsOf(site).passwords, all)
  const more = await call('set_password', changing)
  assert.match(more.text, /already keeps all the other passwords it can/)
  assert.deepEqual(vault.passwordsOf(site).passwords, all)
})

void test('a new account the page got nothing of is not kept, and the same yes serves again', async (t) => {
  const { vault, call, done, web } = setup(t)
  await done('open_tab', { url: site })
  web.fill = () => Promise.resolve(null)
  const result = await call('set_password', creating, 'now')
  assert.match(result.text, /nothing was filled in/)
  assert.deepEqual(vault.list(), [])
  web.fill = () => Promise.resolve(true)
  await done('set_password', creating)
})

void test('a write of the person that fails leaves the agent its claim', async (t) => {
  const { vault, desk, level, call, done } = setup(t)
  level.value = 'create'
  await done('open_tab', { url: site })
  await done('set_password', creating)
  const [made] = vault.list()
  assert.ok(made)
  const failing = t.mock.method(vault, 'save', () => Promise.reject(new Error('disk full')))
  const form = { ...own, id: made.id, name: 'buyer', password: 'mine' }
  await assert.rejects(desk.save(form, false, { consumeDraft: false }), /disk full/)
  failing.mock.restore()
  const confirmed = await call('confirm_password', { account: 'buyer', accepted: true })
  assert.match(confirmed.text, /is saved/)
})

void test('another username does not replace an account the site may have', async (t) => {
  const { vault, level, call, done } = setup(t)
  level.value = 'create'
  await done('open_tab', { url: site })
  await done('set_password', creating)
  const again = await call('set_password', { ...creating, username: 'c@shop.test' })
  assert.equal(again.isError, true, again.text)
  assert.equal(vault.list()[0]?.username, creating.username)
})

void test('a new password the site refused once is not tried first again', async (t) => {
  const { done, web, waiting } = await withChange(t)
  const typed: string[] = []
  web.signIn = (password) => {
    typed.push(password)
    return Promise.resolve(password === own.password ? { end: 'done' } : refused)
  }
  await done('login', { account: 'admin' })
  await done('login', { account: 'admin' })
  assert.deepEqual(typed, [waiting(), own.password, own.password])
})

void test('the limit of a field is not a rule of the agent: a retry fills the same one', async (t) => {
  const { vault, call, done, web } = setup(t)
  const { id } = await vault.save(own)
  await done('open_tab', { url: site })
  web.longest = 16
  await call('set_password', changing, 'now')
  const { next } = vault.reveal(id)
  assert.equal(next?.length, 16)
  await done('set_password', changing)
  assert.equal(vault.reveal(id).next, next)
})

void test('a new password not confirmed is not written over until the site refused it', async (t) => {
  const { vault, level, call, done, web } = setup(t)
  level.value = 'create'
  await done('open_tab', { url: site })
  web.fill = () => Promise.reject(new Error('the page navigated'))
  assert.equal((await call('set_password', creating)).isError, true)
  const [made] = vault.list()
  assert.ok(made, 'an error is no proof that the page did not get it')
  const { password } = vault.reveal(made.id)
  web.fill = () => Promise.resolve(true)
  const other = await call('set_password', { ...creating, length: 12 })
  assert.equal(other.isError, true, other.text)
  assert.equal(vault.reveal(made.id).password, password)
  await done('confirm_password', { account: 'buyer', accepted: false })
  await done('set_password', { ...creating, length: 12 })
  assert.deepEqual(vault.reveal(made.id).discarded, [password])
})

void test('a confirm by nickname is about the account on the site of the tab', async (t) => {
  const { vault, desk, level, done, web, agent } = setup(t)
  level.value = 'create'
  await done('open_tab', { url: site })
  await done('set_password', creating)
  web.url = 'https://other.test/'
  await done('set_password', creating)
  await done('confirm_password', { account: 'buyer', accepted: true })
  assert.deepEqual(
    desk.claimedBy(agent).map(({ origin }) => origin),
    [site],
  )
  assert.equal(vault.list().length, 2)
})

void test('another agent is refused an unconfirmed account before anyone is asked', async (t) => {
  const { level, call, done, other } = setup(t)
  level.value = 'create'
  await done('open_tab', { url: site })
  await done('set_password', creating)
  level.value = 'ask'
  await call('open_tab', { url: site }, 'no', other)
  const result = await call('set_password', { account: 'buyer', change: true }, 'now', other)
  assert.deepEqual([result.isError, result.asked], [true, []], result.text)
})

void test('a pop-up of the tab opened as an account signs in with the same yes', async (t) => {
  const { vault, call, done, popUp } = setup(t)
  await vault.save(own)
  await call('open_tab', { url: site, as: 'admin' }, 'now')
  await done('open_tab', { url: site })
  const popup = popUp(1)
  assert.deepEqual((await call('login', { account: 'admin', tab: 2 })).asked, ['use'])
  await done('login', { account: 'admin', tab: popup })
})

void test('a tab that did not open gives the "just this time" back', async (t) => {
  const { vault, call, done, web } = setup(t)
  await vault.save(own)
  web.openFails = true
  assert.equal((await call('open_tab', { url: site, as: 'admin' }, 'now')).isError, true)
  web.openFails = false
  await done('open_tab', { url: site, as: 'admin' })
})

void test('a sign-in that cannot be recorded still signs in, and spends the one yes', async (t) => {
  const { vault, level, call, web } = await withChange(t)
  level.value = 'ask'
  const typed: string[] = []
  web.signIn = (password) => {
    typed.push(password)
    return Promise.resolve(password === own.password ? { end: 'done' } : refused)
  }
  t.mock.method(vault, 'refuseNext', () => Promise.reject(new Error('disk full')))
  t.mock.method(vault, 'signedIn', () => Promise.reject(new Error('disk full')))
  const first = await call('login', { account: 'admin' }, 'now')
  assert.deepEqual([first.isError, first.asked, typed.at(-1)], [false, ['use'], own.password])
  assert.deepEqual((await call('login', { account: 'admin' })).asked, ['use'])
})

void test('another username after a refused account gets a new password by itself', async (t) => {
  const { vault, level, done } = setup(t)
  level.value = 'create'
  await done('open_tab', { url: site })
  await done('set_password', creating)
  const [made] = vault.list()
  assert.ok(made)
  const { password } = vault.reveal(made.id)
  await done('confirm_password', { account: 'buyer', accepted: false })
  await done('set_password', { ...creating, username: 'c@shop.test' })
  const now = vault.reveal(made.id)
  assert.deepEqual([now.username, now.discarded], ['c@shop.test', [password]])
  assert.notEqual(now.password, password)
})

function folder(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'fresta-send-')))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

void test('B1 B5 B7: an upload is asked about for the frame, and the page gets a copy', async (t) => {
  const { call, desk, agent } = setup(t)
  const dir = folder(t)
  const [theirs, downloaded] = [join(dir, 'cv.pdf'), join(dir, 'export.csv')]
  writeFileSync(theirs, 'approved')
  writeFileSync(downloaded, 'its own')
  // Recorded by another name of the folder, as a link or a Windows short name is.
  symlinkSync(dir, join(dir, 'alias'), 'junction')
  agent.addDownload(join(dir, 'alias', 'export.csv'), true)
  const frame = 'https://frame.test'
  const given: string[][] = []
  t.mock.method(AgentPage.prototype, 'originOf', () => Promise.resolve(frame))
  t.mock.method(AgentPage.prototype, 'upload', (_ref: number, files: string[]) => {
    given.push(files)
    return Promise.resolve('Attach')
  })
  await call('open_tab', { url: site })
  let shown: unknown
  t.mock.method(desk, 'allowFiles', (_agent: unknown, asked: unknown) => {
    shown = asked
    return Promise.resolve('yes')
  })
  await call('upload_files', { ref: 1, paths: [downloaded, theirs] })
  assert.ok(typeof shown === 'object' && shown !== null && 'origin' in shown && 'paths' in shown)
  // Asked in its one true form: on Windows the folder for temporary files has a short name.
  assert.deepEqual([shown.origin, shown.paths], [frame, [realpathSync.native(theirs)]])
  const [[first, second] = []] = given
  assert.ok(first !== undefined && first !== downloaded, 'its own download goes as a copy too')
  assert.ok(second !== undefined && second !== theirs)
  writeFileSync(downloaded, 'swapped after the page got it')
  assert.equal(readFileSync(first, 'utf8'), 'its own')
  writeFileSync(theirs, 'swapped after the yes')
  assert.equal(readFileSync(second, 'utf8'), 'approved')
})

void test('B6: a file swapped or turned into a link after the question is not sent', async (t) => {
  const dir = folder(t)
  const approved = new ApprovedFiles(join(dir, 'copies'))
  const secret = join(dir, 'secret')
  writeFileSync(secret, 'secret')
  const first = join(dir, 'first')
  writeFileSync(first, 'fine')
  const approve = async (path: string) => ({
    path: await fileToSend(path),
    stamp: await contentStamp(path),
  })
  // New dates, as opening a file to look at it gives it on macOS, are no new content.
  writeFileSync(secret, 'secret')
  const looked = await approve(secret)
  utimesSync(secret, new Date(0), new Date(0))
  const [copy = ''] = await approved.copy([looked])
  assert.equal(readFileSync(copy, 'utf8'), 'secret')
  approved.clear()
  for (const swap of [
    (path: string) => {
      writeFileSync(path, 'SHOWN')
    },
    (path: string) => {
      rmSync(path)
      symlinkSync(secret, path)
    },
  ]) {
    const path = join(dir, 'shown')
    rmSync(path, { force: true })
    writeFileSync(path, 'shown')
    const files = [await approve(first), await approve(path)]
    swap(path)
    await assert.rejects(approved.copy(files), /changed, so it was not sent/)
    assert.deepEqual(readdirSync(join(dir, 'copies')), [], 'no part of a copy stays')
  }
})

void test('A1: a download written over after it arrived is asked about', async (t) => {
  const { call, agent } = setup(t)
  const path = join(folder(t), 'export.csv')
  writeFileSync(path, 'its own')
  agent.addDownload(path, true)
  await call('wait_for_download', {})
  writeFileSync(path, 'private')
  t.mock.method(AgentPage.prototype, 'originOf', () => Promise.resolve(site))
  await call('open_tab', { url: site })
  const result = await call('upload_files', { ref: 1, paths: [path] })
  assert.deepEqual([result.isError, result.asked], [true, ['files']], result.text)
})

void test('A2: a relative path is refused before any question', async (t) => {
  const { call } = setup(t)
  await call('open_tab', { url: site })
  // It is there from the folder this test runs in, which is not the one of the agent.
  const result = await call('upload_files', { ref: 1, paths: ['package.json'] })
  assert.deepEqual([result.isError, result.asked], [true, []])
  assert.match(result.text, /not an absolute path/)
})

void test('B8: a missing file, a folder or no access is said before any question', async (t) => {
  const { call } = setup(t)
  const dir = folder(t)
  mkdirSync(join(dir, 'sub'))
  writeFileSync(join(dir, 'locked'), 'x', { mode: 0o000 })
  await call('open_tab', { url: site })
  const cases = [
    ['nothing', /does not exist/],
    ['sub', /folder cannot be sent/],
    // The superuser, and Windows, read it all the same.
    ...(process.getuid?.() ? [['locked', /no access/] as const] : []),
  ] as const
  for (const [name, why] of cases) {
    const result = await call('upload_files', { ref: 1, paths: [join(dir, name)] })
    assert.deepEqual([result.isError, result.asked], [true, []], name)
    assert.match(result.text, why)
  }
})

void test('C7: a tab is the agent doing until the person uses it, pop-ups included', async (t) => {
  const { done, popUp, runner } = setup(t)
  await done('open_tab', { url: site })
  assert.equal(runner.driverOf(1), 'agent-1')
  await done('release_tab', { tab: 1 })
  assert.equal(runner.driverOf(1), 'agent-1', 'given away, but nobody has used it yet')
  runner.touched(1)
  assert.equal(runner.driverOf(1), undefined)
  assert.equal(runner.driverOf(popUp(1)), undefined, 'a pop-up of what the person did')
  assert.equal(runner.driverOf(99), undefined)
})

void test('B6: a pop-up keeps who drove its opener when it opened', async (t) => {
  const { done, popUp, runner } = setup(t)
  await done('open_tab', { url: site })
  const child = popUp(1)
  runner.opened(child, 1)
  runner.touched(1)
  assert.equal(runner.driverOf(child), 'agent-1')
})

void test('S2: the card shows the private copy that is sent, and a no removes it', async (t) => {
  const { call, desk, approved, shownFiles } = setup(t)
  const path = join(folder(t), 'cv.pdf')
  t.mock.method(AgentPage.prototype, 'originOf', () => Promise.resolve(site))
  const given: string[] = []
  t.mock.method(AgentPage.prototype, 'upload', (_ref: number, [copy = '']: string[]) => {
    given.push(readFileSync(copy, 'utf8'))
    return Promise.resolve('Attach')
  })
  await call('open_tab', { url: site })
  const seen: string[] = []
  let type: 'now' | 'no' = 'now'
  t.mock.method(desk, 'allowFiles', async (...asked: Parameters<LoginDesk['allowFiles']>) => {
    // Swapped while the question is up, to be looked at, and swapped back before the yes.
    writeFileSync(path, 'innocent')
    const answered = LoginDesk.prototype.allowFiles.apply(desk, asked)
    const id = desk.prompt?.id ?? 0
    desk.showFile(id, 0)
    seen.push(readFileSync(shownFiles.at(-1) ?? '', 'utf8'))
    writeFileSync(path, 'private')
    await desk.answer(id, { type })
    return answered
  })
  writeFileSync(path, 'private')
  await call('upload_files', { ref: 1, paths: [path] })
  assert.deepEqual([seen, given], [['private'], ['private']])
  const kept = readdirSync(approved)
  type = 'no'
  writeFileSync(path, 'another')
  await call('upload_files', { ref: 1, paths: [path] })
  // The removal goes on by itself: waited for, never forever.
  const until = performance.now() + 5000
  while (readdirSync(approved).length > kept.length) {
    assert.ok(performance.now() < until, 'the refused copies stayed')
    await new Promise(setImmediate)
  }
  assert.equal(given.length, 1)
})

void test('S5: the page is the agent doing again right before each input', async () => {
  const done: string[] = []
  const page = new AgentPage(
    {
      debugger: {
        on: () => undefined,
        attach: () => undefined,
        isAttached: () => true,
        sendCommand: (method) => {
          if (method.startsWith('Input.')) done.push('input')
          return Promise.resolve({})
        },
      },
      loadURL: () => Promise.resolve(),
      isDestroyed: () => false,
      isLoading: () => false,
      isLoadingMainFrame: () => false,
    },
    { title: 'Claude', color: '#5aa9ff', paused: false, doing: null },
    () => false,
    {},
    () => void done.push('agent'),
  )
  await page.do(async () => {
    // The step waited, and the person used the tab meanwhile.
    done.push('person')
    await page.press('Tab')
  })
  assert.deepEqual(done.slice(done.indexOf('person'), done.indexOf('input') + 1), [
    'person',
    'agent',
    'input',
  ])
})
