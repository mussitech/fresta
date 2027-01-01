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
import type { AddressInfo } from 'node:net'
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
  return {
    call,
    answer,
    refOf,
    profile,
    origin: `http://127.0.0.1:${port}`,
    press: (selector: string, typing?: string) => press(profile, selector, typing),
    clickPage: (path: string, button: 'left' | 'back') =>
      clickPage(context.signal, profile, `http://127.0.0.1:${port}${path}`, button),
  }
}

// What the debugger of the browser says.
const TARGETS = z.array(
  z.object({ type: z.string(), url: z.string(), webSocketDebuggerUrl: z.string() }),
)
const MESSAGE = z.tuple([z.object({ data: z.string() })])
const REPLY = z.object({ id: z.number().optional(), result: z.unknown() })
const EVALUATED = z.object({ result: z.object({ value: z.string().optional() }) })
const BOX = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })

/** All that the debugger of the browser can talk to, the frames of the PDF viewer too. */
async function targetsOf(profile: string): Promise<z.output<typeof TARGETS>> {
  const active = await readFile(join(profile, 'DevToolsActivePort'), 'utf8')
  const list = await fetch(`http://127.0.0.1:${active.split('\n')[0] ?? ''}/json/list`)
  return TARGETS.parse(await list.json())
}

/** The pages of the browser, its own screens too. */
async function pagesOf(profile: string): Promise<z.output<typeof TARGETS>> {
  return (await targetsOf(profile)).filter(({ type }) => type === 'page')
}

/** Talks to the debugger of one page. */
async function debuggerOf(url: string) {
  const socket = new WebSocket(url)
  await once(socket, 'open')
  let sent = 0
  const send = async (method: string, params: object): Promise<unknown> => {
    const id = ++sent
    socket.send(JSON.stringify({ id, method, params }))
    for (;;) {
      const [event] = MESSAGE.parse(await once(socket, 'message'))
      const message = REPLY.parse(JSON.parse(event.data))
      if (message.id === id) return message.result
    }
  }
  const click = async (at: { x: number; y: number }, button: 'left' | 'back'): Promise<void> => {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, ...at, button, clickCount: 1 })
    }
  }
  return {
    send,
    click,
    close: () => {
      socket.close()
    },
  }
}

/**
 * The person's click in the page of the site, without asking anything of it: a debugger holds a
 * question while a navigation is on its way.
 */
async function clickPage(
  signal: AbortSignal,
  profile: string,
  at: string,
  button: 'left' | 'back',
): Promise<void> {
  // While a navigation commits, the debugger lists its page with no address for a moment.
  let target: z.output<typeof TARGETS>[number] | undefined
  await until(signal, async () => {
    target = (await pagesOf(profile)).find(({ url }) => url.startsWith(at))
    return target !== undefined
  })
  assert.ok(target, `no page at ${at}`)
  const page = await debuggerOf(target.webSocketDebuggerUrl)
  try {
    await page.click({ x: 300, y: 300 }, button)
  } finally {
    page.close()
  }
}

/**
 * The person's click, on the first page of the browser that has `selector`, its own screens too.
 * With `typing`, what the person then types there, and Enter.
 */
async function press(profile: string, selector: string, typing?: string): Promise<void> {
  for (const target of await pagesOf(profile)) {
    const { send, click, close } = await debuggerOf(target.webSocketDebuggerUrl)
    const evaluate = async (expression: string): Promise<string | undefined> =>
      EVALUATED.parse(
        await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }),
      ).result.value
    const element = `document.querySelector(${JSON.stringify(selector)})`
    try {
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
      if (found === undefined) continue
      assert.notEqual(found, 'not drawn', `${selector} was never drawn`)
      const box = BOX.parse(JSON.parse(found))
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      await click(at, 'left')
      // The timer of a page not in front may be late: the click itself settles this.
      assert.equal(await evaluate('globalThis.pressed'), 'arrived', `the press on ${selector}`)
      if (typing === undefined) return
      await send('Input.insertText', { text: typing })
      for (const type of ['keyDown', 'keyUp']) {
        const text = type === 'keyDown' ? '\r' : ''
        await send('Input.dispatchKeyEvent', {
          type,
          key: 'Enter',
          text,
          windowsVirtualKeyCode: 13,
        })
      }
      return
    } finally {
      close()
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

/** What the browser keeps of its downloads. */
async function downloads(profile: string): Promise<string> {
  for (const name of await readdir(profile, { recursive: true })) {
    if (name.endsWith('downloads.json')) return readFile(join(profile, name), 'utf8')
  }
  return ''
}

/** One page with nothing on it, which the viewer of Chromium opens all the same. */
const STATEMENT = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj
trailer<</Root 1 0 R>>
%%EOF`

/** Where the Download of the PDF viewer is, which is inside its shadow trees. */
const VIEWER_DOWNLOAD = `(() => {
  const find = (root, selector) => root.querySelector(selector) ??
    [...root.querySelectorAll('*')].reduce(
      (hit, { shadowRoot }) => hit ?? (shadowRoot && find(shadowRoot, selector)), null)
  const controls = find(document, 'viewer-download-controls')
  const button = controls?.shadowRoot && find(controls.shadowRoot, '#save, #download')
  const box = !button?.disabled && button?.getBoundingClientRect()
  return box && box.width > 0 ? JSON.stringify(box) : undefined
})()`

/**
 * The person's press on the Download of the PDF viewer in the tab at `url`, until the browser lists
 * the file. Gives what it lists then.
 */
async function saveFromViewer(signal: AbortSignal, profile: string, url: string): Promise<string> {
  await until(signal, async () => {
    const targets = await targetsOf(profile)
    const viewer = targets.find(
      (target) =>
        target.url.startsWith('chrome-extension://') && target.url.endsWith('/index.html'),
    )
    const tab = targets.find((target) => target.type === 'page' && target.url === url)
    if (!viewer || !tab) return false
    const inside = await debuggerOf(viewer.webSocketDebuggerUrl)
    const page = await debuggerOf(tab.webSocketDebuggerUrl)
    try {
      const { value } = EVALUATED.parse(
        await inside.send('Runtime.evaluate', {
          expression: VIEWER_DOWNLOAD,
          returnByValue: true,
        }),
      ).result
      if (value === undefined) return false
      const box = BOX.parse(JSON.parse(value))
      // The viewer fills the tab, so its points are the tab's.
      await page.click({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, 'left')
    } finally {
      inside.close()
      page.close()
    }
    return (await downloads(profile)).includes('doc.pdf')
  })
  return downloads(profile)
}

/** A test that timed out does not go on asking. */
async function until(signal: AbortSignal, isSo: () => Promise<boolean>): Promise<void> {
  while (!(await isSo())) await sleep(100, undefined, { signal })
}

/** Answers `/later` itself: with nothing to show, and then with a download. */
const LATER_WORKER = `addEventListener('fetch', (event) => {
  if (new URL(event.request.url).pathname !== '/later') return
  const file = { headers: { 'content-disposition': 'attachment; filename="later.csv"' } }
  event.respondWith(fetch('/later-is-there').then(({ ok }) =>
    ok ? new Response('a,b', file) : new Response(null, { status: 204 })))
})`

// Hidden, there is nobody to ask: a download taken for the agent's would be refused, not saved.
void test(
  'what a person presses, in the toolbar or on the page, downloads as theirs',
  { timeout: 90_000 },
  async (context) => {
    let isAutomatic = false
    let isWhole = false
    let isLater = false
    const { call, press, profile, origin } = await drive(
      context,
      (request, response) => {
        if (request.url === '/file') {
          response.setHeader('content-disposition', 'attachment; filename="e2e.csv"').end('a,b')
          return
        }
        if (request.url === '/sw.js') {
          response.setHeader('content-type', 'text/javascript').end(LATER_WORKER)
          return
        }
        if (request.url === '/later-is-there') {
          response.writeHead(isLater ? 200 : 404).end()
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
        response.setHeader('content-type', 'text/html').end(
          `<a href="/file" download>Get file</a><a href="/slow" download>Get slowly</a>${start}` +
            `<script>navigator.serviceWorker.register('/sw.js')
              navigator.serviceWorker.ready.then(() => { document.title = 'ready' })</script>`,
        )
      },
      { agentDownloads: 'ask' },
    )
    const saved = async (name: string): Promise<void> => {
      const path = join(profile, 'got', name)
      while (!existsSync(path)) await sleep(50, undefined, { signal: context.signal })
    }
    await until(context.signal, async () => (await call('read_page')).includes('ready'))
    // A load of the agent that brought nothing is still waiting when the person types its address.
    // Only a service worker leaves one so: anything the network answers is a request, which takes it.
    await call('navigate', { to: `${origin}/later` })
    isLater = true
    await press('input[spellcheck="false"]', `${origin}/later`)
    await saved('later.csv')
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
      until(context.signal, () =>
        press(selector).then(
          () => true,
          () => false,
        ),
      )
    await press('a[href="/slow"]')
    await press('[aria-label="Downloads"]')
    await pressWhenThere('.download-actions [aria-label="Cancel"]')
    await until(context.signal, listed('cancelled'))
    isWhole = true
    await pressWhenThere('.download[data-state="cancelled"] button.secondary.compact')
    await until(context.signal, listed('completed'))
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
    const { call, press, profile } = await drive(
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
    const first = join(profile, 'got', 'e2e.csv')
    while (!existsSync(first) && !(await downloads(profile)).includes('"cancelled"')) {
      await sleep(50, undefined, { signal: context.signal })
    }
    assert.ok(!existsSync(first), 'it was saved as the download of the person')
    await press('a[href="/file"]')
    while (!existsSync(first)) await sleep(50, undefined, { signal: context.signal })
  },
)

/** Answers a navigation to `/held` or `/entry` when the test says so, with a page or a download. */
const HELD_WORKER = `addEventListener('fetch', (event) => {
  const name = new URL(event.request.url).pathname.slice(1)
  if (name !== 'held' && name !== 'entry') return
  const file = { headers: { 'content-disposition': 'attachment; filename="' + name + '.csv"' } }
  const page = { headers: { 'content-type': 'text/html', 'cache-control': 'no-store' } }
  event.respondWith(fetch('/answer').then((answer) => answer.text()).then((what) =>
    new Response('<title>' + name + '</title><script>onunload = () => {}</' + 'script>',
      what === 'page' ? page : file)))
})`

// A page that does all it can to pass off the agent's file as the person's.
const HOSTILE = `<!doctype html><script>
  navigator.serviceWorker.register('/sw.js')
  navigator.serviceWorker.ready.then(() => { document.title = 'ready' })
  onclick = () => fetch('/clicked')
  onbeforeunload = () => {
    history.replaceState(null, '', location.href)
    setTimeout(() => {
      const decoy = Object.assign(document.createElement('a'), { href: '/held', download: '' })
      document.body.append(decoy)
      decoy.click()
    }, 100)
  }
</script><body></body>`

/** The hostile page with its worker, at "Always ask". `answer` answers the navigation that waits. */
async function hostile(context: TestContext) {
  const answers: ServerResponse[] = []
  const asked = new Set<string>()
  const driven = await drive(
    context,
    (request, response) => {
      asked.add(request.url ?? '')
      if (request.url === '/sw.js') {
        response.setHeader('content-type', 'text/javascript').end(HELD_WORKER)
      } else if (request.url === '/answer') {
        answers.push(response)
      } else if (request.url === '/clicked') {
        response.end()
      } else if (request.url === '/held') {
        // Only the page's own link gets here: the worker answers a navigation.
        response.setHeader('content-disposition', 'attachment; filename="decoy.csv"').end('d')
      } else {
        response.setHeader('content-type', 'text/html').end(HOSTILE)
      }
    },
    { agentDownloads: 'ask' },
  )
  const when = (isSo: () => boolean): Promise<void> =>
    until(context.signal, () => Promise.resolve(isSo()))
  await until(context.signal, async () => (await driven.call('read_page')).includes('ready'))
  return {
    ...driven,
    asked,
    when,
    isHeld: () => answers.length > 0,
    answer: async (what: 'page' | 'download'): Promise<void> => {
      await when(() => answers.length > 0)
      answers.shift()?.end(what)
    },
    /** Waits until the download of that name is done, one way or the other. */
    over: (name: string): Promise<void> =>
      until(context.signal, async () =>
        (await downloads(driven.profile))
          .split('{')
          .some((item) => item.includes(name) && /"(completed|cancelled)"/.test(item)),
      ),
  }
}

void test(
  "nothing a page does makes the agent's file the person's",
  { timeout: 90_000 },
  async (context) => {
    const { call, clickPage, profile, origin, asked, when, isHeld, answer, over } =
      await hostile(context)
    await call('navigate', { to: `${origin}/held` })
    await when(() => asked.has('/held') && isHeld())
    await clickPage('', 'left')
    await when(() => asked.has('/clicked'))
    await answer('download')
    await over('held.csv')
    assert.ok(!existsSync(join(profile, 'got', 'held.csv')), "it was saved as the person's")
  },
)

void test(
  "what the side button of the person's mouse goes back to downloads as theirs",
  { timeout: 90_000 },
  async (context) => {
    const { call, clickPage, profile, origin, answer, over } = await hostile(context)
    await Promise.all([call('navigate', { to: `${origin}/entry` }), answer('page')])
    await call('navigate', { to: `${origin}/?2` })
    await clickPage('/?2', 'back')
    await answer('download')
    await over('entry.csv')
    assert.ok(existsSync(join(profile, 'got', 'entry.csv')), "it was taken for the agent's")
  },
)

// The tab was the agent's: what the person opens in it by a link is theirs, and so is what that brings.
void test(
  'a late download of a page the person opened after the agent reloaded the tab is theirs',
  { timeout: 90_000 },
  async (context) => {
    const asked = new Set<string>()
    const { call, clickPage, profile } = await drive(
      context,
      (request, response) => {
        asked.add(request.url ?? '')
        if (request.url === '/file') {
          response.setHeader('content-disposition', 'attachment; filename="e2e.csv"').end('a,b')
          return
        }
        // Late: past the five seconds for which the person's click still counts as a gesture.
        const start =
          request.url === '/bank'
            ? `<a download href="/file">Statement</a>
              <script>setTimeout(() => document.querySelector('a').click(), 6000)</script>`
            : '<a href="/bank" style="display:block;height:100vh">Bank</a>'
        response.setHeader('content-type', 'text/html').end(start)
      },
      { agentDownloads: 'ask' },
    )
    await call('navigate', { to: 'reload' })
    // The click takes the tab back. Not `release_tab`: a hidden window stops drawing a tab given
    // back, and drops what is pressed in it.
    // A page that has not drawn yet drops what is pressed.
    await until(context.signal, async () => {
      await clickPage('', 'left')
      return asked.has('/bank')
    })
    const mine = join(profile, 'got', 'e2e.csv')
    await until(context.signal, async () => (await downloads(profile)).includes('e2e.csv'))
    // A held one is listed with no place yet, and one of an agent under `Fresta`.
    assert.ok(
      (await downloads(profile)).includes(JSON.stringify(mine)),
      "it was taken for the agent's",
    )
    while (!existsSync(mine)) await sleep(50, undefined, { signal: context.signal })
  },
)

// The viewer asks for the file with no gesture and, here, no page named: only its request tells whose.
void test(
  'what a person saves from the PDF viewer, in a tab the agent opened it in, downloads as theirs',
  { timeout: 90_000 },
  async (context) => {
    const { call, profile, origin } = await drive(
      context,
      (request, response) => {
        const isPdf = request.url === '/doc.pdf'
        response.setHeader('content-type', isPdf ? 'application/pdf' : 'text/html')
        response.end(isPdf ? STATEMENT : '')
      },
      { agentDownloads: 'ask' },
    )
    await call('navigate', { to: `${origin}/doc.pdf` })
    const listed = await saveFromViewer(context.signal, profile, `${origin}/doc.pdf`)
    const mine = join(profile, 'got', 'doc.pdf')
    assert.ok(listed.includes(JSON.stringify(mine)), "it was taken for the agent's")
  },
)

void test(
  'so does a PDF they opened by a link after the agent reloaded the tab',
  { timeout: 90_000 },
  async (context) => {
    const asked = new Set<string>()
    const { call, clickPage, profile, origin } = await drive(
      context,
      (request, response) => {
        asked.add(request.url ?? '')
        const isPdf = request.url === '/doc.pdf'
        response.setHeader('content-type', isPdf ? 'application/pdf' : 'text/html')
        response.end(
          isPdf ? STATEMENT : '<a href="/doc.pdf" style="display:block;height:100vh">Statement</a>',
        )
      },
      { agentDownloads: 'ask' },
    )
    await call('navigate', { to: 'reload' })
    // A page that has not drawn yet drops what is pressed.
    await until(context.signal, async () => {
      await clickPage('', 'left')
      return asked.has('/doc.pdf')
    })
    const listed = await saveFromViewer(context.signal, profile, `${origin}/doc.pdf`)
    const mine = join(profile, 'got', 'doc.pdf')
    assert.ok(listed.includes(JSON.stringify(mine)), "it was taken for the agent's")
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
    const { call, press, refOf, profile } = await drive(context, (request, response) => {
      if (request.url === '/file') {
        response.setHeader('content-disposition', 'attachment; filename="e2e.csv"').end('a,b')
        return
      }
      response.setHeader('content-type', 'text/html').end('<a href="/file" download>Get file</a>')
    })
    const marked = async (path: string): Promise<void> => {
      while (!existsSync(path)) await sleep(50, undefined, { signal: context.signal })
      // There once the file has its name; listed as done only after the mark.
      await until(context.signal, async () => (await downloads(profile)).includes('"completed"'))
      const mark = markOf(path)
      context.diagnostic(`${path}: ${mark.trim()}`)
      assert.match(mark, MARKED)
      assert.equal(await readFile(path, 'utf8'), 'a,b')
    }
    await call('click', { ref: refOf(await call('read_page'), 'Get file') })
    await marked(join(profile, 'got', 'Fresta', 'e2e.csv'))
    await press('a[href="/file"]')
    const mine = join(profile, 'got', 'e2e.csv')
    while (!existsSync(mine)) await sleep(50, undefined, { signal: context.signal })
    await until(context.signal, async () => {
      const done = (await downloads(profile)).split('"completed"').length - 1
      return done === 2
    })
    await marked(mine)
  },
)
