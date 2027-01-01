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
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { z } from 'zod'
import { socketPathFor } from '../../src/main/agents/address.ts'
import { program, resources } from './harness.ts'

const connector = join(resources, 'app.asar/out/main/connector.js')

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
    buttons: () =>
      onScreen(
        profile,
        '#ask',
        `[...document.querySelectorAll('.ask-card footer button')]
          .map((button) => button.textContent).join()`,
      ),
    /** Presses `label` on the card of the question, once it is there; it takes no press at first. */
    answer: async (label: string): Promise<void> => {
      await until(context.signal, 'the question', async () => (await state()).prompt !== null)
      await until(context.signal, `${label} on the card`, async () => {
        await onScreen(
          profile,
          '#ask',
          `[...document.querySelectorAll('.ask-card footer button')]
            .find((button) => button.textContent === ${JSON.stringify(label)})?.click()`,
        )
        return (await state()).prompt === null
      })
    },
  }
}

/** What is on this computer, and all that arrived there. */
async function thisComputer(context: TestContext) {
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
  return { arrived, there: `127.0.0.1:${String((local.address() as AddressInfo).port)}` }
}

void test(
  'a site from outside reaches this computer only after the person says yes',
  { timeout: 180_000 },
  async (context) => {
    const { arrived, there } = await thisComputer(context)
    // The site from outside tries every way at once, from a script of the head on.
    let reports: string[] = []
    // A page says when all it tried has ended, so that none of it arrives later in the test.
    let loads = 0
    let done = 0
    const port = await serve(context, (request, response) => {
      if (request.url === '/redirect') {
        response.writeHead(302, { location: `http://${there}/redirected` }).end()
        return
      }
      if (request.url === '/') loads++
      if (request.url?.startsWith('/done/')) {
        done++
        reports.push(request.url.slice('/done/'.length))
      }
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
    const finished = () => until(context.signal, 'every page to end', () => done === loads)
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
    // Anyone on the way to a site without HTTPS can write its pages: no yes to it is kept.
    // The card is drawn a moment after the question is there.
    let buttons: string | undefined
    await until(context.signal, 'the card drawn', async () => (buttons = await app.buttons()))
    assert.equal(buttons, 'No,This time')
    await app.answer('This time')
    await until(context.signal, 'all that the page tries', all)
    await finished()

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
    // Its icon too, which the browser asks for once the page is there.
    await until(context.signal, 'the address typed', () => {
      return arrived.includes('/typed') && arrived.includes('/favicon.ico')
    })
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
    assert.match(said, /choose \\"This time\\"/)
    assert.equal((await app.state()).prompt, null)
    await nothing()
    await call('open_tab', { url: outside })
    await until(context.signal, 'what the person allowed', all)
    await finished()
    await agent.close()
    await app.stop()
    await rm(profile, { recursive: true, force: true, maxRetries: 5 })
  },
)

void test(
  'a frame or page with no site of its own asks in nobody’s name',
  { timeout: 180_000 },
  async (context) => {
    const { arrived, there } = await thisComputer(context)
    const reports: string[] = []
    const port = await serve(context, (request, response) => {
      const url = request.url ?? ''
      const site = (name: string) =>
        `http://${name}:${String((request.socket.address() as AddressInfo).port)}`
      const say = (body: string): void => {
        response.setHeader('content-type', 'text/html').end(`<!doctype html>${body}`)
      }
      const script = (code: string) => `<script>${code}</script>`
      // Text for a script, with nothing in it that ends the script early.
      const quoted = (text: string) => JSON.stringify(text).replaceAll('<', '\\u003c')
      if (url.startsWith('/done/')) reports.push(url.slice('/done/'.length))
      // An ad that leaves its own address for a `data:` one, which then reaches in.
      if (url === '/ad') {
        const inner = script(
          `fetch('http://${there}/from-data').then(() => true, () => false)
            .then((went) => parent.postMessage(went, '*'))`,
        )
        say(script(`location = 'data:text/html,' + encodeURIComponent(${quoted(inner)})`))
        return
      }
      if (url === '/framed' || url === '/framed-asking') {
        const own = url === '/framed' ? '' : `fetch('http://${there}/from-parent')`
        say(
          script(`onmessage = (event) => fetch('/done/data-' + event.data); ${own}`) +
            `<iframe src="${site('ad.test')}/ad"></iframe>`,
        )
        return
      }
      // The same ad, with a page of a site outside in an `<embed>`, which it then sends here.
      if (url === '/ad-embed') {
        const inner = script(
          `const page = document.createElement('embed')
          page.type = 'text/html'
          let loads = 0
          page.onload = () => {
            if (++loads === 1) page.src = 'http://${there}/from-embed'
            else parent.postMessage('moved', '*')
          }
          page.src = '${site('public.test')}/leaf'
          document.body.append(page)`,
        )
        say(
          script(`location = 'data:text/html,' + encodeURIComponent(${quoted('<body>' + inner)})`),
        )
        return
      }
      if (url === '/framed-embed') {
        say(
          script(`onmessage = (event) => fetch('/done/embed-' + event.data)`) +
            `<iframe src="${site('ad.test')}/ad-embed"></iframe>`,
        )
        return
      }
      // A `blob:` page of a site outside, whose icon is on this computer.
      if (url === '/blob') {
        const inner =
          `<link rel="icon" href="http://${there}/icon">` +
          script(`onload = () => fetch('${site('public.test')}/done/blob')`)
        say(
          script(
            `location = URL.createObjectURL(new Blob([${quoted(inner)}], { type: 'text/html' }))`,
          ),
        )
        return
      }
      if (url === '/with-icon') {
        say(`<link rel="icon" href="http://${there}/local-icon">`)
        return
      }
      // A local page with a frame from outside that sends itself back to it, as after a sign-in.
      if (url === '/sign-in') {
        say(`<iframe src="${site('public.test')}/return"></iframe>`)
        return
      }
      if (url === '/return') {
        say(script(`location = '${site('localhost')}/done/returned'`))
        return
      }
      say('')
    })
    const profile = await mkdtemp(join(tmpdir(), 'fresta-'))
    const app = await start(context, profile)
    const open = async (host: string, path: string): Promise<void> => {
      await app.open(`http://${host}:${String(port)}${path}`)
    }
    const told = (what: string, times: number) =>
      until(context.signal, what, () => reports.filter((one) => one === what).length === times)

    await open('localhost', '/framed')
    await told('data-false', 1)
    await open('public.test', '/framed')
    await told('data-false', 2)
    assert.equal((await app.state()).prompt, null)
    assert.equal(arrived.length, 0, arrived.join())

    // Nor with the yes of the page it is in.
    await open('public.test', '/framed-asking')
    await told('data-false', 3)
    await app.answer('This time')
    await until(context.signal, 'what the parent asked', () => arrived.includes('/from-parent'))
    await open('public.test', '/framed-asking')
    await told('data-false', 4)
    await until(context.signal, 'the parent again', () => {
      return arrived.filter((one) => one === '/from-parent').length === 2
    })
    assert.ok(!arrived.includes('/from-data'), 'a data: frame reached this computer')

    await open('public.test', '/framed-embed')
    await told('embed-moved', 1)
    assert.equal((await app.state()).prompt, null, 'asked in the name of the page in the embed')
    assert.ok(!arrived.includes('/from-embed'), 'an embed reached this computer')

    await open('public.test', '/blob')
    await told('blob', 1)
    // The icon of a blob: page would be asked for by now: before that of a page opened after it.
    await open('localhost', '/with-icon')
    await until(context.signal, 'the local icon', () => arrived.includes('/local-icon'))
    assert.ok(!arrived.includes('/icon'), 'the icon of a blob: page reached this computer')

    await open('localhost', '/sign-in')
    await told('returned', 1)
    assert.equal((await app.state()).prompt, null)

    await app.stop()
    await rm(profile, { recursive: true, force: true, maxRetries: 5 })
  },
)
