/** What an agent gets through its tools: the real desk and vault, with no page behind them. */
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs, {
  existsSync,
  statSync,
  renameSync,
  openSync,
  closeSync,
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
import { registerHooks, syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { SignIn } from '../src/main/agents/sign-in.ts'
import type { ToolPage, ToolTabs } from '../src/main/agents/run-tool.ts'
import type { TabAccount } from '../src/main/profile-context.ts'
import { Agent } from '../src/main/agents/agents.ts'
import { ApprovedFiles, contentStamp, fileToSend } from '../src/main/agents/approved-files.ts'
import { PersonHasControl } from '../src/main/agents/agent-error.ts'
import { authorOf, DownloadStarts, type PageAuthors } from '../src/main/download-starts.ts'
import type { DownloadPage } from '../src/main/downloads.ts'
import { LoginDesk } from '../src/main/vault/login-desk.ts'
import { Vault, type Cipher } from '../src/main/vault/vault.ts'
import type { LoginAnswer, LoginPrompt } from '../src/shared/logins.ts'
import type { AgentAccounts } from '../src/shared/settings.ts'
import { MARKED, markOf } from './mark.ts'
import { trySymlinkFile } from './symlink.ts'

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
  /** What Electron says of the tab. */
  events: EventEmitter
  openFails: boolean
  /** The sign-in of its own that each opened tab was given. */
  apart: (string | undefined)[]
}

/** Tabs with no page in them. A pop-up is a tab that another one opened. */
function fakeTabs(web: Site) {
  const owners = new Map<number, string>()
  const temporary = new Map<number, TabAccount>()
  const openers = new Map<number, number>()
  const closed = new Set<number>()
  // It can be listened to for anything, as the page of Electron can.
  const page: ToolPage & Pick<EventEmitter, 'on'> = {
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
    once: web.events.once.bind(web.events),
    reload: () => undefined,
    navigationHistory: {
      canGoBack: () => true,
      canGoForward: () => false,
      getActiveIndex: () => 1,
      getAllEntries: () => [
        { url: `${site}/file`, title: '' },
        { url: `${site}/`, title: '' },
      ],
      goBack: () => undefined,
      goForward: () => undefined,
    },
    on: web.events.on.bind(web.events),
    session: { fetch: () => Promise.reject(new Error('no network')) },
  }
  let opened = 0
  const add = (owner: string): number => {
    const id = ++opened
    owners.set(id, owner)
    return id
  }
  const tabs: ToolTabs = {
    ownerOf: (id) => owners.get(id),
    ownedBy: (agentId) => [...owners].filter(([, owner]) => owner === agentId).map(([id]) => id),
    accountOf: (id) => temporary.get(id),
    openerOf: (id) => openers.get(id),
    stateOf: (id) =>
      closed.has(id)
        ? undefined
        : { url: web.url, title: 'Shop', account: null, error: null, loading: false },
    contentsOf: () => page,
    isOnScreen: () => false,
    isLastSeen: () => false,
    isAdBlockHostAllowed: () => false,
    openFor: (agentId, account) => {
      if (web.openFails) return Promise.reject(new Error('no window'))
      web.apart.push(account?.id)
      const id = add(agentId)
      if (account?.isTemporary) temporary.set(id, account)
      return Promise.resolve(id)
    },
    close: (id) => {
      owners.delete(id)
      closed.add(id)
    },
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
    events: new EventEmitter(),
    openFails: false,
    apart: [],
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
  const stepped = t.mock.method(
    AgentPage.prototype,
    'do',
    <T>(step: () => Promise<T>): Promise<T> => step(),
  )
  t.mock.method(AgentPage.prototype, 'navigate', (_url: string, starting?: () => void) => {
    starting?.()
    return Promise.resolve()
  })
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
  // The browser's own folder, given to it by way of a link, with the copies inside as in the app.
  const data = join(dir, 'data')
  const approved = join(data, 'approved')
  mkdirSync(data)
  symlinkSync(data, join(dir, 'data-link'), 'junction')
  const runner = new ToolRunner(
    tabs,
    {
      vault,
      desk,
      dataFolder: join(dir, 'data-link'),
      approvedFolder: approved,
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
    answer: Exclude<LoginAnswer['type'], 'save' | 'fill'> | 'later' = 'no',
    by = agent,
  ): Promise<{ text: string; isError: boolean; asked: string[] }> => {
    const questions: string[] = []
    const seen = new Set<number>()
    asked = (prompt) => {
      if (seen.has(prompt.id)) return
      seen.add(prompt.id)
      questions.push(prompt.kind)
      if (answer !== 'later') {
        queueMicrotask(() => void desk.answer(prompt.id, { type: answer }))
      }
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
  return {
    tabs,
    data,
    vault,
    desk,
    level,
    call,
    done,
    web,
    popUp,
    agent,
    other,
    newAgent,
    runner,
    approved,
    shownFiles,
    stepped,
  }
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

void test('a session name gives each agent cookies of its own, and the same ones back', async (t) => {
  const { call, web, newAgent } = setup(t)
  // As one of another profile could be: the same id, and still not the same cookies.
  const twin = newAgent('agent-1', 'claude-code')
  for (const by of [undefined, twin, undefined]) {
    await call('open_tab', { session: 'buyer' }, 'no', by)
  }
  const [mine, theirs, again] = web.apart
  assert.ok(mine !== undefined && theirs !== undefined)
  assert.notEqual(theirs, mine)
  assert.equal(again, mine)
  // Nothing of it comes from what another run or another profile would repeat.
  assert.doesNotMatch(mine, /agent|buyer/)

  // Released, a tab takes every tab of the agent on its cookies with it: the name starts empty.
  assert.match((await call('release_tab', { tab: 1 })).text, /Tabs 1, 3 are now the person's/)
  assert.equal((await call('read_page', { tab: 3 })).isError, true)
  await call('open_tab', { session: 'buyer' })
  assert.notEqual(web.apart[3], mine)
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

void test('an agent can change the password of an account saved with a name of two lines', async (t) => {
  const { vault, call } = setup(t)
  const saved = { name: 'ad\nmin', username: 'ana\t@shop.test' }
  const { id } = await vault.save({ ...own, ...saved })
  await call('open_tab', { url: site })
  const input = { account: saved.name, username: saved.username, change: true }
  const changed = await call('set_password', input, 'now')
  assert.equal(changed.isError, false, changed.text)
  assert.notEqual(vault.reveal(id).next, null)
})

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

void test('no file of the browser itself is sent or written over, however it is named', async (t) => {
  const { call, desk, data } = setup(t)
  const mine = join(data, 'Café')
  const secret = join(mine, 'history.json')
  mkdirSync(mine)
  writeFileSync(secret, 'history')
  const outside = folder(t)
  symlinkSync(mine, join(outside, 'folder'), 'junction')
  // A folder of it that is a link to elsewhere, as one moved to another disk.
  symlinkSync(folder(t), join(data, 'moved'), 'junction')
  writeFileSync(join(data, 'moved', 'cookies'), 'cookies')
  const names = [
    secret,
    join(outside, 'folder', 'history.json'),
    join(data, 'moved', 'cookies'),
    // Nothing there, a folder and the data folder itself get the same answer as a file.
    join(mine, 'nothing'),
    join(outside, 'folder', 'nothing'),
    mine,
    data,
  ]
  if (trySymlinkFile(secret, join(outside, 'file'))) names.push(join(outside, 'file'))
  if (trySymlinkFile(join(mine, 'nothing'), join(outside, 'dangling'))) {
    names.push(join(outside, 'dangling'))
  }
  // As a disk that takes these for the same name does.
  for (const other of [secret.toUpperCase(), secret.normalize('NFD')]) {
    if (existsSync(other)) names.push(other)
  }
  // A file the browser holds open, by its number. macOS answers with the name of the file in place
  // of the number, so it is given the number as its name.
  const held = openSync(secret, 'r')
  t.after(() => {
    closeSync(held)
  })
  renameSync(secret, join(mine, String(held)))
  writeFileSync(secret, 'history')
  const { dev, ino } = statSync(secret)
  for (const special of [`/dev/fd/${held}`, `/.vol/${dev}/${ino}`]) {
    if (existsSync(special)) names.push(special)
  }
  // "Always on this site", or the question turned off.
  const allowed = t.mock.method(desk, 'maySend', () => true)
  const upload = t.mock.method(AgentPage.prototype, 'upload', () => Promise.resolve('Attach'))
  t.mock.method(AgentPage.prototype, 'originOf', () => Promise.resolve(site))
  await call('open_tab', { url: site })
  for (const level of [true, false]) {
    allowed.mock.mockImplementation(() => level)
    for (const path of names) {
      const result = await call('upload_files', { ref: 1, paths: [path] }, 'now')
      assert.deepEqual([result.isError, result.asked], [true, []], path)
      assert.equal(
        result.text,
        `"${path}" cannot be sent: there is no such file or folder, or it is one of the browser's own. Give the absolute path of a file.`,
      )
    }
  }
  assert.equal(upload.mock.callCount(), 0)
  const saves = [data, mine, join(data, 'moved'), join(outside, 'folder')].map((into) =>
    join(into, 'shot.png'),
  )
  // A stream of the data folder, which is no file in it.
  if (process.platform === 'win32') saves.push(`${data}:shot.png`)
  for (const path of saves) {
    const result = await call('screenshot', { save_to: path })
    assert.equal(
      result.text,
      `"${path}" cannot be saved: there is no such file or folder, or it is one of the browser's own.`,
    )
    assert.equal(existsSync(path), false)
  }
})

void test(
  'Windows: a file of the browser is not sent through network sharing',
  { skip: process.platform !== 'win32' && 'needs Windows' },
  async (t) => {
    const [data, outside] = [folder(t), folder(t)].map((dir) => realpathSync.native(dir))
    assert.ok(data !== undefined && outside !== undefined)
    const [secret, plain] = [join(data, 'history.json'), join(outside, 'cv.txt')]
    writeFileSync(secret, 'history')
    writeFileSync(plain, 'plain')
    const shared = (path: string): string => `\\\\localhost\\${path.replace(':', '$')}`
    if (!existsSync(shared(secret))) {
      // CI has the share: there, not reaching it is a failure, not a pass with nothing proved.
      assert.equal(process.env['CI'], undefined, 'the share of this drive cannot be reached')
      t.skip('the share of this drive on localhost cannot be reached: nothing is proved')
      return
    }
    const identity = (path: string): string => {
      const { dev, ino } = statSync(path, { bigint: true })
      return `${dev}:${ino}`
    }
    t.diagnostic(`data folder: local ${identity(data)}, shared ${identity(shared(data))}`)
    // Ordinary files go this way, so a refusal is about whose the file is.
    assert.equal(readFileSync(await fileToSend(shared(plain), data), 'utf8'), 'plain')
    await assert.rejects(fileToSend(shared(secret), data), /one of the browser's own/)
  },
)

void test('B6: a file swapped or turned into a link after the question is not sent', async (t) => {
  const dir = folder(t)
  const approved = new ApprovedFiles(join(dir, 'copies'))
  const secret = join(dir, 'secret')
  writeFileSync(secret, 'secret')
  const first = join(dir, 'first')
  writeFileSync(first, 'fine')
  mkdirSync(join(dir, 'own'))
  const approve = async (path: string) => ({
    path: await fileToSend(path, join(dir, 'own')),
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
  const result = await call('upload_files', { ref: 1, paths: [path] }, 'now')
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
    ['nothing', /no such file/],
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

/** Each tool, with a step of it during which the person takes the tab. */
const midStep: [string, object, (t: TestContext, take: () => void) => void][] = [
  [
    'read_page',
    {},
    (t, take) => {
      t.mock.method(AgentPage.prototype, 'read', () => {
        take()
        return Promise.resolve('balance 42')
      })
    },
  ],
  [
    'page_problems',
    {},
    (t, take) => {
      t.mock.method(AgentPage.prototype, 'takeProblems', () => {
        take()
        return [`no balance at ${site}/private`]
      })
    },
  ],
  [
    'list_logins',
    {},
    (t, take) => {
      t.mock.method(AgentPage.prototype, 'signInSites', () => {
        take()
        return Promise.resolve({ secret: [site], other: [] })
      })
    },
  ],
  [
    'set_password',
    creating,
    (t, take) => {
      t.mock.method(AgentPage.prototype, 'viewNewPassword', () => {
        take()
        return Promise.resolve({ origin: site, longest: null })
      })
    },
  ],
]

void test('a tab given to the person during a step says nothing of it, and asks nothing', async (t) => {
  for (const [tool, input, during] of midStep) {
    await t.test(tool, async (t) => {
      const { vault, call, done, runner, agent } = setup(t)
      await vault.save(own)
      await done('open_tab', { url: site })
      during(t, () => runner.release(1, agent))
      const result = await call(tool, input)
      assert.deepEqual([result.isError, result.asked], [true, []], result.text)
      assert.match(result.text, /no longer yours/)
      assert.doesNotMatch(result.text, /shop\.test|balance|admin/)
    })
  }
})

void test('a tab given to the person and then closed during a step still says nothing', async (t) => {
  const { call, done, runner, agent, tabs } = setup(t)
  await done('open_tab', { url: site })
  t.mock.method(AgentPage.prototype, 'read', () => {
    runner.release(1, agent)
    tabs.close(1)
    return Promise.resolve('balance 42')
  })
  const result = await call('read_page', {})
  assert.equal(result.isError, true)
  assert.match(result.text, /no longer yours/)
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

void test('a tab given to the person, and its pop-up, stay theirs once closed', async (t) => {
  const { done, popUp, runner, tabs } = setup(t)
  await done('open_tab', { url: site })
  await done('open_tab', { url: site })
  await done('release_tab', { tab: 1 })
  const child = popUp(1)
  runner.opened(child, 1)
  tabs.close(1)
  assert.deepEqual(
    [1, child, 2].map((tab) => runner.isGiven(tab)),
    [true, true, false],
  )
})

void test('the cards about a tab go as it is given to the person, and its downloads stay', async (t) => {
  const { vault, desk, runner, agent, call, done } = setup(t)
  const login = await vault.save(own)
  await done('open_tab', { url: site })
  await done('open_tab', { url: site })
  // From here on the person answers no card.
  await call('list_tabs', {}, 'later')
  const waits = [
    desk.allow(agent, login, 60_000, { tabId: 1 }),
    desk.allowChange(agent, login, 60_000, { tabId: 1 }),
    desk.allowFiles(agent, { origin: site, paths: ['/cv.pdf'] }, 60_000, { tabId: 1 }),
    // Asked from a tab the agent keeps too: it still waits there.
    desk.allowFiles(agent, { origin: site, paths: ['/id.pdf'] }, 60_000, { tabId: 1 }),
    desk.allowFiles(agent, { origin: site, paths: ['/id.pdf'] }, 60_000, { tabId: 2 }),
  ]
  // This desk lets agents download from any site: here it asks.
  t.mock.method(desk, 'mayDownload', () => false)
  const file = desk.allowDownload(
    agent,
    { origin: site, name: 'a.csv', isRetry: false },
    {
      tabId: 1,
    },
  )
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const waited = async (): Promise<string> => {
    const waiting = call('wait_for_download', { seconds: 1 }, 'later')
    await new Promise(setImmediate)
    now += 1000
    t.mock.timers.tick(1000)
    return (await waiting).text
  }
  assert.match(await waited(), /waits for the person/)
  await call('release_tab', { tab: 1 }, 'later')
  // Looked at first: a card left up would keep its call waiting.
  assert.deepEqual(
    desk.pendingAgentPrompts().map(({ tabId }) => tabId),
    [2, 1],
  )
  assert.deepEqual(await Promise.all(waits.slice(0, 3)), ['closed', 'closed', 'closed'])
  assert.match(await waited(), /No download finished/)
  desk.forget(agent.id)
  await Promise.all([...waits, file])
  assert.equal(runner.isGiven(2), false)
})

void test('a tab given to the person keeps the copies that another call asks about', async (t) => {
  const { desk, runner, agent, call, done } = setup(t)
  const path = join(folder(t), 'cv.pdf')
  writeFileSync(path, 'mine')
  t.mock.method(AgentPage.prototype, 'originOf', () => Promise.resolve(site))
  const got: string[] = []
  t.mock.method(AgentPage.prototype, 'upload', (_ref: number, [copy = '']: string[]) => {
    got.push(readFileSync(copy, 'utf8'))
    return Promise.resolve('Attach')
  })
  await done('open_tab', { url: site })
  await done('open_tab', { url: site })
  const copy: unknown = Reflect.get(ApprovedFiles.prototype, 'copy')
  const both = Promise.withResolvers<boolean>()
  const copied = t.mock.method(
    ApprovedFiles.prototype,
    'copy',
    async function (this: ApprovedFiles, ...args: Parameters<ApprovedFiles['copy']>) {
      assert.ok(typeof copy === 'function')
      const made: unknown = await Reflect.apply(copy, this, args)
      await both.promise
      assert.ok(Array.isArray(made))
      return made.map(String)
    },
  )
  const asked = t.mock.method(desk, 'allowFiles', () => Promise.resolve('yes' as const))
  const joined = t.mock.method(desk, 'hasRefusedFiles')
  const upload = (tab: number) => call('upload_files', { ref: 1, paths: [path], tab })
  const given = upload(1)
  const kept = upload(2)
  // Asked right before a call takes the copies of its question: both wait for them as the tab goes.
  while (joined.mock.callCount() < 2) await new Promise(setImmediate)
  runner.release(1, agent)
  both.resolve(true)
  const results = await Promise.all([given, kept])
  assert.deepEqual(
    results.map(({ isError }) => isError),
    [true, false],
  )
  // Removed with the tab that was given, it would have had to be made again.
  const made = copied.mock.calls.filter(({ arguments: [files] }) => files.length > 0)
  assert.deepEqual([asked.mock.callCount(), made.length, got], [1, 1, ['mine']])
})

void test('a new password refused because the person has the tab is not saved as used', async (t) => {
  const { vault, call, done, web } = setup(t)
  await done('open_tab', { url: site })
  const taken = (): Promise<never> => Promise.reject(new PersonHasControl())
  web.fill = taken
  assert.equal((await call('set_password', creating, 'now')).isError, true)
  assert.deepEqual(vault.list(), [])
  // One already tried may be in the site: it stays.
  web.fill = () => Promise.resolve(true)
  await call('set_password', creating, 'now')
  const [made] = vault.list()
  assert.ok(made)
  const { password } = vault.reveal(made.id)
  web.fill = taken
  await call('set_password', creating, 'now')
  assert.equal(vault.reveal(made.id).password, password)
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
  const marks: string[] = []
  const copies: number[] = []
  let type: 'now' | 'no' = 'now'
  t.mock.method(desk, 'allowFiles', async (...asked: Parameters<LoginDesk['allowFiles']>) => {
    // Swapped while the question is up, to be looked at, and swapped back before the yes.
    writeFileSync(path, 'innocent')
    const answered = LoginDesk.prototype.allowFiles.apply(desk, asked)
    const id = desk.prompt?.id ?? 0
    desk.showFile(id, 0)
    const copy = shownFiles.at(-1) ?? ''
    seen.push(readFileSync(copy, 'utf8'))
    marks.push(markOf(copy))
    copies.push(readdirSync(approved).length)
    writeFileSync(path, 'private')
    await desk.answer(id, { type })
    return answered
  })
  writeFileSync(path, 'private')
  await call('upload_files', { ref: 1, paths: [path] })
  assert.deepEqual([seen, given, copies], [['private'], ['private'], [1]])
  assert.match(marks[0] ?? '', MARKED)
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
  // The "no" still stands: nothing is copied to be told so again.
  t.mock.method(ApprovedFiles.prototype, 'copy', () => assert.fail('copied after a no'))
  writeFileSync(path, 'another')
  assert.match((await call('upload_files', { ref: 1, paths: [path] })).text, /did not allow/)
  assert.equal(given.length, 1)
})

void test('n3: no copy stays when the page does not take the file', async (t) => {
  const { call, approved } = setup(t)
  const path = join(folder(t), 'cv.pdf')
  writeFileSync(path, 'mine')
  t.mock.method(AgentPage.prototype, 'originOf', () => Promise.resolve(site))
  t.mock.method(AgentPage.prototype, 'upload', () => Promise.reject(new Error('page gone')))
  await call('open_tab', { url: site })
  const result = await call('upload_files', { ref: 1, paths: [path] }, 'now')
  assert.deepEqual([result.isError, result.asked], [true, ['files']], result.text)
  assert.deepEqual(readdirSync(approved), [])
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

void test('bringing an element into view is acting, with no input sent', async () => {
  const did: string[] = []
  const page = new AgentPage(
    {
      debugger: {
        on: () => undefined,
        attach: () => undefined,
        isAttached: () => true,
        sendCommand: (method, params) => {
          if (method.startsWith('Input.')) did.push('input')
          if (method === 'Page.getFrameTree') {
            const frame = { id: 'm', securityOrigin: site }
            return Promise.resolve({ frameTree: { frame } })
          }
          if (method === 'Page.createIsolatedWorld') {
            return Promise.resolve({ executionContextId: 1 })
          }
          const script = JSON.stringify(params)
          const line = { text: '[1] select "Country"', refs: [1] }
          const value = script.includes('.readFrame(')
            ? { text: line.text, lines: [line], refCount: 1, frames: [] }
            : script.includes('.locate(')
              ? {
                  x: 1,
                  y: 1,
                  rect: { left: 0, top: 0, width: 2, height: 2 },
                  label: 'Country',
                  kind: 'select',
                  coveredBy: null,
                  toggle: null,
                }
              : 0
          return Promise.resolve({ result: { value } })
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
    () => void did.push('agent'),
  )
  await page.do(() => page.read())
  assert.deepEqual(did, [])
  await assert.rejects(
    page.do(() => page.click(1)),
    /select_option/,
  )
  assert.deepEqual(did, ['agent'])
})

void test('two calls of one question do not share the copies', async (t) => {
  const { call, desk } = setup(t)
  const path = join(folder(t), 'cv.pdf')
  writeFileSync(path, 'mine')
  t.mock.method(AgentPage.prototype, 'originOf', () => Promise.resolve(site))
  const removed = Promise.withResolvers<boolean>()
  const discard: unknown = Reflect.get(ApprovedFiles.prototype, 'discard')
  t.mock.method(
    ApprovedFiles.prototype,
    'discard',
    async function (this: ApprovedFiles, copies: readonly string[]) {
      assert.ok(typeof discard === 'function')
      await Reflect.apply(discard, this, [copies])
      removed.resolve(true)
    },
  )
  const got: string[] = []
  let uploads = 0
  t.mock.method(AgentPage.prototype, 'upload', async (_ref: number, [copy = '']: string[]) => {
    if (uploads++ === 0) throw new Error('page gone')
    // The copies of the call that failed are gone by now.
    await removed.promise
    got.push(readFileSync(copy, 'utf8'))
    return 'Attach'
  })
  await call('open_tab', { url: site })
  let calls = 0
  const both = Promise.withResolvers<boolean>()
  t.mock.method(desk, 'allowFiles', async () => {
    if (++calls === 2) both.resolve(true)
    await both.promise
    return 'yes' as const
  })
  await Promise.all([1, 2].map(() => call('upload_files', { ref: 1, paths: [path] })))
  assert.deepEqual(got, ['mine'])
})

void test('a copy the disk cannot mark is not sent, and the error names no private folder', async (t) => {
  const { call, approved } = setup(t)
  const path = join(folder(t), 'cv.pdf')
  writeFileSync(path, 'mine')
  t.mock.method(AgentPage.prototype, 'originOf', () => Promise.resolve(site))
  const fail = (): never => {
    throw Object.assign(new Error(`ENOTSUP: ${approved}`), { code: 'ENOTSUP' })
  }
  // What reaches the page is not what this tests.
  t.mock.method(AgentPage.prototype, 'upload', () => Promise.resolve('Resume'))
  const { writeFile: write } = fs.promises
  t.mock.method(childProcess, 'execFile', fail)
  t.mock.method(fs.promises, 'writeFile', async (...args: Parameters<typeof write>) => {
    if (typeof args[0] === 'string' && args[0].endsWith(':Zone.Identifier')) fail()
    await write(...args)
  })
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  await call('open_tab', { url: site })
  const result = await call('upload_files', { ref: 1, paths: [path] }, 'now')
  // Linux has no mark to write, so there is none to fail.
  const isMarking = process.platform !== 'linux'
  assert.equal(result.isError, isMarking, result.text)
  assert.equal(/"cv.pdf" was not sent/.test(result.text), isMarking, result.text)
  assert.equal(result.text.includes(approved), false, result.text)
})

void test('copies whose yes no call collects are removed when the yes ends', async (t) => {
  const { call, desk, approved } = setup(t)
  const path = join(folder(t), 'cv.pdf')
  writeFileSync(path, 'mine')
  t.mock.method(AgentPage.prototype, 'originOf', () => Promise.resolve(site))
  await call('open_tab', { url: site })
  // The person answers only after the call gave up waiting.
  t.mock.method(desk, 'allowFiles', (...asked: Parameters<LoginDesk['allowFiles']>) => {
    const [agent, files, , target, card] = asked
    const waiting = LoginDesk.prototype.allowFiles.call(desk, agent, files, 0, target, card)
    t.mock.timers.tick(0)
    return waiting
  })
  const uploading = call('upload_files', { ref: 1, paths: [path] }, 'later')
  const upload: { isOver: boolean } = { isOver: false }
  void uploading.finally(() => (upload.isOver = true))
  while (!upload.isOver) {
    await new Promise(setImmediate)
    t.mock.timers.tick(1)
  }
  assert.match((await uploading).text, /not answered yet/)
  assert.equal(await desk.answer(desk.prompt?.id ?? 0, { type: 'now' }), true)
  await new Promise(setImmediate)
  assert.equal(readdirSync(approved).length, 1)
  t.mock.timers.tick(5 * 60_000)
  const until = performance.now() + 5000
  while (readdirSync(approved).length > 0) {
    assert.ok(performance.now() < until, 'the copies stayed')
    await new Promise(setImmediate)
  }
})

void test('the end of an uncollected yes leaves the copies a later card shows', async (t) => {
  const { call, desk, approved } = setup(t)
  const path = join(folder(t), 'cv.pdf')
  writeFileSync(path, 'mine')
  t.mock.method(AgentPage.prototype, 'originOf', () => Promise.resolve(site))
  await call('open_tab', { url: site })
  // No call waits for an answer: each gives up at once, with its card up.
  t.mock.method(desk, 'allowFiles', (...asked: Parameters<LoginDesk['allowFiles']>) => {
    const [agent, files, , target, card] = asked
    const waiting = LoginDesk.prototype.allowFiles.call(desk, agent, files, 0, target, card)
    t.mock.timers.tick(0)
    return waiting
  })
  const upload = async (): Promise<string> => {
    let text: string | undefined
    void call('upload_files', { ref: 1, paths: [path] }, 'later').then((done) => {
      text = done.text
    })
    while (text === undefined) {
      await new Promise(setImmediate)
      t.mock.timers.tick(1)
    }
    return text
  }
  assert.match(await upload(), /not answered yet/)
  await desk.answer(desk.prompt?.id ?? 0, { type: 'now' })
  await new Promise(setImmediate)
  // The yes is too old to serve, and its timer has yet to run: the question goes up again.
  const later = Date.now() + 5 * 60_000
  t.mock.method(Date, 'now', () => later)
  assert.match(await upload(), /not answered yet/)
  const discarded = t.mock.method(ApprovedFiles.prototype, 'discard')
  t.mock.timers.tick(5 * 60_000)
  assert.equal(desk.prompt?.kind, 'files')
  assert.equal(discarded.mock.callCount(), 0)
  assert.equal(readdirSync(approved).length, 1)
})

void test('what a tab does as its agent closes it is the agent doing', async (t) => {
  const { done, runner } = setup(t)
  await done('open_tab', { url: site })
  runner.touched(1)
  await done('close_tab', { tab: 1 })
  assert.equal(runner.driverOf(1), 'agent-1')
})

/** A watched page whose person presses in it, and so takes it, when `isPress` says. */
function takenAt(
  isPress: (method: string, params: string) => boolean,
  answerOf: (script: string) => unknown = () => undefined,
) {
  const did: string[] = []
  const driver = { title: 'Claude', color: '#5aa9ff', paused: false, doing: null }
  let emit: (method: string, params: object) => void = () => undefined
  type Listener = (event: unknown, method: string, params: unknown, sessionId?: string) => void
  function on(event: 'detach', listener: () => void): void
  function on(event: 'message', listener: Listener): void
  function on(event: 'detach' | 'message', listener: Listener): void {
    if (event === 'message')
      emit = (method, params) => {
        listener({}, method, params)
      }
  }
  const page = new AgentPage(
    {
      debugger: {
        on,
        attach: () => undefined,
        isAttached: () => true,
        sendCommand: (method, params) => {
          const script = JSON.stringify(params)
          if (method.startsWith('Input.')) did.push('input')
          if (method === 'DOM.setFileInputFiles' || script.includes('.fillNewPassword(')) {
            did.push('written')
          }
          if (!driver.paused && isPress(method, script)) {
            driver.paused = true
            did.push('person')
          }
          if (method === 'Page.getFrameTree') {
            return Promise.resolve({ frameTree: { frame: { id: 'm', securityOrigin: site } } })
          }
          if (method === 'Page.createIsolatedWorld') {
            return Promise.resolve({ executionContextId: 1 })
          }
          const size = { width: 800, height: 600 }
          if (method === 'Page.getLayoutMetrics') {
            return Promise.resolve({ cssLayoutViewport: { clientWidth: 800, clientHeight: 600 } })
          }
          if (script.includes('mouseReleased')) {
            queueMicrotask(() => {
              emit('Page.fileChooserOpened', { backendNodeId: 5, frameId: 'm' })
            })
          }
          const line = '[1] input:file "Resume"'
          const value = script.includes('.readFrame(')
            ? { text: line, lines: [{ text: line, refs: [1] }], refCount: 1, frames: [] }
            : script.includes('.viewNewPassword(')
              ? { origin: site, current: false, longest: null }
              : script.includes('.locate(')
                ? {
                    ...size,
                    x: 1,
                    y: 1,
                    rect: { left: 0, top: 0, ...size },
                    kind: 'file',
                    label: 'Resume',
                    coveredBy: null,
                    toggle: null,
                  }
                : 0
          return Promise.resolve({ result: { value: answerOf(script) ?? value } })
        },
      },
      loadURL: () => {
        did.push('load')
        return Promise.resolve()
      },
      isDestroyed: () => false,
      isLoading: () => false,
      isLoadingMainFrame: () => false,
    },
    driver,
    () => true,
    {},
    () => void did.push('agent'),
  )
  const after = (): string[] => did.slice(did.indexOf('person') + 1)
  const dialog = (): void => {
    emit('Page.javascriptDialogOpening', { type: 'alert', message: 'Saved' })
  }
  return { page, after, did, dialog }
}

void test("the person's press during the cursor's glide keeps the page theirs", async () => {
  const { page, after } = takenAt((_method, script) => script.includes('.moveCursor('))
  await assert.rejects(
    page.do(() => page.clickAt(1, 1)),
    /has control/,
  )
  assert.deepEqual(after(), [])
})

void test("the person's press during an animated scroll stops it", async () => {
  const { page, after } = takenAt((method) => method === 'Input.dispatchMouseEvent')
  await assert.rejects(
    page.do(() => page.scroll(600)),
    /has control/,
  )
  assert.deepEqual(after(), [])
})

void test('input still on its way when the person takes the page does not take it back', async () => {
  const { page, after } = takenAt((_method, script) => script.includes('mousePressed'))
  await page.do(() => page.clickAt(1, 1))
  // The button is released, and the page stays the person's.
  assert.deepEqual(after(), ['input'])
})

void test("the person's press before a page is loaded or left stops the load", async () => {
  for (const isMove of [false, true]) {
    const { page, after } = takenAt((_method, script) => script.includes('.placeCursor('))
    const moved: string[] = []
    await assert.rejects(
      page.do(() => (isMove ? page.move(() => void moved.push('moved')) : page.navigate(site))),
      /has control/,
    )
    assert.deepEqual([after(), moved], [[], []])
  }
})

void test("the person's press on the file button's release keeps the files out", async (t) => {
  const path = join(folder(t), 'cv.pdf')
  writeFileSync(path, 'mine')
  const { page, after } = takenAt((_method, script) => script.includes('mouseReleased'))
  await page.do(() => page.read())
  await assert.rejects(
    page.do(() => page.upload(1, [path], site)),
    /has control/,
  )
  assert.deepEqual(after(), [])
})

void test("the person's press as a form is looked for writes nothing into it", async () => {
  const { page, after } = takenAt((_method, script) => script.includes('.viewNewPassword('))
  const password = { isChange: false, origins: [site], current: '', fresh: 'correct horse' }
  await assert.rejects(
    page.do(() => page.fillNewPassword(password)),
    /has control/,
  )
  assert.deepEqual(after(), [])
})

void test('a sign-in under way stops once its tab is given to the person', async () => {
  let isSent = false
  let isCleared = false
  const answer = (script: string): unknown => {
    if (script.includes('.viewLogin(')) {
      const asks = { username: false, password: !isSent, code: false, usePassword: false }
      return { origin: site, path: '/', alert: '', codePending: false, ...asks }
    }
    if (script.includes('.fillLogin(')) return true
    return script.includes('.loginButton(') ? { x: 1, y: 1 } : undefined
  }
  const { page } = takenAt((_method, script) => {
    if (script.includes('.clearLogin(')) isCleared = true
    if (script.includes('mouseReleased')) {
      isSent = true
      void page.rest({ isGiven: true })
    }
    return false
  }, answer)
  // Reading on, it would find no form and take the password as accepted.
  await assert.rejects(
    page.signIn({ origins: [site], username: '', password: 'correct horse' }),
    /took control/,
  )
  assert.equal(isCleared, false, 'the person may be typing there')
})

void test('a dialog that comes while the agent does nothing is not its doing', async () => {
  const { page, did, dialog } = takenAt(() => false)
  await page.do(() => page.read())
  dialog()
  await new Promise(setImmediate)
  assert.deepEqual(did, [])
})

const APP = 'https://a.test'
const addressOf = (name: string): string => `${APP}/${name}`

/** One tab an agent opened, the requests its pages send, and the downloads that come of them. */
async function browser(t: TestContext) {
  const { done, popUp, runner, agent, stepped } = setup(t)
  // The real steps and keys: they are what says who drives a tab.
  t.mock.timers.reset()
  stepped.mock.restore()
  t.mock.method(AgentPage.prototype, 'read', () => Promise.resolve(''))
  await done('open_tab', { url: site })
  const starts = new DownloadStarts()
  const closed = new Set<number>()
  const page = (id: number): DownloadPage => ({
    id,
    isDestroyed: () => closed.has(id),
    getURL: () => APP,
  })
  let isForgotten = false
  let now = 0
  t.mock.method(Date, 'now', () => now)
  const find = () => (isForgotten ? undefined : agent)
  const authorNow = (id: number) => authorOf(runner.driverOf(id), find)
  const authors: PageAuthors = {
    ofMove: (id, url, asking) => {
      const by = runner.moveOf(id, url, asking)
      return by === undefined ? undefined : authorOf(by, find)
    },
    now: authorNow,
    isGiven: (id) => runner.isGiven(id),
  }
  return {
    agent,
    starts,
    person: (tab = 1) => {
      runner.touched(tab)
    },
    key: () => done('press_key', { key: 'Tab' }),
    reads: async () => {
      await done('read_page', {})
      await done('page_problems', {})
      await done('wait_for_text', { text: 'never there', gone: true })
    },
    release: () => done('release_tab', {}),
    /** It leaves, and the browser forgets it, as once its goodbye was shown. */
    forgotten: () => {
      runner.leave(agent)
      agent.disconnect()
      isForgotten = true
    },
    popUpOf: (opener: number): number => {
      const child = popUp(opener)
      runner.opened(child, opener)
      return child
    },
    asks: (name: string, type = 'mainFrame', tab = 1, id?: number) => {
      const author = authorOf(runner.senderOf(tab, addressOf(name), type), find)
      starts.requested(addressOf(name), type, page(tab), author, id, APP)
    },
    /** The request is over, and long enough ago that no download comes of it any more. */
    endedLongAgo: (id: number, tab = 1) => {
      starts.ended(id, tab)
      now += 60_000
    },
    ends: (id: number, tab = 1) => {
      starts.ended(id, tab)
    },
    close: (tab = 1) => {
      closed.add(tab)
    },
    /** As Electron tells the end of a request whose tab closed: with no tab. */
    endsAfterClose: (id: number) => {
      starts.ended(id, undefined)
    },
    later: (ms = 60_000) => {
      now += ms
    },
    /** As Electron tells it: no tab once it is gone, and no initiator for what Retry asks. */
    arrives: (names: string[], tab: number | null = 1, initiator = APP): string => {
      const from = tab === null ? undefined : page(tab)
      const asking = { initiator, hasUserGesture: false }
      const start = starts.startOf(names.map(addressOf), asking, from, authors)
      return start.by === 'agent' && start.isRetry ? 'agent, by Retry' : start.by
    },
    retry: (name: string, isOfAgent = false) => {
      const from = isOfAgent ? { agent, page: undefined } : undefined
      starts.retried(addressOf(name), from, APP)
    },
  }
}

/** A tab an agent sends to `/file`, and the downloads Electron 45 tells of in it. */
async function movedTab(t: TestContext) {
  const { done, runner, web, agent, stepped } = setup(t)
  // The real steps and keys: they are what says who drives a tab.
  t.mock.timers.reset()
  stepped.mock.restore()
  t.mock.method(AgentPage.prototype, 'move', (step: () => void) => {
    step()
    return Promise.resolve()
  })
  await done('open_tab', {})
  const starts = new DownloadStarts()
  let isClosed = false
  const page: DownloadPage = { id: 1, isDestroyed: () => isClosed, getURL: () => site }
  const find = () => agent
  let now = 0
  t.mock.method(Date, 'now', () => now)
  const file = `${site}/file`
  /** With no initiator, as what answers an address, unless a page is said to have started it. */
  const download = (url = file, initiator = '', hasUserGesture = false): string =>
    starts.startOf([url], { initiator, hasUserGesture }, isClosed ? undefined : page, {
      ofMove: (id, address, asking) => {
        const by = runner.moveOf(id, address, asking)
        return by === undefined ? undefined : authorOf(by, find)
      },
      now: (id) => authorOf(runner.driverOf(id), find),
      isGiven: (id) => runner.isGiven(id),
    }).by
  /** A new document begins to load: by the browser itself, or by a page. */
  const loads = (url: string, by: 'browser' | 'page' = 'browser', isMainFrame = true): void => {
    const initiator = by === 'browser' ? null : {}
    const details = { url, isSameDocument: false, isMainFrame, initiator }
    web.events.emit('did-start-navigation', details)
  }
  return {
    file,
    loads,
    /** The move's own request, over long enough ago that no download comes of it any more. */
    answered: (): void => {
      const author = authorOf(runner.senderOf(1, file, 'mainFrame'), find)
      starts.requested(file, 'mainFrame', page, author, 1)
      starts.ended(1, 1)
      now += 60_000
    },
    acts: async (): Promise<void> => {
      await done('press_key', { key: 'Tab' })
    },
    go: async (to = file): Promise<void> => {
      await done('navigate', { to })
      loads(to.startsWith('http') ? to : file)
      // The person pressed in the page since: only its move can still make a download the agent's.
      runner.touched(1)
    },
    /** The request of the main frame, as the browser records it. */
    sends: (url = file, initiator = ''): void => {
      const author = authorOf(runner.senderOf(1, url, 'mainFrame'), find)
      starts.requested(url, 'mainFrame', page, author, undefined, initiator)
    },
    /** What the page rewrites in its own address, which loads nothing. */
    rewrites: (): void => {
      const details = { url: file, isSameDocument: true, isMainFrame: true, initiator: null }
      web.events.emit('did-start-navigation', details)
    },
    /** The request of a download the page asks for by itself. */
    request: (url = file, initiator = ''): void => {
      const author = authorOf(runner.senderOf(1, url, 'other'), find)
      starts.requested(url, 'other', page, author, undefined, initiator)
    },
    /** All that Electron says of a page that rewrites its address, moves inside it and commits. */
    pageEvents: () => {
      const initiator = null
      for (const isSameDocument of [true, false]) {
        const details = { url: `${site}/`, isSameDocument, isMainFrame: true, initiator }
        web.events.emit('did-start-navigation', details)
      }
      web.events.emit('did-navigate-in-page', {}, `${site}/`, true)
      web.events.emit('did-navigate')
    },
    destroyed: () => {
      isClosed = true
      web.events.emit('destroyed')
    },
    /** Whether a move of the agent is still remembered for the tab. */
    moved: (): 'agent' | 'person' =>
      runner.moveOf(1, file, { initiator: '', hasUserGesture: false }) === undefined
        ? 'person'
        : 'agent',
    toolbar: () => {
      runner.moved(1)
    },
    press: () => {
      runner.touched(1)
    },
    download,
  }
}

type Moved = Awaited<ReturnType<typeof movedTab>>
const MOVES: [rule: string, by: 'agent' | 'person', story: (m: Moved) => Promise<string>][] = [
  [
    'what names no page and has no gesture is its, of any address, the person pressing since',
    'agent',
    async (m) => {
      await m.go()
      return m.download(`${site}/another`)
    },
  ],
  [
    'nothing the page does ends it, nor a download takes it',
    'agent',
    async (m) => {
      await m.go()
      m.pageEvents()
      m.request()
      m.download(m.file, site)
      m.download()
      return m.download()
    },
  ],
  [
    "a page's own download names it, whatever the agent asked",
    'person',
    async (m) => {
      await m.go()
      m.answered()
      m.request(m.file, site)
      return m.download(m.file, site)
    },
  ],
  [
    'a download asked for as one is of who sent its request, though it names no page',
    'person',
    async (m) => {
      await m.go()
      m.request()
      return m.download()
    },
  ],
  [
    'a request that a page sent does not speak for a download that names none',
    'agent',
    async (m) => {
      await m.go()
      m.request(m.file, site)
      return m.download()
    },
  ],
  [
    "the person's that names it comes first, while the address the agent asked for is on its way",
    'person',
    async (m) => {
      await m.go('reload')
      m.request(m.file, site)
      return m.download(m.file, site)
    },
  ],
  [
    'a gesture is behind it, though it names no page',
    'person',
    async (m) => {
      await m.go()
      m.answered()
      m.request()
      return m.download(m.file, '', true)
    },
  ],
  [
    'after its reload the answer may name a site',
    'agent',
    async (m) => {
      await m.go('reload')
      return m.download(m.file, site)
    },
  ],
  [
    'after its reload, the page the person opened by link has downloads of its own',
    'person',
    async (m) => {
      await m.go('reload')
      m.loads(`${site}/bank`, 'page')
      return m.download(`${site}/statement`, site)
    },
  ],
  [
    'what a frame goes back to by the browser is its too',
    'agent',
    async (m) => {
      await m.go('reload')
      m.loads(`${site}/framed`, 'browser', false)
      return m.download(`${site}/framed`, site)
    },
  ],
  [
    'the request of what it asked is its after the tab closes, the person pressing since',
    'agent',
    async (m) => {
      await m.go('reload')
      m.sends()
      m.destroyed()
      return m.download(m.file, site)
    },
  ],
  [
    "a page's own navigation is not what it asked",
    'person',
    async (m) => {
      await m.go('reload')
      m.answered()
      m.loads(m.file, 'page')
      m.sends()
      m.destroyed()
      return m.download(m.file, site)
    },
  ],
  [
    'the request of what it asked is used up with it',
    'person',
    async (m) => {
      await m.go()
      m.sends()
      m.download()
      m.toolbar()
      m.loads(`${site}/b`)
      return m.download(m.file, site, true)
    },
  ],
  [
    'a control of the person that loads nothing, whatever the page rewrites',
    'agent',
    async (m) => {
      await m.go()
      m.toolbar()
      m.rewrites()
      return m.download()
    },
  ],
  [
    'a frame that a control of the person moves leaves what the agent asked',
    'agent',
    async (m) => {
      await m.go()
      m.toolbar()
      m.loads(`${site}/framed`, 'browser', false)
      return m.download()
    },
  ],
  [
    'nor does that frame use the control up: the main one that loads next is theirs',
    'person',
    async (m) => {
      await m.go()
      m.toolbar()
      m.loads(`${site}/framed`, 'browser', false)
      m.loads(`${site}/b`)
      return m.download()
    },
  ],
  [
    'an agent acting does not take a control of the person whose load has yet to begin',
    'person',
    async (m) => {
      await m.go()
      m.toolbar()
      await m.acts()
      m.loads(`${site}/b`)
      return Promise.resolve(m.moved())
    },
  ],
  [
    'a control of the person that loaded nothing does not take the next move of the agent',
    'agent',
    async (m) => {
      await m.go()
      m.toolbar()
      await m.go()
      return m.download()
    },
  ],
  [
    'a control that loaded no new document undoes nothing the agent did after it',
    'agent',
    async (m) => {
      await m.go()
      m.toolbar()
      m.rewrites()
      await m.acts()
      m.rewrites()
      m.loads(`${site}/framed`, 'browser', false)
      return m.download(m.file, site)
    },
  ],
  [
    "the person's request that waits comes before what the agent's move may answer",
    'person',
    async (m) => {
      await m.go('reload')
      m.sends()
      m.download(m.file, site)
      m.loads(m.file, 'page')
      m.sends(m.file, site)
      return m.download(m.file, site)
    },
  ],
  [
    "the person's request is not used up by a file that comes while the agent's address is awaited",
    'person',
    async (m) => {
      await m.go('reload')
      m.request(m.file, site)
      m.download(m.file, site)
      return m.download(m.file, site)
    },
  ],
  [
    'nor by what a frame goes back to, which may be what the move brings',
    'person',
    async (m) => {
      await m.go('back')
      m.loads(`${site}/framed`, 'browser', false)
      m.request(`${site}/framed`, site)
      m.download(`${site}/framed`, site)
      return m.download(`${site}/framed`, site)
    },
  ],
  [
    "the agent's request, which names no page, does not speak for a file a page started",
    'person',
    async (m) => {
      await m.go()
      m.sends()
      return m.download(m.file, site)
    },
  ],
  [
    'its tab closed',
    'person',
    async (m) => {
      await m.go()
      m.destroyed()
      return Promise.resolve(m.moved())
    },
  ],
]

void test("what an agent's move of a tab brings is the agent's, and nothing else is", async (t) => {
  for (const [rule, by, story] of MOVES) {
    await t.test(rule, async (row) => {
      assert.equal(await story(await movedTab(row)), by)
    })
  }
})

type Browser = Awaited<ReturnType<typeof browser>>

const AUTHORS: [who: string, author: string, story: (b: Browser) => Promise<string> | string][] = [
  [
    "the person's link after the agent's, whichever file comes first: both are the person's",
    'person, person',
    async (b) => {
      await b.key()
      b.asks('a')
      b.person()
      b.asks('a')
      return `${b.arrives(['a'])}, ${b.arrives(['a'])}`
    },
  ],
  [
    'the same, both tabs closed before the files come',
    'person, person',
    async (b) => {
      await b.key()
      const child = b.popUpOf(1)
      b.asks('a')
      b.person(child)
      b.asks('a', 'mainFrame', child)
      b.close(1)
      b.close(child)
      return `${b.arrives(['a'], null)}, ${b.arrives(['a'], null)}`
    },
  ],
  [
    "a request counted as the person's waits for every request it may stand for",
    'person, person',
    async (b) => {
      await b.key()
      b.asks('a', 'mainFrame', 1, 1)
      b.person()
      b.asks('a', 'mainFrame', 1, 2)
      const first = b.arrives(['a'])
      b.endedLongAgo(1)
      await b.key()
      return `${first}, ${b.arrives(['a'])}`
    },
  ],
  [
    "an agent's newer request does not take a file that the person's still waits for",
    'person',
    async (b) => {
      b.person()
      b.asks('a', 'subFrame')
      await b.key()
      b.asks('a', 'other')
      return b.arrives(['a'])
    },
  ],
  [
    "the person's press",
    'person',
    async (b) => {
      await b.key()
      b.person()
      b.asks('a')
      return b.arrives(['a'])
    },
  ],
  [
    "the agent's input",
    'agent',
    async (b) => {
      b.person()
      await b.key()
      b.asks('a')
      return b.arrives(['a'])
    },
  ],
  [
    "the agent's input, and it left before the file came",
    'agent',
    async (b) => {
      await b.key()
      b.asks('a')
      b.agent.disconnect()
      return b.arrives(['a'])
    },
  ],
  [
    "the person's press, then the agent only reading",
    'person',
    async (b) => {
      await b.key()
      b.person()
      await b.reads()
      b.asks('a')
      return b.arrives(['a'])
    },
  ],
  [
    "a page by itself, in an agent's tab nobody used",
    'agent',
    (b) => {
      b.asks('a')
      return b.arrives(['a'])
    },
  ],
  [
    'a tab the agent only read and released',
    'agent',
    async (b) => {
      await b.reads()
      await b.release()
      b.asks('a')
      return b.arrives(['a'])
    },
  ],
  [
    "a pop-up of the person's press",
    'person',
    (b) => {
      b.person()
      const child = b.popUpOf(1)
      b.asks('a', 'mainFrame', child)
      return b.arrives(['a'], child)
    },
  ],
  [
    "a pop-up of the agent's, the person in its opener meanwhile",
    'agent',
    async (b) => {
      await b.key()
      const child = b.popUpOf(1)
      b.person()
      b.asks('a', 'mainFrame', child)
      return b.arrives(['a'], child)
    },
  ],
  [
    "a redirect of the agent's, the person pressing before the next address",
    'agent',
    async (b) => {
      await b.key()
      b.asks('a')
      b.person()
      b.asks('b')
      return b.arrives(['a', 'b'])
    },
  ],
  [
    'what no request tells of, such as a blob: comes from who drives the page',
    'agent',
    async (b) => {
      await b.key()
      return b.arrives(['a'])
    },
  ],
  [
    "Retry of the person's",
    'person',
    (b) => {
      b.retry('a')
      return b.arrives(['a'], null, '')
    },
  ],
  [
    "Retry of the agent's file",
    'agent, by Retry',
    (b) => {
      b.retry('a', true)
      return b.arrives(['a'], null, '')
    },
  ],
  [
    'Retry after an agent was redirected there, left, and its tab closed',
    'person',
    async (b) => {
      await b.key()
      b.asks('a')
      b.asks('b')
      b.arrives(['a', 'b'])
      b.agent.disconnect()
      b.close()
      b.retry('b')
      return b.arrives(['b'], null, '')
    },
  ],
  [
    'Retry of an address an agent opened, with no download, in a tab since closed',
    'person',
    async (b) => {
      await b.key()
      b.asks('a')
      b.close()
      b.retry('a')
      return b.arrives(['a'], null, '')
    },
  ],
  [
    "Retry while a closed agent tab's link still waits for the same address",
    'person',
    async (b) => {
      await b.key()
      b.asks('a', 'other')
      b.close()
      b.retry('a')
      return b.arrives(['a'], null, '')
    },
  ],
  [
    "a navigation of the person's, its tab closed as the download began",
    'person',
    (b) => {
      b.person()
      b.asks('a')
      b.close()
      return b.arrives(['a'], null)
    },
  ],
  [
    'a tab its agent released, after it left and was forgotten',
    'unknown',
    async (b) => {
      await b.release()
      b.forgotten()
      b.asks('a')
      return b.arrives(['a'])
    },
  ],
  [
    'a pop-up of such a tab',
    'unknown',
    async (b) => {
      await b.release()
      b.forgotten()
      const child = b.popUpOf(1)
      b.asks('a', 'mainFrame', child)
      return b.arrives(['a'], child)
    },
  ],
  [
    'what no request tells of, in such a tab',
    'unknown',
    async (b) => {
      await b.release()
      b.forgotten()
      return b.arrives(['a'])
    },
  ],
  [
    "the person's press in such a tab",
    'person',
    async (b) => {
      await b.release()
      b.forgotten()
      b.person()
      b.asks('a')
      return b.arrives(['a'])
    },
  ],
  [
    "Retry of the agent's file, the agent gone before it came",
    'person',
    (b) => {
      b.retry('a', true)
      b.agent.disconnect()
      return b.arrives(['a'], null, '')
    },
  ],
  [
    'the limit of requests is of each tab: another one filling its own takes nothing',
    'person',
    async (b) => {
      b.person()
      b.asks('a')
      const child = b.popUpOf(1)
      for (let index = 0; index < 501; index++) b.asks(`other-${index}`, 'mainFrame', child)
      await b.key()
      return b.arrives(['a'])
    },
  ],
  [
    "the person's request, dropped among many, never ends as the agent's",
    'unknown',
    async (b) => {
      b.person()
      b.asks('a')
      for (let index = 0; index < 500; index++) b.asks(`other-${index}`)
      await b.key()
      b.asks('a', 'other')
      return b.arrives(['a'])
    },
  ],
  ['a Retry nobody pressed', 'unknown', (b) => b.arrives(['a'], null, '')],
  [
    'Retry pressed after one of an agent file that never started',
    'person',
    (b) => {
      b.retry('a', true)
      b.retry('a')
      return b.arrives(['a'], null, '')
    },
  ],
  [
    "a navigation of the person's that had just ended, its tab closed",
    'person',
    (b) => {
      b.person()
      b.asks('a', 'mainFrame', 1, 1)
      b.ends(1)
      b.close()
      return b.arrives(['a'], null)
    },
  ],
  [
    "a request of the person's that ended at a redirect, its file seconds later",
    'person',
    async (b) => {
      b.person()
      b.asks('a', 'mainFrame', 1, 1)
      b.ends(1)
      b.later(4000)
      await b.key()
      return b.arrives(['a'])
    },
  ],
  [
    "an old navigation of the person's, and a closed tab whose request was not seen",
    'unknown',
    (b) => {
      b.person()
      b.asks('a', 'mainFrame', 1, 1)
      b.endedLongAgo(1)
      b.close()
      return b.arrives(['a'], null)
    },
  ],
  [
    "a request of the agent's that ended with no download, the person in the tab since",
    'person',
    async (b) => {
      await b.key()
      b.asks('a', 'other', 1, 1)
      b.endedLongAgo(1)
      b.person()
      return b.arrives(['a'])
    },
  ],
  [
    "the person's, after a dropped request of the agent's ended with no download",
    'person',
    async (b) => {
      await b.key()
      b.asks('a', 'mainFrame', 1, 1)
      for (let index = 0; index < 500; index++) b.asks(`other-${index}`)
      b.endedLongAgo(1)
      b.person()
      b.asks('a')
      b.close()
      return b.arrives(['a'], null)
    },
  ],
  [
    "an old navigation of the person's that ended after its tab closed",
    'unknown',
    (b) => {
      b.person()
      b.asks('a', 'mainFrame', 1, 1)
      b.close()
      b.endsAfterClose(1)
      b.later()
      return b.arrives(['a'], null)
    },
  ],
  [
    'what no request tells of, long after the dropped requests ended',
    'person',
    async (b) => {
      await b.key()
      for (let id = 1; id <= 501; id++) b.asks(`other-${id}`, 'mainFrame', 1, id)
      b.endsAfterClose(1)
      b.later()
      b.person()
      return b.arrives(['a'])
    },
  ],
  [
    'what no request tells of, in a tab with a dropped request still on its way',
    'unknown',
    async (b) => {
      await b.key()
      for (let id = 1; id <= 501; id++) b.asks(`other-${id}`, 'mainFrame', 1, id)
      for (let id = 2; id <= 501; id++) b.ends(id)
      b.later()
      b.person()
      return b.arrives(['a'])
    },
  ],
]

void test('who started a download', async (t) => {
  for (const [who, author, story] of AUTHORS) {
    await t.test(who, async (row) => {
      assert.equal(await story(await browser(row)), author)
    })
  }
})
