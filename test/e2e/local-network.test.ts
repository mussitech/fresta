/**
 * A site from outside asks before it reaches this computer, in the packaged app. A page from outside
 * cannot be had on loopback, so Chromium is told, by a switch that only who starts it can give, that
 * `public.test` is at 127.0.0.1: the name is what Fresta goes by, and the product is as shipped.
 * Needs `npm run package:dir` first. FRESTA_APP points it at another executable.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { z } from 'zod'
import { socketPathFor } from '../../src/main/agents/address.ts'

const mac = `dist/mac${process.arch === 'arm64' ? '-arm64' : ''}/Fresta.app/Contents/MacOS/Fresta`
const packaged =
  { darwin: mac, win32: 'dist/win-unpacked/Fresta.exe' }[process.platform as string] ??
  'dist/linux-unpacked/fresta'
const program = resolve(process.env['FRESTA_APP'] ?? packaged)
const connector = join(
  dirname(program),
  process.platform === 'darwin' ? '../Resources' : 'resources',
  'app.asar/out/main/connector.js',
)

const TARGETS = z.array(
  z.object({ type: z.string(), url: z.string(), webSocketDebuggerUrl: z.string() }),
)
const MESSAGE = z.tuple([z.object({ data: z.string() })])
const REPLY = z.object({ id: z.number().optional(), result: z.unknown().optional() })
const EVALUATED = z.object({ result: z.object({ value: z.string().optional() }) })
const STATE = z.object({
  prompt: z.object({ origin: z.string(), permissions: z.array(z.string()) }).nullable(),
  siteRules: z.array(
    z.object({ origin: z.string(), permission: z.string(), app: z.string(), answer: z.string() }),
  ),
})

async function serve(context: TestContext, listener: RequestListener): Promise<number> {
  const server = createServer(listener).listen(0, '127.0.0.1')
  await once(server, 'listening')
  context.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return (server.address() as AddressInfo).port
}

async function until(signal: AbortSignal, what: string, isSo: () => unknown): Promise<void> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
  while (!(await isSo())) {
    await sleep(50, undefined, { signal: deadline }).catch((cause: unknown) => {
      throw new Error(`Still waiting for ${what}`, { cause })
    })
  }
}

/** What `expression` says in the browser's own screen whose address ends with `screen`. */
async function onScreen(
  profile: string,
  screen: 'index.html' | '#ask',
  expression: string,
): Promise<string | undefined> {
  const active = await readFile(join(profile, 'DevToolsActivePort'), 'utf8')
  const list = await fetch(`http://127.0.0.1:${active.split('\n')[0] ?? ''}/json/list`)
  for (const target of TARGETS.parse(await list.json())) {
    if (!target.url.startsWith('file:') || !target.url.endsWith(screen)) continue
    const socket = new WebSocket(target.webSocketDebuggerUrl)
    const within = { signal: AbortSignal.timeout(20_000) }
    try {
      await once(socket, 'open', within)
      const params = { expression, returnByValue: true, awaitPromise: true }
      socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params }))
      for (;;) {
        const [event] = MESSAGE.parse(await once(socket, 'message', within))
        const reply = REPLY.parse(JSON.parse(event.data))
        if (reply.id !== 1) continue
        const { value } = EVALUATED.parse(reply.result).result
        if (value !== undefined) return value
        break
      }
    } finally {
      socket.close()
    }
  }
  return undefined
}

/** The packaged app on `profile`, with no window. */
async function start(context: TestContext, profile: string) {
  await rm(join(profile, 'DevToolsActivePort'), { force: true })
  const browser = spawn(
    program,
    [
      '--hidden',
      '--quiet',
      '--use-mock-keychain',
      '--lang=en',
      '--remote-debugging-port=0',
      '--host-resolver-rules=MAP *.test 127.0.0.1',
      `--user-data-dir=${profile}`,
    ],
    { stdio: 'inherit' },
  )
  const exited = once(browser, 'exit')
  const stop = async (): Promise<void> => {
    if (browser.exitCode !== null || browser.signalCode !== null) return
    browser.kill()
    await exited
  }
  context.after(stop)
  const state = async () => {
    const said = await onScreen(
      profile,
      'index.html',
      'window.browser?.getState().then((state) => JSON.stringify(state))',
    )
    return STATE.parse(JSON.parse(said ?? 'null'))
  }
  const run = (command: object) =>
    onScreen(
      profile,
      'index.html',
      `window.browser.run(${JSON.stringify(command)}).then(() => 'ran')`,
    )
  await until(context.signal, 'the browser', async () => {
    return existsSync(join(profile, 'DevToolsActivePort')) && (await state().catch(() => null))
  })
  return {
    stop,
    state,
    open: (url: string) => run({ type: 'new-tab', url }),
    run,
    /** Presses `label` on the card, which takes no press at first. */
    answer: (label: string) =>
      until(context.signal, `${label} on the card`, async () => {
        await onScreen(
          profile,
          '#ask',
          `[...document.querySelectorAll('.ask-card footer button')]
            .find((button) => button.textContent === ${JSON.stringify(label)})?.click()`,
        )
        return (await state()).prompt === null
      }),
  }
}

void test(
  'a site from outside reaches this computer only after the person says yes',
  { timeout: 180_000 },
  async (context) => {
    // What is on this computer, and all that arrived there.
    const arrived: string[] = []
    const local = createServer((request, response) => {
      arrived.push(request.url ?? '')
      response.setHeader('access-control-allow-origin', '*').end('ok')
    })
    local.on('upgrade', (request, socket) => {
      arrived.push(request.url ?? '')
      socket.destroy()
    })
    local.listen(0, '127.0.0.1')
    await once(local, 'listening')
    context.after(() => {
      local.closeAllConnections()
      local.close()
    })
    const there = `127.0.0.1:${(local.address() as AddressInfo).port}`

    // The site from outside tries every way at once, from a script of the head on.
    let reports: string[] = []
    const port = await serve(context, (request, response) => {
      if (request.url === '/redirect') {
        response.writeHead(302, { location: `http://${there}/redirected` }).end()
        return
      }
      if (request.url?.startsWith('/done/')) reports.push(request.url.slice('/done/'.length))
      response.setHeader('content-type', 'text/html').end(`<!doctype html><head><script>
        const at = (path) => fetch('http://${there}' + path).then(() => true, () => false)
        const many = Array.from({ length: 500 }, (_, one) => at('/many/' + one))
        const redirected = fetch('/redirect').then(() => true, () => false)
        const socket = new Promise((done) => {
          const ws = new WebSocket('ws://${there}/socket')
          ws.onerror = ws.onclose = () => done()
        })
        Promise.all([...many, redirected, socket]).then(([first]) => fetch('/done/' + first))
        </script>
        <script type="speculationrules">{"prefetch":[{"urls":["http://${there}/ahead"]}]}</script>
        </head><body><iframe src="http://${there}/frame"></iframe>`)
    })
    const outside = `http://public.test:${String(port)}`
    const profile = await mkdtemp(join(tmpdir(), 'fresta-'))
    const ways = ['/many/499', '/redirected', '/socket', '/frame']
    const all = () => ways.every((way) => arrived.includes(way))
    const nothing = async (): Promise<void> => {
      // What would go does so at once: a moment is enough to see it.
      await sleep(1000, undefined, { signal: context.signal })
      assert.deepEqual(arrived, [])
    }
    const asked = (app: Awaited<ReturnType<typeof start>>) =>
      until(context.signal, 'the question', async () => (await app.state()).prompt !== null)

    let app = await start(context, profile)
    await app.open(outside)
    await asked(app)
    assert.deepEqual((await app.state()).prompt, {
      origin: outside,
      permissions: ['local-network'],
    })
    await nothing()
    await app.answer('No')
    await until(context.signal, 'the page told no', () => reports.includes('false'))
    // One answer ended the one question: no other is behind it.
    await nothing()

    await app.stop()
    app = await start(context, profile)
    reports = []
    await app.open(outside)
    await until(context.signal, 'the page told no again', () => reports.includes('false'))
    assert.equal((await app.state()).prompt, null)
    await nothing()

    const [rule] = (await app.state()).siteRules
    assert.deepEqual(rule, {
      origin: outside,
      permission: 'local-network',
      app: '',
      answer: 'no',
    })
    await app.run({ type: 'forget-permission', rule })
    await app.open(outside)
    await asked(app)
    await nothing()
    await app.answer('Always here')
    await until(context.signal, 'all that the page tries', all)
    assert.ok(!arrived.includes('/ahead'), 'loaded ahead')

    await app.stop()
    app = await start(context, profile)
    arrived.length = 0
    await app.open(outside)
    await until(context.signal, 'all again, without a question', all)
    assert.equal((await app.state()).prompt, null)

    // A page of this computer is not asked about what is on it.
    arrived.length = 0
    const here = await serve(context, (_, response) => {
      response
        .setHeader('content-type', 'text/html')
        .end(`<script>fetch('http://${there}/from-local', { mode: 'no-cors' })</script>`)
    })
    await app.open(`http://localhost:${String(here)}`)
    await until(context.signal, 'the local page', () => arrived.includes('/from-local'))
    await app.open(`http://${there}/typed`)
    await until(context.signal, 'the address typed', () => arrived.includes('/typed'))
    assert.equal((await app.state()).prompt, null)

    // An agent is refused, and told why, unless the person said yes to the site.
    const agent = new Client({ name: 'e2e', version: '1' })
    await agent.connect(
      new StdioClientTransport({
        command: program,
        args: [connector, socketPathFor(profile), '--hidden', '--quiet'],
        env: { ...(process.env as Record<string, string>), ELECTRON_RUN_AS_NODE: '1' },
      }),
    )
    context.after(() => agent.close())
    const call = async (name: string, input: Record<string, unknown>): Promise<string> =>
      JSON.stringify((await agent.callTool({ name, arguments: input })).content)
    arrived.length = 0
    reports = []
    let said = await call('open_tab', { url: `http://other.test:${String(port)}` })
    await until(context.signal, 'the agent’s page told no', () => reports.includes('false'))
    said += await call('list_tabs', {})
    assert.match(said, /Fresta refused to let a site reach this computer/)
    assert.equal((await app.state()).prompt, null)
    await nothing()
    await call('open_tab', { url: outside })
    await until(context.signal, 'what the person allowed', all)
    await agent.close()
    await app.stop()
    await rm(profile, { recursive: true, force: true, maxRetries: 5 })
  },
)
