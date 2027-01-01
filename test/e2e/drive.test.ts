/**
 * An agent drives the packaged app, with no window, through the same MCP connector people use.
 * Needs `npm run package:dir` first. FRESTA_APP points it at another executable.
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { socketPathFor } from '../../src/main/agents/address.ts'
import { SANDBOX_REFUSED } from '../../src/shared/tools.ts'

const mac = `dist/mac${process.arch === 'arm64' ? '-arm64' : ''}/Fresta.app/Contents/MacOS/Fresta`
const packaged =
  { darwin: mac, win32: 'dist/win-unpacked/Fresta.exe' }[process.platform as string] ??
  'dist/linux-unpacked/fresta'
const program = resolve(process.env['FRESTA_APP'] ?? packaged)
const resources = join(
  dirname(program),
  process.platform === 'darwin' ? '../Resources' : 'resources',
)

const PAGE = `<!doctype html><title>Greeter</title>
<form onsubmit="event.preventDefault(); document.querySelector('p').textContent = 'Hello ' + n.value">
<label>Name <input id="n"></label><button>Greet</button></form><p></p>`

/** The packaged app on a profile of its own, driven by an agent, showing `serve`'s pages. */
async function drive(context: TestContext, serve: RequestListener, settings?: object) {
  const site = createServer(serve).listen(0, '127.0.0.1')
  await once(site, 'listening')
  const { port } = site.address() as AddressInfo

  const profile = await mkdtemp(join(tmpdir(), 'fresta-'))
  if (settings) await writeFile(join(profile, 'settings.json'), JSON.stringify(settings))
  const socketPath = socketPathFor(profile)
  const agent = new Client({ name: 'e2e', version: '1' })
  await agent.connect(
    new StdioClientTransport({
      command: program,
      args: [
        join(resources, 'app.asar/out/main/connector.js'),
        socketPath,
        '--hidden',
        '--quiet',
        `--user-data-dir=${profile}`,
      ],
      env: { ...(process.env as Record<string, string>), ELECTRON_RUN_AS_NODE: '1' },
    }),
  )
  // Only now, so that the agent has already looked for a browser that was closed. The feature is
  // one that people set, and does not touch the sandbox: it starts as ever.
  const browser = spawn(
    program,
    [
      '--enable-features=WaylandWindowDecorations',
      '--hidden',
      '--use-mock-keychain',
      '--quiet',
      `--user-data-dir=${profile}`,
      // For the tests that press as a person would.
      '--remote-debugging-port=0',
      '--lang=en',
    ],
    { stdio: 'inherit', env: { ...process.env, FRESTA_TEST_DOWNLOADS_DIR: join(profile, 'got') } },
  )
  context.after(async () => {
    await agent.close()
    browser.kill()
    site.close()
  })

  while (!existsSync(socketPath)) await sleep(50, undefined, { signal: context.signal })

  const answer = async (name: string, input: Record<string, unknown> = {}) => {
    const { content, isError } = await agent.callTool({ name, arguments: input })
    const text = (content as { text?: string }[]).map((part) => part.text ?? '').join('\n')
    return { text, isError: isError === true }
  }
  const call = async (name: string, input: Record<string, unknown> = {}): Promise<string> => {
    const { text, isError } = await answer(name, input)
    assert.ok(!isError, `${name}: ${text}`)
    return text
  }
  const refOf = (page: string, label: string): number => {
    const line = page.split('\n').find((text) => text.includes(label) && /\[\d+\]/.test(text))
    return Number(/\[(\d+)\]/.exec(line ?? '')?.[1])
  }
  await call('open_tab', { url: `http://127.0.0.1:${port}` })
  return { call, answer, refOf, profile, press: (selector: string) => press(profile, selector) }
}

/** The person's click, on the first page of the browser that has `selector`, its own screens too. */
async function press(profile: string, selector: string): Promise<void> {
  const active = await readFile(join(profile, 'DevToolsActivePort'), 'utf8')
  const list = await fetch(`http://127.0.0.1:${active.split('\n')[0] ?? ''}/json/list`)
  const targets = (await list.json()) as { type: string; webSocketDebuggerUrl: string }[]
  for (const target of targets.filter(({ type }) => type === 'page')) {
    const socket = new WebSocket(target.webSocketDebuggerUrl)
    await once(socket, 'open')
    let sent = 0
    const send = async (method: string, params: object): Promise<unknown> => {
      const id = ++sent
      socket.send(JSON.stringify({ id, method, params }))
      for (;;) {
        const [event] = (await once(socket, 'message')) as [MessageEvent<string>]
        const message = JSON.parse(event.data) as { id?: number; result?: unknown }
        if (message.id === id) return message.result
      }
    }
    try {
      const found = (await send('Runtime.evaluate', {
        expression: `JSON.stringify(document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect())`,
        returnByValue: true,
      })) as { result: { value?: string } }
      if (found.result.value === undefined) continue
      const box = JSON.parse(found.result.value) as Record<'x' | 'y' | 'width' | 'height', number>
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 })
      }
      return
    } finally {
      socket.close()
    }
  }
  assert.fail(`Nothing to press at ${selector}`)
}

void test(
  'an agent opens a page, fills it in and reads the answer',
  { timeout: 90_000 },
  async (context) => {
    const { call, refOf } = await drive(context, (_, response) => {
      response.setHeader('content-type', 'text/html').end(PAGE)
    })
    const page = await call('read_page')
    await call('type_text', { ref: refOf(page, 'Name'), text: 'Ada' })
    await call('click', { ref: refOf(page, 'Greet') })
    assert.match(await call('read_page'), /Hello Ada/)
  },
)

// Hidden, there is nobody to ask: a download taken for the agent's would be refused, not saved.
void test(
  'what a person presses, in the toolbar or on the page, downloads as theirs',
  { timeout: 90_000 },
  async (context) => {
    let isAutomatic = false
    const { call, press, profile } = await drive(
      context,
      (request, response) => {
        if (request.url === '/file') {
          response.setHeader('content-disposition', 'attachment; filename="e2e.csv"').end('a,b')
          return
        }
        const start = isAutomatic ? '<script>document.querySelector("a").click()</script>' : ''
        response
          .setHeader('content-type', 'text/html')
          .end(`<a href="/file" download>Get file</a>${start}`)
      },
      { agentDownloads: 'ask' },
    )
    const saved = async (name: string): Promise<void> => {
      const path = join(profile, 'got', name)
      while (!existsSync(path)) await sleep(50, undefined, { signal: context.signal })
    }
    await call('read_page')
    isAutomatic = true
    await press('[aria-label="Reload"]')
    await saved('e2e.csv')
    isAutomatic = false
    await call('navigate', { to: 'reload' })
    await press('a[href="/file"]')
    await saved('e2e 2.csv')
  },
)

// Hidden, there is nobody to ask: what must be allowed first is refused.
void test(
  'a download that needs a yes is not given to the agent',
  { timeout: 90_000 },
  async (context) => {
    const { call, answer, refOf } = await drive(
      context,
      (request, response) => {
        if (request.url !== '/file') {
          response.setHeader('content-type', 'text/html').end('<a href="/file">Get file</a>')
          return
        }
        response.setHeader('content-disposition', 'attachment; filename="e2e.csv"').end('a,b')
      },
      { agentDownloads: 'ask' },
    )
    await call('click', { ref: refOf(await call('read_page'), 'Get file') })
    const waited = await answer('wait_for_download', { seconds: 20 })
    assert.ok(waited.isError, waited.text)
    assert.match(waited.text, /e2e\.csv.*was not downloaded/)
  },
)

for (const [how, args, env] of [
  ['--no-sandbox', ['--no-sandbox'], {}],
  ['ELECTRON_DISABLE_SANDBOX', [], { ELECTRON_DISABLE_SANDBOX: '1' }],
  ['--in-process-gpu', ['--in-process-gpu'], {}],
  ['a feature that removes a wall', ['--disable-features=AudioServiceSandbox'], {}],
] as const) {
  void test(`with ${how} it does not run, and leaves the profile unopened`, async () => {
    const profile = await mkdtemp(join(tmpdir(), 'fresta-'))
    const { status, stderr } = spawnSync(
      program,
      [...args, '--hidden', '--use-mock-keychain', '--quiet', `--user-data-dir=${profile}`],
      { encoding: 'utf8', timeout: 30_000, env: { ...process.env, ...env } },
    )
    assert.equal(status, SANDBOX_REFUSED, stderr)
    assert.match(stderr, /does not run without its sandbox/)
    // `Singleton*` is the lock file of macOS and Linux: that it was not taken is proved there only.
    const left = await readdir(profile)
    assert.deepEqual(
      left.filter((name) => name === 'profiles' || name.startsWith('Singleton')),
      [],
    )
  })
}

void test(
  'an agent is told at once that the sandbox is off',
  {
    timeout: 15_000,
    skip: process.platform === 'darwin' && '`open` does not tell how the browser ended',
  },
  async (context) => {
    const profile = await mkdtemp(join(tmpdir(), 'fresta-'))
    const agent = new Client({ name: 'e2e', version: '1' })
    context.after(() => agent.close())
    await agent.connect(
      new StdioClientTransport({
        command: program,
        args: [
          join(resources, 'app.asar/out/main/connector.js'),
          socketPathFor(profile),
          '--no-sandbox',
          '--hidden',
          '--quiet',
          `--user-data-dir=${profile}`,
        ],
        env: { ...(process.env as Record<string, string>), ELECTRON_RUN_AS_NODE: '1' },
      }),
    )
    const { content, isError } = await agent.callTool({ name: 'list_tabs', arguments: {} })
    assert.ok(isError)
    assert.match(JSON.stringify(content), /does not run without its sandbox/)
  },
)

// Hosted machines have no Windows Hello, so the answer must be that it cannot ask.
test(
  'the program that asks Windows Hello runs',
  { skip: process.platform !== 'win32' && 'only on Windows' },
  (context) => {
    const check = join(resources, 'PersonCheck.exe')
    const { status, stderr } = spawnSync(check, ['0', 'Test'], {
      encoding: 'utf8',
      timeout: 30_000,
    })
    context.diagnostic(stderr)
    assert.equal(status, 2, stderr)
  },
)
