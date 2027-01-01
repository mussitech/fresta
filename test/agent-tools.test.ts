/** What an agent gets through its tools: the real desk and vault, with no page behind them. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { SignIn } from '../src/main/agents/sign-in.ts'
import type { ToolPage, ToolTabs } from '../src/main/agents/run-tool.ts'
import { Agent } from '../src/main/agents/agents.ts'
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

/** Tabs with no page in them. */
function fakeTabs(): ToolTabs {
  const owners = new Map<number, string>()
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
  return {
    ownerOf: (id) => owners.get(id),
    ownedBy: (agentId) => [...owners].filter(([, owner]) => owner === agentId).map(([id]) => id),
    accountOf: () => undefined,
    stateOf: () => ({ url: `${site}/`, title: 'Shop', account: null, error: null, loading: false }),
    contentsOf: () => page,
    isOnScreen: () => false,
    isLastSeen: () => false,
    isAdBlockHostAllowed: () => false,
    openFor: (agentId) => {
      const id = owners.size + 1
      owners.set(id, agentId)
      return Promise.resolve(id)
    },
    close: (id) => void owners.delete(id),
    release: (id) => void owners.delete(id),
    blockAgentCertificate: () => false,
  }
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
  const site_ = { signIn: { end: 'done' } as SignIn }
  let asked: ((prompt: LoginPrompt) => void) | null = null
  const desk: LoginDesk = new LoginDesk(
    vault,
    () => {
      const { prompt } = desk
      if (prompt) asked?.(prompt)
    },
    () => undefined,
    () => level.value,
    { takesFiles: () => false, takeFiles: () => undefined },
  )
  t.mock.method(AgentPage.prototype, 'do', <T>(step: () => Promise<T>): Promise<T> => step())
  t.mock.method(AgentPage.prototype, 'navigate', () => Promise.resolve())
  t.mock.method(AgentPage.prototype, 'signInSites', () =>
    Promise.resolve({ secret: [site], other: [] }),
  )
  t.mock.method(AgentPage.prototype, 'signIn', () => Promise.resolve(site_.signIn))
  t.mock.method(AgentPage.prototype, 'viewNewPassword', () =>
    Promise.resolve({ origin: site, longest: null }),
  )
  t.mock.method(AgentPage.prototype, 'fillNewPassword', () => Promise.resolve(true))
  const runner = new ToolRunner(fakeTabs(), { vault, desk }, () => undefined)
  const agent = new Agent(
    { id: 'agent-1', name: 'Claude', folder: '~/shop', color: '#5aa9ff', client: 'claude-code' },
    () => undefined,
  )
  t.after(() => {
    agent.dispose()
    runner.dispose()
    desk.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  /** Runs a tool, answering what it asks; says which questions came up. */
  const call = async (
    tool: string,
    input: object,
    answer: Exclude<LoginAnswer['type'], 'save' | 'fill'> = 'no',
  ): Promise<{ text: string; isError: boolean; asked: string[] }> => {
    const questions: string[] = []
    const seen = new Set<number>()
    asked = (prompt) => {
      if (seen.has(prompt.id)) return
      seen.add(prompt.id)
      questions.push(prompt.kind)
      queueMicrotask(() => void desk.answer(prompt.id, { type: answer }))
    }
    const { content, isError = false } = await runner.run(agent, tool, input)
    const text = content.map((part) => (part.type === 'text' ? part.text : '')).join('\n')
    return { text, isError, asked: questions }
  }
  /** A tool that asks nothing and works. */
  const done = async (tool: string, input: object): Promise<void> => {
    const result = await call(tool, input)
    assert.deepEqual([result.isError, result.asked], [false, []], result.text)
  }
  return { vault, desk, level, call, done, site: site_ }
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
  const { vault, call, site: page } = setup(t)
  await vault.save(own)
  await call('open_tab', { url: site })
  page.signIn = { end: 'needs-code' }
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
