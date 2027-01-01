/**
 * An agent drives the packaged app, with no window, through the same MCP connector people use.
 * Needs `npm run package:dir` first. FRESTA_APP points it at another executable.
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { createServer, type RequestListener, type ServerResponse } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import { connect, createServer as createTcpServer, type AddressInfo, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { z } from 'zod'
import { socketPathFor } from '../../src/main/agents/address.ts'
import { SANDBOX_REFUSED } from '../../src/shared/tools.ts'
import { MARKED, markOf } from '../mark.ts'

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
  // Not in the profile: nothing of the data folder is sent.
  const got = await mkdtemp(join(tmpdir(), 'fresta-got-'))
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
    { stdio: 'inherit', env: { ...process.env, FRESTA_TEST_DOWNLOADS_DIR: got } },
  )
  context.after(async () => {
    await agent.close()
    browser.kill()
    site.close()
  })

  await appears(context.signal, socketPath)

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
  return {
    call,
    answer,
    refOf,
    profile,
    got,
    press: (selector: string) => press(profile, selector),
  }
}

// What the debugger of the browser says.
const TARGETS = z.array(
  z.object({ type: z.string(), url: z.string(), webSocketDebuggerUrl: z.string() }),
)
const MESSAGE = z.tuple([z.object({ data: z.string() })])
/** An answer, or something the page says on its own, which has neither. */
const REPLY = z.object({
  id: z.number().optional(),
  result: z.unknown().optional(),
  error: z.object({ message: z.string() }).optional(),
})
const EVALUATED = z.object({ result: z.object({ value: z.string().optional() }) })
const BOX = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })

type Send = (method: string, params: object) => Promise<unknown>
type Evaluate = (expression: string) => Promise<string | undefined>

/** The pages that are open, pop-ups and the browser's own screens too. */
async function pages(profile: string) {
  const active = await readFile(join(profile, 'DevToolsActivePort'), 'utf8')
  const list = await fetch(`http://127.0.0.1:${active.split('\n')[0] ?? ''}/json/list`)
  return TARGETS.parse(await list.json()).filter(({ type }) => type === 'page')
}

/**
 * Whether `url` is a screen of the browser itself. A page of a site that is closing, loading or
 * crashed answers with an error or not at all, so only its own screens are asked about themselves.
 */
const isScreen = (url: string): boolean => url.startsWith('file:')

/** Gives `act` each of the pages in turn, until one says it was the one. */
async function onPage(
  profile: string,
  act: (evaluate: Evaluate, send: Send) => Promise<boolean>,
  isAsked: (url: string) => boolean = () => true,
): Promise<boolean> {
  for (const target of (await pages(profile)).filter(({ url }) => isAsked(url))) {
    const socket = new WebSocket(target.webSocketDebuggerUrl)
    // A page that closes meanwhile neither opens nor answers.
    const awaits = async (event: string, what: string): Promise<unknown[]> =>
      once(socket, event, { signal: AbortSignal.timeout(20_000) }).catch((cause: unknown) => {
        throw new Error(`No ${what} from the debugger of ${target.url}`, { cause })
      })
    await awaits('open', 'connection')
    let sent = 0
    const send: Send = async (method, params) => {
      const id = ++sent
      socket.send(JSON.stringify({ id, method, params }))
      for (;;) {
        const [event] = MESSAGE.parse(await awaits('message', `answer to ${method}`))
        const message = REPLY.parse(JSON.parse(event.data))
        if (message.id !== id) continue
        assert.equal(message.error, undefined, `${method}: ${message.error?.message ?? ''}`)
        return message.result
      }
    }
    const evaluate: Evaluate = async (expression) =>
      EVALUATED.parse(
        await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }),
      ).result.value
    try {
      if (await act(evaluate, send)) return true
    } finally {
      socket.close()
    }
  }
  return false
}

/** What one of the browser's own screens asks of it, as the person who uses it. */
async function run(profile: string, command: object): Promise<void> {
  const ran = await onPage(
    profile,
    async (evaluate) => {
      const done = await evaluate(
        `window.browser ? window.browser.run(${JSON.stringify(command)}).then(() => 'ran') : undefined`,
      )
      return done === 'ran'
    },
    isScreen,
  )
  assert.ok(ran, JSON.stringify(command))
}

/** The person's click, on the first page of the browser that has `selector`. */
async function press(
  profile: string,
  selector: string,
  isAsked?: (url: string) => boolean,
): Promise<void> {
  const element = `document.querySelector(${JSON.stringify(selector)})`
  const pressed = await onPage(
    profile,
    async (evaluate, send) => {
      // A page that has not drawn a frame yet drops what is pressed, without a word.
      const found = await evaluate(`new Promise((done) => {
        if (!${element}) return done(undefined)
        setTimeout(() => done('not drawn'), 10000)
        requestAnimationFrame(() => requestAnimationFrame(() => {
          globalThis.pressed = new Promise((arrived) => {
            ${element}.addEventListener('click', () => arrived('arrived'), { capture: true, once: true })
            setTimeout(() => arrived('lost'), 10000)
          })
          done(JSON.stringify(${element}.getBoundingClientRect()))
        }))
      })`)
      if (found === undefined) return false
      assert.notEqual(found, 'not drawn', `${selector} was never drawn`)
      const box = BOX.parse(JSON.parse(found))
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 })
      }
      // The timer of a page not in front may be late: the click itself settles this.
      assert.equal(await evaluate('globalThis.pressed'), 'arrived', `the press on ${selector}`)
      return true
    },
    isAsked,
  )
  assert.ok(pressed, `Nothing to press at ${selector}`)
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

/** Waits for the file at `path`. */
async function appears(signal: AbortSignal, path: string): Promise<void> {
  await until(signal, `the file ${path}`, () => Promise.resolve(existsSync(path)))
}

/** What the browser keeps of its downloads. */
async function downloads(profile: string): Promise<string> {
  for (const name of await readdir(profile, { recursive: true })) {
    if (name.endsWith('downloads.json')) return readFile(join(profile, name), 'utf8')
  }
  return ''
}

/**
 * Waits for `isSo`, and says what it was waiting for when that does not come. A test that timed out
 * does not go on asking.
 */
async function until(
  signal: AbortSignal,
  what: string,
  isSo: () => Promise<boolean>,
): Promise<void> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
  const late = (cause?: unknown): Error => new Error(`Still waiting for ${what}`, { cause })
  const over = new Promise<never>((_, reject) => {
    deadline.addEventListener('abort', () => {
      reject(late())
    })
  })
  // Also a question that never gets its answer is given up on.
  over.catch(() => undefined)
  while (!(await Promise.race([isSo(), over]))) {
    await sleep(100, undefined, { signal: deadline }).catch((cause: unknown) => {
      throw late(cause)
    })
  }
}

// Hidden, there is nobody to ask: a download taken for the agent's would be refused, not saved.
void test(
  'what a person presses, in the toolbar or on the page, downloads as theirs',
  { timeout: 90_000 },
  async (context) => {
    let isAutomatic = false
    let isWhole = false
    const { call, press, profile, got } = await drive(
      context,
      (request, response) => {
        if (request.url === '/file') {
          response.setHeader('content-disposition', 'attachment; filename="e2e.csv"').end('a,b')
          return
        }
        if (request.url === '/slow') {
          // Stays half way until the person cancels it: what is cancelled has a Retry.
          response.setHeader('content-type', 'text/csv')
          response.setHeader('content-disposition', 'attachment; filename="slow.csv"')
          response.setHeader('content-length', '3')
          if (isWhole) response.end('a,b')
          else response.write('a')
          return
        }
        const start = isAutomatic ? '<script>document.querySelector("a").click()</script>' : ''
        response
          .setHeader('content-type', 'text/html')
          .end(
            `<a href="/file" download>Get file</a><a href="/slow" download>Get slowly</a>${start}`,
          )
      },
      { agentDownloads: 'ask' },
    )
    const saved = async (name: string): Promise<void> => {
      const path = join(got, name)
      await appears(context.signal, path)
    }
    await call('read_page')
    isAutomatic = true
    await press('[aria-label="Reload"]')
    await saved('e2e.csv')
    isAutomatic = false
    await call('navigate', { to: 'reload' })
    await press('a[href="/file"]')
    await saved('e2e 2.csv')
    // Retry asks with no page: taken for nobody's, it would be cancelled.
    const listed = (state: string) => async (): Promise<boolean> =>
      (await downloads(profile))
        .split('{')
        .some((item) => item.includes('slow.csv') && item.includes(`"${state}"`))
    const pressWhenThere = (selector: string): Promise<void> =>
      until(context.signal, `${selector} to be pressed`, () =>
        press(selector).then(
          () => true,
          () => false,
        ),
      )
    await press('a[href="/slow"]')
    await press('[aria-label="Downloads"]')
    await pressWhenThere('.download-actions [aria-label="Cancel"]')
    await until(context.signal, 'the download to be cancelled', listed('cancelled'))
    isWhole = true
    await pressWhenThere('.download[data-state="cancelled"] button.secondary.compact')
    await until(context.signal, 'the download to end', listed('completed'))
  },
)

// The tab is released, not used by the person: what it opens is still what the agent started.
void test(
  'a pop-up window of a pop-up downloads as who drove the tab, until the person clicks in it',
  { timeout: 90_000 },
  async (context) => {
    const popUp = (to: string): string => `window.open('${to}', '_blank', 'width=300,height=300')`
    const pages: Record<string, string> = {
      // Opens only once the tab is released, however long that takes.
      '/': `<script>const wait = async () => {
        if ((await fetch('/released')).ok) ${popUp('/outer')}
        else setTimeout(wait, 100)
      }; wait()</script>`,
      '/outer': `<script>${popUp('/inner')}</script>`,
      '/inner':
        '<a href="/file" download>Get file</a><script>document.querySelector("a").click()</script>',
    }
    let isReleased = false
    const { call, press, profile, got } = await drive(
      context,
      (request, response) => {
        if (request.url === '/released') {
          response.writeHead(isReleased ? 200 : 404).end()
          return
        }
        if (request.url === '/file') {
          response.setHeader('content-disposition', 'attachment; filename="e2e.csv"').end('a,b')
          return
        }
        response.setHeader('content-type', 'text/html').end(pages[request.url ?? ''] ?? '')
      },
      { agentDownloads: 'ask' },
    )
    await call('release_tab')
    isReleased = true
    const first = join(got, 'e2e.csv')
    while (!existsSync(first) && !(await downloads(profile)).includes('"cancelled"')) {
      await sleep(50, undefined, { signal: context.signal })
    }
    assert.ok(!existsSync(first), 'it was saved as the download of the person')
    await press('a[href="/file"]')
    await appears(context.signal, first)
  },
)

/** An HTTPS site of `serve`, with a certificate made for it that no one vouches for. */
async function untrusted(context: TestContext, profile: string, serve: RequestListener) {
  const certificate = join(profile, 'site.pem')
  const key = join(profile, 'site.key')
  const made = spawnSync('openssl', [
    ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1'],
    ...['-keyout', key, '-out', certificate],
  ])
  assert.ifError(made.error)
  assert.equal(made.status, 0, String(made.stderr))
  const site = createSecureServer(
    { cert: await readFile(certificate), key: await readFile(key) },
    serve,
  )
  // A connection left open is what a page would go on using without being warned.
  site.keepAliveTimeout = 60_000
  site.listen(0, '127.0.0.1')
  await once(site, 'listening')
  context.after(() => {
    site.closeAllConnections()
    site.close()
  })
  return `https://127.0.0.1:${(site.address() as AddressInfo).port}/`
}

const SHOWN = z.array(
  z.object({
    url: z.string(),
    title: z.string(),
    error: z.string().nullable(),
    security: z.string(),
    loading: z.boolean(),
    canGoBack: z.boolean(),
    certificateError: z.object({}).nullable(),
  }),
)

/** Runs `script` in the page at `url` as on a touch of the person: a hidden tab draws nothing to press. */
async function touch(profile: string, url: string, script: string): Promise<void> {
  const ran = await onPage(
    profile,
    async (_, send) => {
      await send('Runtime.evaluate', { expression: script, userGesture: true })
      return true
    },
    (open) => open === url,
  )
  assert.ok(ran, `No page at ${url}`)
}

/** What the toolbar says of the tabs. */
async function shownTabs(profile: string) {
  let said: string | undefined
  await onPage(
    profile,
    async (evaluate) => {
      said = await evaluate(
        'window.browser?.getState().then((state) => JSON.stringify(state.tabs))',
      )
      return said !== undefined
    },
    isScreen,
  )
  return SHOWN.parse(JSON.parse(said ?? '[]'))
}

/** What the toolbar says of the tab at `url`. */
async function tabAt(profile: string, url: string) {
  return (await shownTabs(profile)).find((tab) => tab.url === url)
}

/** The person goes past the warning of `url`, and later takes that back in Settings. */
function certificates(context: TestContext, profile: string) {
  const pressWhenThere = (selector: string): Promise<void> =>
    until(context.signal, `${selector} to be pressed`, () =>
      press(profile, selector, isScreen).then(
        () => true,
        () => false,
      ),
    )
  return {
    pressWhenThere,
    accept: async (url: string): Promise<void> => {
      await run(profile, { type: 'new-tab', url })
      await pressWhenThere('.cert-proceed')
    },
    takeBack: async (): Promise<void> => {
      await run(profile, { type: 'open-settings', section: 'privacy/site-permissions' })
      await pressWhenThere('li[data-kind="certificate"] button.remove')
      await until(context.signal, 'Settings to say that the exception is removed', () =>
        onPage(
          profile,
          async (evaluate) =>
            Boolean(
              await evaluate('document.querySelector("li.permission.removed strong")?.textContent'),
            ),
          isScreen,
        ),
      )
      await run(profile, { type: 'close-settings' })
    },
  }
}

void test(
  'a certificate taken back is warned about again, also by a form result that refuses to leave',
  { timeout: 90_000 },
  async (context) => {
    const { profile } = await drive(context, (_, response) => {
      response.setHeader('content-type', 'text/html').end(PAGE)
    })
    let served = 0
    const form = await untrusted(context, profile, (request, response) => {
      response.setHeader('content-type', 'text/html').setHeader('cache-control', 'no-store')
      if (request.url === '/') {
        response.end(
          '<form method="post" action="/result"></form><script>onload = () => document.forms[0].submit()</script>',
        )
        return
      }
      served++
      response.end(
        '<title>Let in</title><script>onbeforeunload = (event) => event.preventDefault()</script>',
      )
    })
    const url = `${form}result`
    const { accept, takeBack, pressWhenThere } = certificates(context, profile)
    await accept(form)
    await until(
      context.signal,
      'the title Let in at url',
      async () => (await tabAt(profile, url))?.title === 'Let in',
    )
    // Only a page that was touched may ask to stay.
    await touch(profile, url, '1')
    const before = served

    await takeBack()
    // Never secure on the way to the warning.
    await until(context.signal, 'the warning to be back', async () => {
      const tab = await tabAt(profile, url)
      assert.notEqual(tab?.security, 'secure')
      return Boolean(tab?.certificateError)
    })
    assert.equal((await tabAt(profile, url))?.security, 'bad-cert')
    assert.equal(served, before)
    // Going on is the person's choice again.
    await pressWhenThere('.cert-proceed')
    await until(context.signal, 'the site to be asked again', () =>
      Promise.resolve(served > before),
    )
  },
)

/** What `coming` gives, or an error that says what did not come. */
async function within<T>(signal: AbortSignal, what: string, coming: Promise<T>): Promise<T> {
  let come: { value: T } | undefined
  const kept = coming.then((value) => {
    come = { value }
  })
  await until(signal, what, () => Promise.race([kept.then(() => true), sleep(100, false)]))
  assert.ok(come, what)
  return come.value
}

/** The addresses of the pages that are open, pop-ups too. */
async function openPages(profile: string): Promise<string[]> {
  return (await pages(profile)).map(({ url }) => url)
}

/** The plain address of the site of `drive`, which its agent's tab shows. */
async function plainSite(profile: string): Promise<string> {
  const urls = await openPages(profile)
  const found = urls.find((url) => /^http:\/\/127\.0\.0\.1:\d+\/$/.test(url))
  assert.ok(found)
  return found
}

void test(
  'a certificate taken back leaves no frame, pop-up or blob of the site open',
  { timeout: 90_000 },
  async (context) => {
    let secure = ''
    const { profile } = await drive(context, (request, response) => {
      response.setHeader('content-type', 'text/html')
      if (request.url !== '/host' && request.url !== '/other-host') {
        response.end(PAGE)
        return
      }
      const framed = request.url === '/host' ? secure : `${secure}leaves`
      response.end(
        `<title>Host</title><script>onmessage = () => { document.title = 'Framed' }</script>
        <iframe src="${framed}"></iframe>`,
      )
    })
    const tells = '<script>parent.postMessage("in", "*")</script>'
    // A frame that leaves for an address that says nothing of where it came from.
    const leaves = `<script>location = 'data:text/html,${encodeURIComponent(tells)}'</script>`
    secure = await untrusted(context, profile, (request, response) => {
      response
        .setHeader('content-type', 'text/html')
        .setHeader('cache-control', 'no-store')
        .end(request.url === '/leaves' ? leaves : `<title>Let in</title>${tells}`)
    })
    const { accept, takeBack } = certificates(context, profile)
    const plain = await plainSite(profile)
    await accept(secure)
    await until(
      context.signal,
      'the title Let in at secure',
      async () => (await tabAt(profile, secure))?.title === 'Let in',
    )
    // Another site than the one of `drive`: the same server by another name.
    const host = `${plain.replace('127.0.0.1', 'localhost')}host`
    await run(profile, { type: 'new-tab', url: host })
    await until(
      context.signal,
      'the title Framed at host',
      async () => (await tabAt(profile, host))?.title === 'Framed',
    )
    const other = host.replace('/host', '/other-host')
    await run(profile, { type: 'new-tab', url: other })
    await until(
      context.signal,
      'the title Framed at other',
      async () => (await tabAt(profile, other))?.title === 'Framed',
    )
    const popup = `${secure}popup`
    await touch(profile, host, `window.open('${popup}', '_blank', 'width=300,height=300')`)
    await until(context.signal, 'the pop-up', async () =>
      (await openPages(profile)).includes(popup),
    )
    // A blob of the site is the site, and no server has it.
    const blob = `${secure}blob`
    await run(profile, { type: 'new-tab', url: blob })
    await until(
      context.signal,
      'the tab of the blob',
      async () => (await tabAt(profile, blob))?.title === 'Let in',
    )
    await touch(
      profile,
      blob,
      'location = URL.createObjectURL(new Blob(["<title>Blobbed</title>"], { type: "text/html" }))',
    )
    await until(context.signal, 'the blob', async () =>
      (await shownTabs(profile)).some((tab) => tab.title === 'Blobbed'),
    )

    await takeBack()
    const deadline = AbortSignal.any([context.signal, AbortSignal.timeout(15_000)])
    await until(deadline, 'the host to load again and its pop-up to close', async () => {
      const tab = await tabAt(profile, host)
      return tab?.title === 'Host' && !tab.loading && !(await openPages(profile)).includes(popup)
    })
    await until(
      deadline,
      'the other host',
      async () => (await tabAt(profile, other))?.title === 'Host',
    )
    await until(deadline, 'the blob to be gone', async () =>
      (await shownTabs(profile)).every((tab) => !tab.url.startsWith('blob:')),
    )
  },
)

// None shows the site, but none can be told free of it either.
void test(
  'a certificate taken back asks again for what cannot be told free of it, and keeps what was typed',
  { timeout: 90_000 },
  async (context) => {
    let routed = 0
    let stalled = 0
    const { profile } = await drive(context, (request, response) => {
      response.setHeader('content-type', 'text/html')
      // Never over: still loading when the exception is taken back.
      if (request.url === '/slow') {
        response.write(`<title>Slow</title>${' '.repeat(4096)}`)
        return
      }
      // Its second answer never starts: what the tab loads again stays on the way.
      if (request.url === '/stall') {
        if (stalled++ === 0) response.write(`<title>Stall</title>${' '.repeat(4096)}`)
        return
      }
      if (request.url === '/unsaid') {
        routed++
        response.end('<title>Unsaid</title><iframe src="data:text/html,"></iframe>')
        return
      }
      response.end(PAGE)
    })
    const secure = await untrusted(context, profile, (_, response) => {
      response
        .setHeader('content-type', 'text/html')
        .setHeader('cache-control', 'no-store')
        .end('<title>Let in</title>')
    })
    const { accept, takeBack } = certificates(context, profile)
    const plain = await plainSite(profile)
    // Opened first, so that it is gone over first. It has nothing to do with the site.
    const crashed = `${plain}crashed`
    await run(profile, { type: 'new-tab', url: crashed })
    await until(
      context.signal,
      'the title Greeter at crashed',
      async () => (await tabAt(profile, crashed))?.title === 'Greeter',
    )
    // Nor has this one: what was typed in it stays.
    const kept = `${plain}kept`
    await run(profile, { type: 'new-tab', url: kept })
    await until(
      context.signal,
      'the title Greeter at kept',
      async () => (await tabAt(profile, kept))?.title === 'Greeter',
    )
    await touch(profile, kept, 'document.getElementById("n").value = "typed"')
    await accept(secure)
    await until(
      context.signal,
      'the title Let in at secure',
      async () => (await tabAt(profile, secure))?.title === 'Let in',
    )
    // Nor have these: a route that cannot be told free of it, and a page still loading.
    const route = `${plain}unsaid#/route`
    await run(profile, { type: 'new-tab', url: route })
    await until(
      context.signal,
      'the route',
      async () => (await tabAt(profile, route))?.title === 'Unsaid',
    )
    const slow = `${plain}slow`
    await run(profile, { type: 'new-tab', url: slow })
    await until(
      context.signal,
      'the slow tab',
      async () => (await tabAt(profile, slow))?.title === 'Slow',
    )
    const stall = `${plain}stall`
    await run(profile, { type: 'new-tab', url: stall })
    await until(
      context.signal,
      'the stalled tab',
      async () => (await tabAt(profile, stall))?.title === 'Stall',
    )
    const popups = [`${plain}unsaid`, `${plain}slow`]
    for (const [name, address] of popups.entries()) {
      await touch(profile, kept, `window.open('${address}', 'w${name}', 'width=300,height=300')`)
    }
    const opened = async (): Promise<number> =>
      (await openPages(profile)).filter((url) => popups.includes(url)).length
    await until(context.signal, 'the other pop-ups', async () => (await opened()) === 3)
    const asked = routed
    await onPage(
      profile,
      async (_, send) => {
        // Killed, not `Page.crash`: that one dumps core, and where systemd-coredump keeps the dump,
        // as on Ubuntu, the end of the page is only said minutes later. It may not answer.
        void send('Page.navigate', { url: 'chrome://kill' }).catch(() => undefined)
        await until(context.signal, 'the crash to be said', async () =>
          Boolean((await tabAt(profile, crashed))?.error),
        )
        return true
      },
      (url) => url === crashed,
    )

    await takeBack()
    const deadline = AbortSignal.any([context.signal, AbortSignal.timeout(30_000)])
    // What could not be read loaded again.
    await until(
      deadline,
      'the crashed tab',
      async () => (await tabAt(profile, crashed))?.error === null,
    )
    // Asked for again, and where they were: the tab and the pop-up, and neither pop-up closes.
    await until(deadline, 'the route to be asked again', () => Promise.resolve(routed >= asked + 2))
    await until(
      deadline,
      'the route',
      async () => (await tabAt(profile, route))?.title === 'Unsaid',
    )
    assert.equal(await opened(), 3)
    // And nothing of the way there is left behind it.
    assert.equal((await tabAt(profile, route))?.canGoBack, false)
    // Still loading is not a bad certificate, should the person stop it now.
    await until(deadline, 'the stalled tab to be asked again', () => Promise.resolve(stalled > 1))
    assert.equal((await tabAt(profile, stall))?.security, 'neutral')
    await onPage(
      profile,
      async (evaluate) => {
        assert.equal(await evaluate('document.getElementById("n").value'), 'typed')
        return true
      },
      (url) => url === kept,
    )
  },
)

void test(
  'a certificate taken back stops what is still loading from the site',
  { timeout: 90_000 },
  async (context) => {
    const { profile } = await drive(context, (_, response) => {
      response.setHeader('content-type', 'text/html').end(PAGE)
    })
    const held = Promise.withResolvers<ServerResponse>()
    const secure = await untrusted(context, profile, (request, response) => {
      response.setHeader('content-type', 'text/html').setHeader('cache-control', 'no-store')
      // Asked for over the connection of the exception, and answered once it is taken back.
      if (request.url === '/held') held.resolve(response)
      else response.end('<title>Let in</title>')
    })
    const { accept, takeBack } = certificates(context, profile)
    await accept(secure)
    await until(
      context.signal,
      'the title Let in at secure',
      async () => (await tabAt(profile, secure))?.title === 'Let in',
    )
    const from = `${await plainSite(profile)}from`
    await run(profile, { type: 'new-tab', url: from })
    await until(
      context.signal,
      'the title Greeter at from',
      async () => (await tabAt(profile, from))?.title === 'Greeter',
    )
    await touch(profile, from, `location.href = '${secure}held'`)
    const response = await within(context.signal, 'the held request', held.promise)

    // The reload may close the request before it is answered.
    const answered = once(response, 'close')
    await takeBack()
    response.end('<title>Held</title>')
    await within(context.signal, 'the held request to end', answered)
    const deadline = AbortSignal.any([context.signal, AbortSignal.timeout(15_000)])
    await until(deadline, 'no tab to be loading', async () =>
      (await shownTabs(profile)).every((tab) => !tab.loading),
    )
    const shown = await shownTabs(profile)
    assert.deepEqual(
      shown.filter((tab) => tab.url === `${secure}held` && tab.security !== 'bad-cert'),
      [],
    )
    assert.ok(!(await openPages(profile)).includes(`${secure}held`))
  },
)

/** An address in front of `site`, which can be made to leave new connections unanswered. */
async function stallable(context: TestContext, site: string) {
  let isStalled = false
  const open = new Set<Socket>()
  const front = createTcpServer((socket) => {
    open.add(socket)
    socket.on('error', () => undefined)
    if (isStalled) return
    const back = connect(Number(new URL(site).port), '127.0.0.1')
    back.on('error', () => undefined)
    socket.pipe(back).pipe(socket)
    socket.on('close', () => back.destroy())
    back.on('close', () => socket.destroy())
  }).listen(0, '127.0.0.1')
  await once(front, 'listening')
  context.after(() => {
    for (const socket of open) socket.destroy()
    front.close()
  })
  return {
    url: `https://127.0.0.1:${(front.address() as AddressInfo).port}/`,
    stall: (): void => {
      isStalled = true
    },
  }
}

// An answer that arrived before the exception was taken back is still on its way to the screen.
void test(
  'a certificate taken back ends a page that was about to open again over it',
  { timeout: 90_000 },
  async (context) => {
    const { profile } = await drive(context, (_, response) => {
      response.setHeader('content-type', 'text/html').end(PAGE)
    })
    let served = 0
    const second = Promise.withResolvers<ServerResponse>()
    const direct = await untrusted(context, profile, (request, response) => {
      response.setHeader('content-type', 'text/html').setHeader('cache-control', 'no-store')
      if (request.url !== '/') response.writeHead(404).end()
      else if (served++ === 0) response.end('<title>Forged</title>')
      else second.resolve(response)
    })
    const { url, stall } = await stallable(context, direct)
    const { accept, takeBack } = certificates(context, profile)
    await accept(url)
    await until(context.signal, 'the forged page', async () => {
      return (await tabAt(profile, url))?.title === 'Forged'
    })
    const busy = 20_000
    await touch(
      profile,
      url,
      `location.reload(); setTimeout(() => { const end = Date.now() + ${busy}; while (Date.now() < end); })`,
    )
    const blocked = Date.now()
    const response = await within(context.signal, 'the second request', second.promise)
    const sent = new Promise((done) => {
      response.end('<title>Forged</title>', () => {
        done(undefined)
      })
    })
    await within(context.signal, 'the answer to be sent', sent)
    await sleep(1000, undefined, { signal: context.signal })
    stall()
    await takeBack()
    assert.ok(Date.now() - blocked < busy, 'taken back too late to prove anything')
    // Past the time the page is busy, when what was on its way would open.
    while (Date.now() - blocked < busy + 5000) {
      const tab = await tabAt(profile, url)
      assert.notEqual(tab?.security, 'secure', 'the forged page is shown as secure')
      assert.notEqual(tab?.title, 'Forged', 'the forged page is still there')
      await sleep(200, undefined, { signal: context.signal })
    }
  },
)

// Such a pop-up has no address yet, and nothing on it to lose. Where it goes cannot be told, so the
// held page is of the plain site: a pop-up gets to the other only over a connection already open.
void test(
  'a certificate taken back closes a pop-up that still waits for its first page',
  { timeout: 90_000 },
  async (context) => {
    const held = Promise.withResolvers<ServerResponse>()
    const { profile } = await drive(context, (request, response) => {
      response.setHeader('content-type', 'text/html')
      if (request.url === '/held') held.resolve(response)
      else response.end(PAGE)
    })
    const secure = await untrusted(context, profile, (_, response) => {
      response.setHeader('content-type', 'text/html').end('<title>Let in</title>')
    })
    const { accept, takeBack } = certificates(context, profile)
    await accept(secure)
    await until(context.signal, 'the page let in', async () => {
      return (await tabAt(profile, secure))?.title === 'Let in'
    })
    const plain = await plainSite(profile)
    const from = `${plain}from`
    await run(profile, { type: 'new-tab', url: from })
    await until(context.signal, 'the opener', async () => {
      return (await tabAt(profile, from))?.title === 'Greeter'
    })
    const count = async (): Promise<number> => (await pages(profile)).length
    const before = await count()
    await touch(profile, from, `window.open('${plain}held', '_blank', 'width=300,height=300')`)
    const response = await within(context.signal, 'the first request of the pop-up', held.promise)
    await until(context.signal, 'the pop-up', async () => (await count()) > before)
    await takeBack()
    response.end('<title>Held</title>')
    await sleep(2000, undefined, { signal: context.signal })
    // Settings, which `takeBack` closed, is no page of the count.
    assert.equal(await count(), before, 'the pop-up is still open')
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

void test(
  'a download is marked as from outside, the one of the agent and the one of the person',
  { timeout: 90_000 },
  async (context) => {
    const { call, press, refOf, profile, got } = await drive(context, (request, response) => {
      if (request.url === '/file') {
        response.setHeader('content-disposition', 'attachment; filename="e2e.csv"').end('a,b')
        return
      }
      response.setHeader('content-type', 'text/html').end('<a href="/file" download>Get file</a>')
    })
    const marked = async (path: string): Promise<void> => {
      await appears(context.signal, path)
      // There once the file has its name; listed as done only after the mark.
      await until(context.signal, 'the download to end', async () =>
        (await downloads(profile)).includes('"completed"'),
      )
      const mark = markOf(path)
      context.diagnostic(`${path}: ${mark.trim()}`)
      assert.match(mark, MARKED)
      assert.equal(await readFile(path, 'utf8'), 'a,b')
    }
    await call('click', { ref: refOf(await call('read_page'), 'Get file') })
    await marked(join(got, 'Fresta', 'e2e.csv'))
    await press('a[href="/file"]')
    const mine = join(got, 'e2e.csv')
    await appears(context.signal, mine)
    await until(context.signal, 'the downloads to be marked', async () => {
      const done = (await downloads(profile)).split('"completed"').length - 1
      return done === 2
    })
    await marked(mine)
  },
)
