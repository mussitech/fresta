/**
 * An agent drives the packaged app, with no window, through the same MCP connector people use.
 * Needs `npm run package:dir` first. FRESTA_APP points it at another executable.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { type RequestListener, type ServerResponse } from 'node:http'
import { createHash, randomBytes, randomUUID, X509Certificate } from 'node:crypto'
import { createServer as createSecureServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { z } from 'zod'
import { socketPathFor } from '../../src/main/agents/address.ts'
import { childrenOf } from '../../src/main/core-dumps.ts'
import { SANDBOX_REFUSED } from '../../src/shared/tools.ts'
import { MARKED, markOf } from '../mark.ts'
import { program, resources, startBrowser } from './harness.ts'

const PAGE = `<!doctype html><title>Greeter</title>
<form onsubmit="event.preventDefault(); document.querySelector('p').textContent = 'Hello ' + n.value">
<label>Name <input id="n"></label><button>Greet</button></form><p></p>`

/** The packaged app on a profile of its own, driven by an agent, showing `serve`'s pages. */
async function drive(
  context: TestContext,
  serve: RequestListener,
  settings?: object,
  args: string[] = [],
) {
  const started = await startBrowser(context, serve, {
    args: () => args,
    ...(settings ? { settings } : {}),
  })
  const { call, profile, origin } = started
  await call('open_tab', { url: origin })
  return {
    ...started,
    press: (selector: string, typing?: string) => press(profile, selector, typing),
    clickPage: (path: string, button: 'left' | 'back') =>
      clickPage(context.signal, profile, `${origin}${path}`, button),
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

/** How long a debugger has for an answer. */
const PATIENCE = 20_000

/** Talks to the debugger of one page. */
async function debuggerOf(url: string, toOpen = PATIENCE) {
  const socket = new WebSocket(url)
  // A page that closes meanwhile neither opens nor answers.
  const awaits = async (event: string, what: string, limit: number): Promise<unknown[]> =>
    once(socket, event, { signal: AbortSignal.timeout(limit) }).catch((cause: unknown) => {
      throw new Error(`No ${what} from the debugger of ${url}`, { cause })
    })
  await awaits('open', 'connection', toOpen)
  let sent = 0
  const send = async (method: string, params: object, limit = PATIENCE): Promise<unknown> => {
    const id = ++sent
    socket.send(JSON.stringify({ id, method, params }))
    for (;;) {
      const [event] = MESSAGE.parse(await awaits('message', `answer to ${method}`, limit))
      const message = REPLY.parse(JSON.parse(event.data))
      if (message.id !== id) continue
      assert.equal(message.error, undefined, `${method}: ${message.error?.message ?? ''}`)
      return message.result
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
  const soon = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
  await waitFor(soon, `a page at ${at}`, async () => {
    target = (await pagesOf(profile)).find(({ url }) => url.startsWith(at))
    return target !== undefined
  })
  assert.ok(target)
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
async function press(
  profile: string,
  selector: string,
  typing?: string,
  isAsked: (url: string) => boolean = () => true,
): Promise<void> {
  const pressed = await onPage(
    profile,
    async (evaluate, send, click) => {
      const element = `document.querySelector(${JSON.stringify(selector)})`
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
      await click(at, 'left')
      // The timer of a page not in front may be late: the click itself settles this.
      assert.equal(await evaluate('globalThis.pressed'), 'arrived', `the press on ${selector}`)
      if (typing === undefined) return true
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

/** The real worker of the packaged app matches the folder: with no one to ask, a miss fails. */
void test(
  'an agent works in the profile that a saved rule gives its folder',
  { timeout: 90_000 },
  async (context) => {
    const key = randomUUID()
    const { call, profile, origin } = await startBrowser(
      context,
      (_, response) => {
        response.setHeader('content-type', 'text/html').end(PAGE)
      },
      {
        prepare: async (data) => {
          const project = realpathSync.native(await mkdtemp(join(tmpdir(), 'fresta-project-')))
          const work = join(data, 'profiles', 'work')
          await mkdir(work, { recursive: true })
          await writeFile(join(work, 'rules-key'), key)
          const rules = [{ folder: project, profile: key, inside: false }]
          await writeFile(
            join(data, 'agent-profiles.json'),
            JSON.stringify({ version: 1, noProject: null, rules }),
          )
          await writeFile(join(data, 'agent-profiles.on'), '')
          return project
        },
      },
    )
    await call('open_tab', { url: origin })
    const visited = async (id: string): Promise<boolean> => {
      const history = join(profile, 'profiles', id, 'history.json')
      return existsSync(history) && (await readFile(history, 'utf8')).includes(origin)
    }
    await waitFor(context.signal, 'the visit in the history of Work', () => visited('work'))
    assert.equal(await visited('default'), false)
  },
)

/** What the browser keeps of its downloads. */
async function downloads(profile: string): Promise<string> {
  // By its own path: a walk of the profile fails when the browser removes a folder under it.
  try {
    return await readFile(join(profile, 'profiles', 'default', 'downloads.json'), 'utf8')
  } catch (error) {
    // Not written yet.
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return ''
    throw error
  }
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
  await waitFor(signal, `the viewer to save ${url}`, async () => {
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
    const { call, press, profile, got, origin } = await drive(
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
      const path = join(got, name)
      while (!existsSync(path)) await sleep(50, undefined, { signal: context.signal })
    }
    await waitFor(context.signal, 'the worker', async () =>
      (await call('read_page')).includes('ready'),
    )
    // The agent's move brought nothing: the address the person then types ends it.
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
      waitFor(context.signal, `${selector} to be pressed`, () =>
        press(selector).then(
          () => true,
          () => false,
        ),
      )
    await press('a[href="/slow"]')
    await press('[aria-label="Downloads"]')
    await pressWhenThere('.download-actions [aria-label="Cancel"]')
    await waitFor(context.signal, 'the download cancelled', listed('cancelled'))
    isWhole = true
    await pressWhenThere('.download[data-state="cancelled"] button.secondary.compact')
    await waitFor(context.signal, 'the download completed', listed('completed'))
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
    waitFor(context.signal, String(isSo), () => Promise.resolve(isSo()))
  await waitFor(context.signal, 'the worker', async () =>
    (await driven.call('read_page')).includes('ready'),
  )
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
      waitFor(context.signal, `${name} to be over`, async () =>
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
    const { call, clickPage, got, origin, asked, when, isHeld, answer, over } =
      await hostile(context)
    await call('navigate', { to: `${origin}/held` })
    await when(() => asked.has('/held') && isHeld())
    await clickPage('', 'left')
    await when(() => asked.has('/clicked'))
    await answer('download')
    await over('held.csv')
    assert.ok(!existsSync(join(got, 'held.csv')), "it was saved as the person's")
  },
)

void test(
  "what the side button of the person's mouse goes back to downloads as theirs",
  { timeout: 90_000 },
  async (context) => {
    const { call, clickPage, got, origin, answer, over } = await hostile(context)
    await Promise.all([call('navigate', { to: `${origin}/entry` }), answer('page')])
    await call('navigate', { to: `${origin}/?2` })
    await clickPage('/?2', 'back')
    await answer('download')
    await over('entry.csv')
    assert.ok(existsSync(join(got, 'entry.csv')), "it was taken for the agent's")
  },
)

// The viewer asks for the file with no gesture, as what answers a Reload does: only its request tells.
void test(
  'what a person saves from the PDF viewer, in a tab an agent reloaded, downloads as theirs',
  { timeout: 90_000 },
  async (context) => {
    const asked = new Set<string>()
    const { call, clickPage, profile, got, origin } = await drive(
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
    await waitFor(context.signal, 'the PDF asked for', async () => {
      await clickPage('', 'left')
      return asked.has('/doc.pdf')
    })
    const listed = await saveFromViewer(context.signal, profile, `${origin}/doc.pdf`)
    const mine = join(got, 'doc.pdf')
    assert.ok(listed.includes(JSON.stringify(mine)), "it was taken for the agent's")
  },
)

/**
 * Whether `url` is a screen of the browser itself. A page of a site that is closing, loading or
 * crashed answers with an error or not at all, so only its own screens are asked about themselves.
 */
const isScreen = (url: string): boolean => url.startsWith('file:')

/** A screen that is stopped must not use up the time of the others. */
const SILENCE = 2_000

/** The debugger of a page that answers soon: one that is stopped, or closing, says nothing. */
async function awakeDebuggerOf(url: string) {
  const page = await debuggerOf(url, SILENCE)
  try {
    await page.send('Runtime.evaluate', { expression: '0' }, SILENCE)
    return page
  } catch (error) {
    page.close()
    throw error
  }
}

/**
 * Gives `act` each of the pages in turn, until one says it was the one. A page that does not answer
 * is passed over, and all are asked again while none says so.
 */
async function onPage(
  profile: string,
  act: (evaluate: Evaluate, send: Send, click: Click) => Promise<boolean>,
  isAsked: (url: string) => boolean = () => true,
): Promise<boolean> {
  const late = AbortSignal.timeout(PATIENCE)
  for (;;) {
    let silent: Error | undefined
    for (const target of (await pagesOf(profile)).filter(({ url }) => isAsked(url))) {
      const page = await awakeDebuggerOf(target.webSocketDebuggerUrl).catch((cause: unknown) => {
        silent = new Error(`No answer from the screen at ${target.url}`, { cause })
        // Many silent screens make a round longer than the patience.
        if (late.aborted) throw silent
        return undefined
      })
      if (!page) continue
      try {
        if (await act(evaluatorOf(page.send), page.send, page.click)) return true
      } finally {
        page.close()
      }
    }
    if (!silent) return false
    if (late.aborted) throw silent
    await sleep(100)
  }
}

type Send = (method: string, params: object) => Promise<unknown>
type Evaluate = (expression: string) => Promise<string | undefined>
type Click = Awaited<ReturnType<typeof debuggerOf>>['click']

const evaluatorOf =
  (send: Send): Evaluate =>
  async (expression) =>
    EVALUATED.parse(
      await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }),
    ).result.value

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

/**
 * Waits for `isSo`, and says what it was waiting for when that does not come. A test that timed out
 * does not go on asking.
 */
async function waitFor(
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

/** A certificate and its key, made in `folder` for `name`. */
async function certificateIn(folder: string, name: string) {
  const certificate = join(folder, `${name}.pem`)
  const key = join(folder, `${name}.key`)
  const made = spawnSync('openssl', [
    ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1'],
    ...['-keyout', key, '-out', certificate],
  ])
  assert.ifError(made.error)
  assert.equal(made.status, 0, String(made.stderr))
  return { cert: await readFile(certificate), key: await readFile(key) }
}

/** A certificate for a good site, and the switch that tells the browser to trust it, and no other. */
async function trustedCertificate() {
  const good = await certificateIn(await mkdtemp(join(tmpdir(), 'fresta-good-')), 'good')
  const spki = createHash('sha256')
    .update(new X509Certificate(good.cert).publicKey.export({ type: 'spki', format: 'der' }))
    .digest('base64')
  return { good, trusting: `--ignore-certificate-errors-spki-list=${spki}` }
}

/** An HTTPS site of `serve`, with a certificate made for it that no one vouches for. */
async function untrusted(context: TestContext, profile: string, serve: RequestListener) {
  const server = await secureSite(context, await certificateIn(profile, 'site'), serve)
  return server.url
}

async function secureSite(
  context: TestContext,
  pair: { cert: Buffer; key: Buffer },
  serve: RequestListener,
) {
  const site = createSecureServer(pair, serve)
  // A connection left open is what a page would go on using without being warned.
  site.keepAliveTimeout = 60_000
  site.listen(0, '127.0.0.1')
  await once(site, 'listening')
  context.after(() => {
    site.closeAllConnections()
    site.close()
  })
  return { site, url: `https://127.0.0.1:${(site.address() as AddressInfo).port}/` }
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
    waitFor(context.signal, `${selector} to be pressed`, () =>
      press(profile, selector, undefined, isScreen).then(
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
      await waitFor(context.signal, 'Settings to say that the exception is removed', () =>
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

/** What `coming` gives, or an error that says what did not come. */
async function within<T>(signal: AbortSignal, what: string, coming: Promise<T>): Promise<T> {
  let come: { value: T } | undefined
  const kept = coming.then((value) => {
    come = { value }
  })
  await waitFor(signal, what, () => Promise.race([kept.then(() => true), sleep(100, false)]))
  assert.ok(come, what)
  return come.value
}

// The answer arrived before the exception was taken back, and opens after: a page may do that to stay.
void test(
  'a page that came by a certificate taken back is not shown as secure, even when it opens after',
  { timeout: 90_000 },
  async (context) => {
    const { profile } = await drive(context, (_, response) => {
      response.setHeader('content-type', 'text/html').end(PAGE)
    })
    let served = 0
    const second = Promise.withResolvers<ServerResponse>()
    const url = await untrusted(context, profile, (request, response) => {
      response.setHeader('content-type', 'text/html').setHeader('cache-control', 'no-store')
      if (request.url !== '/') response.writeHead(404).end()
      else if (served++ === 0) response.end('<title>Let in</title>')
      else second.resolve(response)
    })
    const { accept, takeBack } = certificates(context, profile)
    await accept(url)
    await waitFor(context.signal, 'the page let in', async () => {
      return (await tabAt(profile, url))?.title === 'Let in'
    })
    // Busy, the page does not open what arrives for it.
    const busy = 20_000
    await touch(
      profile,
      url,
      `location.reload(); setTimeout(() => { const end = Date.now() + ${busy}; while (Date.now() < end); })`,
    )
    const blocked = Date.now()
    const response = await within(context.signal, 'the second request', second.promise)
    await new Promise<void>((sent) => response.end('<title>In flight</title>', sent))
    await takeBack()
    assert.ok(Date.now() - blocked < busy, 'taken back too late to prove anything')
    await waitFor(context.signal, 'the page on its way to open', async () => {
      const tab = await tabAt(profile, url)
      assert.notEqual(tab?.security, 'secure', 'the page is shown as secure')
      return tab?.title === 'In flight' && !tab.loading
    })
    // Answered by the page, so after what the browser asked it.
    await touch(profile, url, '1')
    assert.equal((await tabAt(profile, url))?.security, 'bad-cert')
  },
)

// The good page is busy when it is first asked when it began; the written one never came by a request.
void test(
  'after a removal, a good page is shown as secure and one written from a pop-up is not',
  { timeout: 90_000 },
  async (context) => {
    const { good, trusting } = await trustedCertificate()
    const { profile } = await drive(
      context,
      (_, response) => {
        response.setHeader('content-type', 'text/html').end(PAGE)
      },
      undefined,
      [trusting],
    )
    const busy = `addEventListener('DOMContentLoaded', () => setTimeout(() => {
      const end = Date.now() + 1000
      while (Date.now() < end);
    }))`
    let isGood = false
    const { site, url } = await secureSite(
      context,
      await certificateIn(profile, 'site'),
      (request, response) => {
        // A script that may be kept, which says who sent it.
        if (request.url === '/s.js') {
          response.setHeader('content-type', 'text/javascript')
          response.setHeader('cache-control', 'max-age=3600')
          response.end(`document.title += ' by ${isGood ? 'good' : 'bad'}'`)
          return
        }
        const kept = request.url === '/kept'
        response.setHeader('content-type', 'text/html')
        response.setHeader('cache-control', kept ? 'max-age=3600' : 'no-store')
        const title = kept ? 'Kept' : isGood ? 'Good' : 'Let in'
        const script = isGood && !kept ? `<script>${busy}</script>` : ''
        // After the removal, the next page asks for no script: Back is the first to ask for it.
        const shared = isGood && request.url === '/next' ? '' : '<script src="/s.js"></script>'
        response.end(`<title>${title}</title>${shared}${script}`)
      },
    )
    const { accept, takeBack } = certificates(context, profile)
    const shown =
      (title: string, security: string, at = url) =>
      async (): Promise<boolean> => {
        const tab = await tabAt(profile, at)
        return tab?.title === title && !tab.loading && tab.security === security
      }
    await accept(url)
    await waitFor(context.signal, 'the page let in', shown('Let in by bad', 'bad-cert'))
    const popup = `${url}popup`
    await touch(profile, url, `window.open('${popup}', 'popup', 'width=300,height=300')`)
    await waitFor(context.signal, 'the pop-up', async () =>
      (await pagesOf(profile)).some((page) => page.url === popup),
    )
    const next = `${url}next`
    await touch(profile, url, `location.href = '${next}'`)
    await waitFor(context.signal, 'the next page let in', shown('Let in by bad', 'bad-cert', next))
    isGood = true
    site.setSecureContext(good)
    site.setTicketKeys(randomBytes(48))
    await takeBack()
    await waitFor(context.signal, 'the good page', shown('Good', 'secure', next))
    // Back asks the site for the page let in and, first since the removal, for its script.
    await touch(profile, next, 'history.back()')
    await waitFor(context.signal, 'Back, to the good page', shown('Good by good', 'secure'))
    // Opened a second time, the page comes from the cache: nothing of the removed exception is in it.
    const kept = `${url}kept`
    let on = url
    for (const [at, title] of [
      [kept, 'Kept by good'],
      [url, 'Good by good'],
      [kept, 'Kept by good'],
      [url, 'Good by good'],
    ] as const) {
      await touch(profile, on, `location.href = '${at}'`)
      await waitFor(context.signal, `${title}, shown as secure`, shown(title, 'secure', at))
      on = at
    }
    await touch(
      profile,
      popup,
      `opener.location = URL.createObjectURL(new Blob([''], { type: 'text/html' }))
      const write = () => {
        const page = opener.document
        if (opener.location.protocol !== 'blob:' || page.readyState !== 'complete') {
          return setTimeout(write, 50)
        }
        page.open()
        page.write('<title>Written</title>')
        page.close()
        opener.history.replaceState(null, '', '${url}')
      }
      write()`,
    )
    await waitFor(context.signal, 'the written page, not secure', shown('Written', 'bad-cert'))
  },
)

// The server holds back the script until the removal, and the page until the script has arrived.
void test(
  'what comes after a removal for a page let in is not used by a later page',
  { timeout: 90_000 },
  async (context) => {
    const { good, trusting } = await trustedCertificate()
    const { profile } = await drive(
      context,
      (_, response) => {
        response.setHeader('content-type', 'text/html').end(PAGE)
      },
      undefined,
      [trusting],
    )
    let isGood = false
    const script = Promise.withResolvers<() => void>()
    const page = Promise.withResolvers<() => void>()
    const ran = Promise.withResolvers<true>()
    const { site, url } = await secureSite(
      context,
      await certificateIn(profile, 'site'),
      (request, response) => {
        const by = isGood ? 'good' : 'bad'
        if (request.url === '/ran') {
          ran.resolve(true)
          response.end()
        } else if (request.url === '/s.js') {
          const send = (): void => {
            response.setHeader('content-type', 'text/javascript')
            response.setHeader('cache-control', 'max-age=3600')
            response.end(`document.title += ' by ${by}'; fetch('/ran')`)
          }
          if (isGood) send()
          else script.resolve(send)
        } else {
          response.setHeader('content-type', 'text/html').setHeader('cache-control', 'no-store')
          if (!isGood) response.end('<title>Let in</title>')
          else page.resolve(() => response.end('<title>Good</title><script src="/s.js"></script>'))
        }
      },
    )
    const { accept, takeBack } = certificates(context, profile)
    await accept(url)
    await waitFor(context.signal, 'the page let in', async () => {
      return (await tabAt(profile, url))?.title === 'Let in'
    })
    await touch(
      profile,
      url,
      `document.head.append(Object.assign(document.createElement('script'), { src: '/s.js' }))`,
    )
    const sendScript = await within(context.signal, 'the script asked for', script.promise)
    isGood = true
    site.setSecureContext(good)
    site.setTicketKeys(randomBytes(48))
    await takeBack()
    const sendPage = await within(context.signal, 'the page asked again', page.promise)
    sendScript()
    await within(context.signal, 'the late script to run', ran.promise)
    sendPage()
    await waitFor(context.signal, 'the good page, with its own script', async () => {
      const tab = await tabAt(profile, url)
      return tab?.title === 'Good by good' && tab.security === 'secure'
    })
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

void test(
  'no process of the browser leaves a core dump',
  { skip: process.platform !== 'linux' && 'only on Linux' },
  async (context) => {
    // As on a system that keeps them: the browser and the connector are born with this limit.
    spawnSync('prlimit', ['--pid', String(process.pid), '--core=unlimited:'])
    assert.match(readFileSync('/proc/self/limits', 'utf8'), /^Max core file size +unlimited /m)
    await drive(context, (_, response) => {
      response.end(PAGE)
    })
    const pids = childrenOf(process.pid)
    for (const pid of pids) pids.push(...childrenOf(pid))
    const kept = pids.filter((pid) => {
      const limit = spawnSync(
        'prlimit',
        ['--pid', String(pid), '--core', '--noheadings', '--output', 'SOFT'],
        { encoding: 'utf8' },
      )
      // One that ended meanwhile is not there to crash.
      return limit.status === 0 && limit.stdout.trim() !== '1'
    })
    // The connector, the browser, its zygotes, the GPU and the page, at least.
    assert.ok(pids.length > 4, `only ${pids.length} processes`)
    assert.deepEqual(kept, [])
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
      while (!existsSync(path)) await sleep(50, undefined, { signal: context.signal })
      // There once the file has its name; listed as done only after the mark.
      await waitFor(context.signal, `${path} listed as done`, async () =>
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
    while (!existsSync(mine)) await sleep(50, undefined, { signal: context.signal })
    await waitFor(context.signal, 'both listed as done', async () => {
      const done = (await downloads(profile)).split('"completed"').length - 1
      return done === 2
    })
    await marked(mine)
  },
)

void test(
  'the person answers an agent from the side panel, on the tab that asks',
  { timeout: 90_000 },
  async (context) => {
    const { call, profile, origin, press } = await drive(context, (_, response) => {
      response.setHeader('content-type', 'text/html').end(PAGE)
    })
    await call('open_tab', { url: `${origin}/last` })
    const [asking, last] = [...(await call('list_tabs')).matchAll(/^Tab (\d+)/gm)].map((found) =>
      Number(found[1]),
    )
    assert.ok(asking !== undefined && last !== undefined)
    const isOnScreen = async (tab: number): Promise<boolean> =>
      onPage(
        profile,
        async (evaluate) =>
          (await evaluate('window.browser?.getState().then((state) => String(state.activeId))')) ===
          String(tab),
        isScreen,
      )
    await run(profile, { type: 'select-tab', id: last })
    await run(profile, { type: 'toggle-panel' })
    const answered = call('ask_human', { request: 'Solve the captcha', tab: asking })
    await waitFor(context.signal, 'the request in the panel', async () =>
      onPage(
        profile,
        async (evaluate) =>
          (await evaluate(`String(!!document.querySelector('.needs .secondary'))`)) === 'true',
        isScreen,
      ),
    )
    assert.ok(await isOnScreen(last))
    await press('.needs .secondary')
    await waitFor(context.signal, 'the tab that asks', () => isOnScreen(asking))
    await press('.needs .primary')
    await answered
  },
)

void test('a site is not told of Fresta or Electron', async (context) => {
  const headers: string[] = []
  const serve: RequestListener = (request, response) => {
    headers.push(request.headers['user-agent'] ?? '')
    response.writeHead(200, { 'content-type': 'text/html' })
    response.end(
      '<p></p><script>document.querySelector("p").textContent = navigator.userAgent</script>',
    )
  }
  const { call } = await drive(context, serve)
  const page = await call('read_page')
  assert.match(page, /Chrome\/\d/)
  assert.doesNotMatch(`${page}\n${headers.join('\n')}`, /Fresta\/|Electron/)
})

void test("a duplicate of an agent's session tab does not take its cookies", async (context) => {
  const sent: string[] = []
  const { call, profile, origin } = await drive(context, (request, response) => {
    if (request.url === '/in') response.setHeader('set-cookie', 'who=buyer; Path=/')
    if (request.url === '/who') sent.push(request.headers.cookie ?? '')
    response.writeHead(200, { 'content-type': 'text/html' }).end(PAGE)
  })
  const opened = await call('open_tab', { url: `${origin}/in`, session: 'buyer' })
  const id = Number(/Tab (\d+)/.exec(opened)?.[1])
  await call('navigate', { to: `${origin}/who`, tab: id })
  await run(profile, { type: 'duplicate-tab', id })
  await waitFor(context.signal, 'the page of the duplicate', () =>
    Promise.resolve(sent.length === 2),
  )
  assert.deepEqual(sent, ['who=buyer', ''])
})

// A desktop gives a link to a closed browser as an argument of its start.
void test('a browser started with an address opens it in front', async (context) => {
  const { profile, origin } = await startBrowser(
    context,
    (_, response) => {
      response.writeHead(200, { 'content-type': 'text/html' }).end(PAGE)
    },
    { args: (site) => [`${site}/linked`] },
  )
  await waitFor(context.signal, 'the tab of the link on screen', async () =>
    onPage(
      profile,
      async (evaluate) =>
        (await evaluate(
          'window.browser?.getState().then((state) => state.tabs.find((tab) => tab.id === state.activeId)?.url)',
        )) === `${origin}/linked`,
      isScreen,
    ),
  )
})
