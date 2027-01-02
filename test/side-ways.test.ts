/** One test for each side way by which a password could reach an agent, and was closed. */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { addressIn } from '../src/main/agents/address.ts'
import { AgentPage, type AgentWebContents } from '../src/main/agents/agent-page.ts'
import { Agent, AgentList, Agents } from '../src/main/agents/agents.ts'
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

/**
 * A page with a frame of its own, as the browser's protocol tells it. It shows `shown`, and what is
 * asked of it is kept in `asked`, in order, with what is asked of the script in each frame.
 */
const pageWith = (shown: string, { failing, leaving }: Record<string, string> = {}) => {
  const asked: { context: number; call: string }[] = []
  let emit: (...args: unknown[]) => void = () => undefined
  let isGone = false
  const frame = (id: string) => ({
    id,
    url: 'https://shop.test/',
    securityOrigin: 'https://shop.test',
    loaderId: id,
  })
  const contents: AgentWebContents = {
    debugger: {
      on: (_event: string, listener: (...args: never[]) => void) => {
        emit = (...args) => {
          Reflect.apply(listener, undefined, args)
        }
      },
      attach: () => undefined,
      isAttached: () => true,
      sendCommand: (method: string, params?: object) => {
        if (method !== 'Runtime.evaluate') asked.push({ context: 0, call: method })
        if (method === 'Page.getFrameTree') {
          const childFrames = isGone ? [] : [{ frame: { ...frame('child'), parentId: 'root' } }]
          return Promise.resolve({ frameTree: { frame: frame('root'), childFrames } })
        }
        if (method === 'Page.createIsolatedWorld') {
          const id = String(Reflect.get(params ?? {}, 'frameId'))
          return Promise.resolve({ executionContextId: id === 'root' ? 1 : 2 })
        }
        if (method === 'Page.captureScreenshot') {
          if (leaving !== undefined) {
            isGone = true
            emit({}, 'Page.frameDetached', { frameId: leaving })
          }
          return Promise.resolve({ data: 'A'.repeat(64) })
        }
        if (method !== 'Runtime.evaluate') return Promise.resolve({})
        const context = Number(Reflect.get(params ?? {}, 'contextId'))
        const expression = String(Reflect.get(params ?? {}, 'expression'))
        const call = /\.(site|veil|shownTexts|unveil)\(.*$/.exec(expression)?.[0] ?? ''
        asked.push({ context, call })
        if (call.startsWith('.veil(') && failing === (context === 1 ? 'root' : 'child')) {
          return Promise.reject(new Error('The frame is gone.'))
        }
        const value = call.startsWith('.site(')
          ? 'https://shop.test'
          : call.startsWith('.shownTexts(')
            ? [shown]
            : false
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
  const take = () => page.screenshot(false, () => null)
  /** What was done to one frame that changes it, in order. */
  const done = (context: number): string[] =>
    asked.filter((one) => one.context === context && /veil/.test(one.call)).map((one) => one.call)
  return { page, done, take, asked }
}

void test('a page is not told which of its texts is the password of another site', async () => {
  const given = new GivenPasswords()
  given.add('of-this-shop-22', ['https://shop.test'])
  given.add('of-the-bank-333', ['https://bank.test'])

  const own = pageWith('it is of-this-shop-22 here')
  await assert.rejects(
    own.page.screenshot(false, () => given),
    /does not cover/,
  )
  const guess = pageWith('it is of-the-bank-333 here')
  await assert.rejects(
    guess.page.screenshot(false, () => given),
    /another site/,
  )
  // What is done to the page, and in what order, is the same whether its guess is right or not.
  const wrong = pageWith('it is of-the-bank-999 here')
  await wrong.page.screenshot(false, () => given)
  assert.deepEqual(guess.asked, wrong.asked)
  assert.doesNotMatch(guess.done(1).join(), /bank/)
})

void test('a frame that fails is left blank, and the page is never left covered', async () => {
  const child = pageWith('nothing', { failing: 'child' })
  const picture = await child.take()
  assert.ok(picture.png.length > 0)
  assert.match(child.done(1).join(' '), /^\.veil\(.*\.unveil\([^ ]*$/)

  const root = pageWith('nothing', { failing: 'root' })
  await assert.rejects(root.take())
  assert.match(root.done(1).at(-1) ?? '', /^\.unveil/)
  assert.match(root.done(2).at(-1) ?? '', /^\.unveil/)
})

void test('a covered frame that leaves the list of frames is still uncovered', async () => {
  const left = pageWith('nothing', { leaving: 'child' })
  await left.take()
  assert.match(left.done(2).at(-1) ?? '', /^\.unveil/)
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
      new Agents(() => undefined, new AgentList()),
      () => Promise.resolve({ content: [] }),
      () => undefined,
      () => undefined,
    )
    t.after(stop)
    // Read at once: nothing has run since the file was made.
    assert.equal(statSync(path).mode & 0o777, 0o600)
  },
)

void test('a message that cannot be read closes only the socket that sent it', async (t) => {
  const path = join(temporary(t), 'agents.sock')
  const stop = listenForAgents(
    path,
    new Agents(() => undefined, new AgentList()),
    () => Promise.resolve({ content: [] }),
    () => undefined,
    () => undefined,
  )
  t.after(stop)
  const open = async (): Promise<Socket> => {
    const socket = connect(addressIn(path))
    t.after(() => socket.destroy())
    await once(socket, 'connect')
    return socket
  }
  const line = (message: unknown): string => `${JSON.stringify(message)}\n`
  const hello = line({ type: 'hello', client: 'claude-code', folder: '/shop', added: 'later' })
  const call = line({ type: 'call', id: 1, tool: 'list_tabs' })
  const good = await open()
  const bad = await open()
  good.write(hello)
  bad.write(hello)
  bad.resume()
  bad.write(line({ type: 'session', name: 7 }))
  await once(bad, 'close')
  good.write(call)
  const answer = String(await once(good, 'data'))
  assert.equal(answer, line({ id: 1, result: { content: [] } }))
})
