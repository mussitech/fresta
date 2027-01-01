/** One test for each side way by which a password could reach an agent, and was closed. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { AgentPage, type AgentWebContents } from '../src/main/agents/agent-page.ts'
import { Agent, Agents } from '../src/main/agents/agents.ts'
import { GivenPasswords } from '../src/main/agents/given.ts'
import { parseKey } from '../src/main/agents/keys.ts'
import { listenForAgents } from '../src/main/agents/server.ts'
import {
  Permissions,
  type PermissionPageLike,
  type PermissionSessionLike,
} from '../src/main/permissions.ts'

const temporary = (t: { after: (done: () => void) => void }): string => {
  const folder = mkdtempSync(join(tmpdir(), 'fresta-side-'))
  t.after(() => {
    rmSync(folder, { recursive: true, force: true })
  })
  return folder
}

void test('a long text is cut only once its passwords are hidden, whatever spaces they hold', () => {
  const given = new GivenPasswords()
  given.add('correct  horse battery', ['https://shop.test'])
  // The password starts before the cut and ends after it, with its spaces collapsed by the page.
  const shown = given.hide(`value "\uFDD0${'x '.repeat(55)}correct horse battery\uFDD1"`)
  assert.doesNotMatch(shown, /corr|horse/)
  assert.match(shown, /\.\.\."$/)
  assert.equal(given.isIn('\uFDD0nothing of it\uFDD1'), false)
})

void test('an agent has no key that copies, cuts or pastes', () => {
  const refused: [NodeJS.Platform, string[]][] = [
    ['darwin', ['Shift+Delete']],
    ['linux', ['Shift+Delete', 'Control+c', 'Control+X', 'Control+v', 'Control+Shift+V']],
    ['win32', ['Shift+Delete', 'Control+C', 'Control+x', 'Control+V']],
  ]
  for (const [platform, keys] of refused) {
    for (const key of keys) assert.throws(() => parseKey(key, platform), /clipboard/, key)
  }
  assert.ok(parseKey('Delete', 'linux'))
})

void test('a picture hides the passwords each frame shows, and none is made of a page it cannot look into', async () => {
  let url = 'https://shop.test/'
  const veils: string[] = []
  const contents: AgentWebContents = {
    debugger: {
      on: () => undefined,
      attach: () => undefined,
      isAttached: () => true,
      sendCommand: (method: string, params?: object) => {
        const expression = String(Reflect.get(params ?? {}, 'expression'))
        if (method === 'Page.getFrameTree') {
          const securityOrigin = url.startsWith('https') ? 'https://shop.test' : '://'
          const frame = { id: 'root', url, securityOrigin, loaderId: 'L1' }
          return Promise.resolve({ frameTree: { frame } })
        }
        if (method === 'Page.createIsolatedWorld') return Promise.resolve({ executionContextId: 1 })
        if (method === 'Page.captureScreenshot') return Promise.resolve({ data: 'A'.repeat(64) })
        if (method !== 'Runtime.evaluate') return Promise.resolve({})
        if (expression.includes('.veil(')) veils.push(expression)
        const value = expression.includes('.shownTexts(')
          ? ['a label', 'it is hunter22']
          : undefined
        return Promise.resolve({ result: { value } })
      },
    },
    loadURL: () => Promise.resolve(),
    isDestroyed: () => false,
    isLoading: () => false,
    isLoadingMainFrame: () => false,
  }
  const meta = { id: 't', name: 'Claude', folder: '~/f', color: '#5aa9ff', client: 'claude-code' }
  const page = new AgentPage(contents, new Agent(meta, () => undefined), () => false)
  const isGiven = (text: string): boolean => text.includes('hunter22')

  await page.do(() => page.screenshot(false, isGiven))
  assert.match(veils.join(), /\["it is hunter22"\],"https:\/\/shop\.test",true\]/)

  url = 'data:text/html,hunter22'
  await assert.rejects(
    page.do(() => page.screenshot(false, isGiven)),
    /No picture/,
  )
})

void test('a sandboxed frame has no site, so what the person allowed its address is not for it', (t) => {
  const url = 'https://shop.test/upload'
  let handler: Parameters<PermissionSessionLike['setPermissionRequestHandler']>[0] = null
  const session: PermissionSessionLike = {
    isPersistent: () => true,
    setPermissionCheckHandler: () => undefined,
    setPermissionRequestHandler: (own) => {
      handler = own
    },
  }
  const pageWith = (origin: string): PermissionPageLike => ({
    session,
    mainFrame: { origin: 'https://shop.test', framesInSubtree: [{ url, origin }] },
    isDestroyed: () => false,
    send: () => undefined,
    once: () => undefined,
    on: () => undefined,
    off: () => undefined,
  })
  const permissions = new Permissions<PermissionPageLike>(
    join(temporary(t), 'permissions.json'),
    () => false,
    () => undefined,
  )
  t.after(() => {
    permissions.dispose()
  })
  permissions.watch(session)
  const ask = (page: PermissionPageLike, settle: (allowed: boolean) => void): void => {
    assert.ok(handler)
    handler(page, 'geolocation', settle, { requestingUrl: url, isMainFrame: false })
  }

  const answers: boolean[] = []
  ask(pageWith('null'), (allowed) => answers.push(allowed))
  assert.deepEqual([answers, permissions.pendingEntries().length], [[false], 0])
  ask(pageWith('https://shop.test'), (allowed) => answers.push(allowed))
  assert.equal(permissions.pendingEntries().length, 1)
})

void test(
  'the socket for agents is its owner alone from the moment it is there',
  { skip: process.platform === 'win32' },
  (t) => {
    const path = join(temporary(t), 'agents.sock')
    const stop = listenForAgents(
      path,
      new Agents(() => undefined),
      () => Promise.resolve({ content: [] }),
      () => undefined,
      () => undefined,
    )
    t.after(stop)
    // Read at once: nothing has run since the file was made.
    assert.equal(statSync(path).mode & 0o777, 0o600)
  },
)
