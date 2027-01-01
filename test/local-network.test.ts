import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  isLoadedAhead,
  type FrameLike,
  isToLocalNetwork,
  localNetworkVerdict,
  OwnRequests,
  type LocalNetworkRequest,
} from '../src/main/local-network.ts'
import { Permissions, type PermissionPageLike } from '../src/main/permissions.ts'

void test('what is of this computer or its network, and what is not', () => {
  const local = [
    ...['0.0.0.0', '10.1.2.3', '100.64.0.1', '100.127.255.255', '127.1', '0x7f000001'],
    ...['169.254.169.254', '172.16.0.1', '172.31.255.1', '192.168.0.1'],
    ...['[::]', '[::1]', '[fc00::1]', '[fdab::1]', '[fe80::1]', '[febf::1]', '[fec0::1]'],
    ...['[::ffff:192.168.1.1]', '[::ffff:127.0.0.1]', '[::ffff:172.20.0.1]'],
    ...['localhost', 'LOCALHOST.', 'a.localhost', 'printer.local', 'x.internal'],
    ...['x.home.arpa', 'router.lan', 'nas'],
    // An IPv4 address of here written as IPv6, compatible and through NAT64.
    ...['[::192.168.1.1]', '[::127.0.0.1]', '[64:ff9b::10.0.0.1]', '[64:ff9b::]'],
  ]
  const outside = [
    ...['1.1.1.1', '100.128.0.1', '172.32.0.1', '192.169.0.1', '11.0.0.1'],
    ...['[2001:db8::1]', '[::ffff:8.8.8.8]', '[fb00::1]'],
    ...['[::8.8.8.8]', '[64:ff9b::8.8.8.8]'],
    ...['example.com', 'localhost.example.com', 'public.test', 'local.example'],
  ]
  for (const host of local) assert.equal(isToLocalNetwork(`http://${host}:8/`), true, host)
  for (const host of outside) assert.equal(isToLocalNetwork(`wss://${host}/`), false, host)
  assert.equal(isToLocalNetwork('file:///etc/hosts'), false)
})

void test('the order of the decisions', () => {
  const base: LocalNetworkRequest = {
    url: 'http://192.168.0.1/',
    resourceType: 'xhr',
    initiatorOrigin: 'https://a.example',
    hasPage: true,
    frame: { url: 'https://a.example/', parent: null },
    tabOrigin: 'https://a.example',
    isAgentTab: false,
  }
  // The frames from the one that asks up to the tab.
  const frames = (url: string, ...above: string[]): FrameLike => {
    const [next, ...rest] = above
    return { url, parent: next === undefined ? null : frames(next, ...rest) }
  }
  const noSite = (...chain: [string, ...string[]]): Partial<LocalNetworkRequest> => ({
    initiatorOrigin: 'null',
    frame: frames(...chain),
  })
  const local = 'http://localhost:3000/'
  const loading = { resourceType: 'subFrame' }
  const held = { resourceType: 'object' }
  const inData = 'data:text/html,x'
  const page = 'https://a.example/x'
  const rows: [string, Partial<LocalNetworkRequest>, boolean | undefined, string][] = [
    ['a public site asks', {}, undefined, 'ask'],
    ['a page the tab goes to', { resourceType: 'mainFrame' }, undefined, 'pass'],
    ['a public destination', { url: 'https://b.example/' }, false, 'pass'],
    ['the browser itself', { initiatorOrigin: undefined, hasPage: false }, false, 'pass'],
    ['a local page', { initiatorOrigin: 'http://localhost:3000' }, false, 'pass'],
    ['a page of the network', { initiatorOrigin: 'http://10.0.0.2' }, false, 'pass'],
    ['a file', { initiatorOrigin: 'file://' }, false, 'pass'],
    ['a saved yes', {}, true, 'pass'],
    ['a saved no', {}, false, 'refuse'],
    ['a saved yes, in a tab of an agent', { isAgentTab: true }, true, 'pass'],
    ['a tab of an agent', { isAgentTab: true }, undefined, 'refuse'],
    ['a frame of another site', { initiatorOrigin: 'https://ads.example' }, undefined, 'refuse'],
    ['a worker that tabs share', { hasPage: false, tabOrigin: undefined }, undefined, 'refuse'],
    ['a sandboxed srcdoc of a local page', noSite('about:srcdoc', local), false, 'pass'],
    ['a sandboxed srcdoc of a public page', noSite('about:srcdoc', page), undefined, 'ask'],
    ['srcdoc in srcdoc', noSite('about:srcdoc', 'about:srcdoc', local), false, 'pass'],
    ['a sandboxed frame of a local address', noSite(local, page), false, 'pass'],
    ['a data: frame of a public page', noSite(inData, page), true, 'refuse'],
    ['a data: frame of a local page', noSite(inData, local), true, 'refuse'],
    ['a srcdoc in a data: frame', noSite('about:srcdoc', inData, local), true, 'refuse'],
    ['a blank frame of no site', noSite('about:blank', inData, local), true, 'refuse'],
    ['a blob: preview of no site', noSite('blob:null/1', local), true, 'refuse'],
    ['a sandboxed blob: of a local page', noSite(`blob:${local}1`, local), false, 'pass'],
    ['a sandboxed blob: of a public page', noSite('blob:https://a.example/1'), undefined, 'ask'],
    ['a new frame of a local sandbox', { ...loading, ...noSite('', local) }, false, 'pass'],
    ['a new frame of a data: one', { ...loading, ...noSite('', inData, local) }, true, 'refuse'],
    ['a blank frame is not new', { ...loading, ...noSite('about:blank', local) }, true, 'refuse'],
    // An `<object>` or `<embed>` holds a page: it names the one it leaves, as a frame does.
    [
      'an embed of a data: one',
      { ...held, ...noSite('https://a.example/', inData) },
      true,
      'refuse',
    ],
    [
      'an embed does not go back',
      { ...held, url: `${local}back`, tabOrigin: 'http://localhost:3000' },
      undefined,
      'refuse',
    ],
    // A frame that loads names the page it leaves, which is not who sends it.
    ['a data: frame sends its own', { ...loading, ...noSite(local, inData) }, true, 'refuse'],
    [
      'a frame goes back to the local tab',
      { ...loading, url: `${local}back`, tabOrigin: 'http://localhost:3000' },
      undefined,
      'pass',
    ],
    [
      'a frame asks the local tab for a file',
      { url: `${local}file`, tabOrigin: 'http://localhost:3000' },
      undefined,
      'refuse',
    ],
    ['no site at all', { initiatorOrigin: 'null', frame: null }, true, 'refuse'],
  ]
  for (const [name, change, known, action] of rows) {
    assert.equal(localNetworkVerdict({ ...base, ...change }, () => known).action, action, name)
  }
})

void test('what a page loads ahead, and the browser on its own, stay out', () => {
  const ahead = { 'Sec-Purpose': 'prefetch;prerender' }
  assert.equal(isLoadedAhead('http://127.0.0.1/', ahead, 'https://a.example/'), true)
  assert.equal(isLoadedAhead('http://127.0.0.1/', {}, 'https://a.example/'), false)
  assert.equal(isLoadedAhead('http://127.0.0.1/', ahead, 'http://localhost/'), false)
  // An opaque origin, as of a sandboxed page, is outside.
  assert.equal(isLoadedAhead('http://127.0.0.1/', ahead, 'null'), true)
  const own = new OwnRequests()
  assert.equal(own.step(1, 'https://a.example/icon'), true)
  assert.equal(own.step(1, 'http://192.168.0.1/icon'), false, 'sent on into the network')
  assert.equal(own.step(2, 'http://192.168.0.1/'), true, 'asked for there from the start')
})

/** Permissions kept in a file of their own, with a page that asks them. */
function asking() {
  const session = {
    isPersistent: () => true,
    setPermissionCheckHandler: () => undefined,
    setPermissionRequestHandler: () => undefined,
  }
  const listeners = new Map<string, () => void>()
  const failures: Parameters<PermissionPageLike['on']>[1][] = []
  const page: PermissionPageLike = {
    session,
    isDestroyed: () => false,
    send: () => undefined,
    once: (event, listener) => listeners.set(event, listener),
    on: (event, listener) => {
      failures.push(listener)
      listeners.set(event, () => undefined)
    },
    off: (event) => listeners.delete(event),
  }
  const path = join(mkdtempSync(join(tmpdir(), 'fresta-lna-')), 'permissions.json')
  const open = (): Permissions<PermissionPageLike> => {
    const permissions = new Permissions<PermissionPageLike>(
      path,
      () => false,
      () => undefined,
    )
    permissions.watch(session)
    return permissions
  }
  const fail = (errorCode: number, isMainFrame: boolean): void => {
    for (const failed of failures) failed(null, errorCode, '', '', isMainFrame)
  }
  return { session, page, listeners, path, open, fail }
}

void test('no yes to a site without HTTPS is written', async () => {
  const { session, page, path, open } = asking()
  const permissions = open()
  for (const site of ['http://a.example', 'https://a.example']) {
    permissions.askLocalNetwork(page, site, () => undefined)
    await permissions.answer(permissions.pendingEntries()[0]?.id ?? 0, 'always')
  }
  assert.doesNotMatch(readFileSync(path, 'utf8'), /http:/)
  const again = open()
  assert.equal(again.localNetworkAnswer(session, 'https://a.example'), true)
  assert.equal(again.localNetworkAnswer(session, 'http://a.example'), undefined)
})

void test('many requests are one question, and each is answered once when the page goes', () => {
  const { page, listeners, open, fail } = asking()
  const permissions = open()
  const answers: boolean[] = []
  for (let request = 0; request < 500; request++) {
    permissions.askLocalNetwork(page, 'https://a.example', (allowed) => answers.push(allowed))
  }
  assert.equal(permissions.pendingEntries().length, 1)
  assert.equal(permissions.pendingEntries()[0]?.canKeep, true)
  permissions.askLocalNetwork(page, 'http://a.example', () => undefined)
  assert.equal(permissions.pendingEntries()[1]?.canKeep, false, 'no yes is kept without HTTPS')
  assert.equal(listeners.size, 4)
  // A load given up, or of a frame, leaves the page that asks where it is.
  fail(-3, true)
  fail(-105, false)
  assert.equal(permissions.pendingEntries().length, 2)
  fail(-105, true)
  assert.equal(permissions.pendingEntries().length, 0)
  permissions.dispose()
  assert.deepEqual(answers, Array<boolean>(500).fill(false))
})
