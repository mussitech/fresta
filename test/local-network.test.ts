import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  isLoadedAhead,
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
  ]
  const outside = [
    ...['1.1.1.1', '100.128.0.1', '172.32.0.1', '192.169.0.1', '11.0.0.1'],
    ...['[2001:db8::1]', '[::ffff:8.8.8.8]', '[fb00::1]'],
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
  const above = (url: string) => ({ url: 'about:srcdoc', parent: { url, parent: null } })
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
    ['a sandboxed frame', { initiatorOrigin: 'null', frame: above(base.url) }, false, 'pass'],
    [
      'a sandboxed frame of a public page',
      { initiatorOrigin: 'null', frame: above('https://a.example/x') },
      undefined,
      'ask',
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
  const own = new OwnRequests()
  assert.equal(own.step(1, 'https://a.example/icon'), true)
  assert.equal(own.step(1, 'http://192.168.0.1/icon'), false, 'sent on into the network')
  assert.equal(own.step(2, 'http://192.168.0.1/'), true, 'asked for there from the start')
})

void test('many requests are one question, and each is answered once when the page goes', () => {
  const session = {
    isPersistent: () => true,
    setPermissionCheckHandler: () => undefined,
    setPermissionRequestHandler: () => undefined,
  }
  const listeners = new Map<string, () => void>()
  const page: PermissionPageLike = {
    session,
    isDestroyed: () => false,
    send: () => undefined,
    once: (event, listener) => listeners.set(event, listener),
    off: (event) => listeners.delete(event),
  }
  const permissions = new Permissions<PermissionPageLike>(
    join(mkdtempSync(join(tmpdir(), 'fresta-lna-')), 'permissions.json'),
    () => false,
    () => undefined,
  )
  permissions.watch(session)
  const answers: boolean[] = []
  for (let request = 0; request < 500; request++) {
    permissions.askLocalNetwork(page, 'https://a.example', (allowed) => answers.push(allowed))
  }
  assert.equal(permissions.pendingEntries().length, 1)
  assert.equal(listeners.size, 3)
  listeners.get('render-process-gone')?.()
  permissions.dispose()
  assert.deepEqual(answers, Array<boolean>(500).fill(false))
})
