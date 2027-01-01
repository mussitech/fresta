/**
 * Input to a page that has not drawn, in the packaged app with no window. Needs `npm run
 * package:dir` first. FRESTA_APP points it at another executable.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { startBrowser } from './harness.ts'

/** Shows nothing until its script does, as many pages: meanwhile Chromium drops what is pressed. */
const PAGE = `<!doctype html><title>Late</title><style>body { visibility: hidden }</style>
<script>
// A release told to the page with no press would be what the browser asks it with.
for (const type of ['keydown', 'keyup', 'mousedown', 'mouseup', 'click'])
  addEventListener(type, () => navigator.sendBeacon('/got', type), true)
setTimeout(() => {
  document.body.style.visibility = 'visible'
  navigator.sendBeacon('/got', 'shown')
}, 1500)
</script><body><p>Late</p>`

void test(
  'a key or a click sent to a page that has not drawn yet reaches it, once',
  { timeout: 90_000 },
  async (context) => {
    const got: string[] = []
    const { call, origin } = await startBrowser(context, (request, response) => {
      if (request.url === '/got') {
        let body = ''
        request.on('data', (chunk: Buffer) => (body += chunk.toString()))
        request.on('end', () => {
          got.push(body)
          response.end()
        })
        return
      }
      response.setHeader('content-type', 'text/html').end(request.url === '/late' ? PAGE : 'first')
    })
    const inputs = [
      ['press_key', { key: 'a' }, ['keydown', 'keyup']],
      ['click_at', { x: 300, y: 300 }, ['mousedown', 'mouseup', 'click']],
    ] as const
    for (const [tool, input, expected] of inputs) {
      const tab = Number(/Tab (\d+)/.exec(await call('open_tab', { url: origin }))?.[1])
      // Behind another tab, where a page of the same site is slowest to be drawn.
      await call('open_tab', { url: origin })
      got.length = 0
      await call('navigate', { to: `${origin}/late`, tab })
      await call(tool, { ...input, tab })
      // Also long enough for one that was only late, or sent twice.
      while (!got.includes('shown')) await sleep(50, undefined, { signal: context.signal })
      assert.deepEqual(
        got.filter((type) => type !== 'shown'),
        expected,
        tool,
      )
    }
  },
)

const ONCE = {
  /** Enter closes the open calendar and stays there: a second one would send the form. */
  date: `<form style="margin:0" onsubmit="event.preventDefault(); say('sent')">
<input type="date" style="width:200px;height:40px"><button>Send</button></form>
<script>addEventListener('keydown', (event) => event.key === 'Enter' && say('Enter'), true)</script>`,
  /** A scrollbar takes the press and tells the page of no event. */
  scrollbar: `<style>::-webkit-scrollbar { width: 20px } ::-webkit-scrollbar-thumb { background: gray }
</style><div style="height:20000px"></div>
<script>say('size ' + innerWidth + ' ' + innerHeight)
addEventListener('scroll', () => say('at ' + Math.round(scrollY / innerHeight)))</script>`,
  /** A frame of another site that stops answering once it has the focus. */
  frame: `<input autofocus><script>
addEventListener('keydown', (event) => say(event.key))
addEventListener('pointerup', () => setTimeout(() => {
  say('busy')
  for (const end = Date.now() + 3000; Date.now() < end; );
}, 100))</script>`,
}

void test(
  'a popup, a scrollbar or a frame that does not answer gets one press or key',
  { timeout: 90_000 },
  async (context) => {
    const got: string[] = []
    let port = ''
    const { call, origin } = await startBrowser(context, (request, response) => {
      const [, path = '', said] = (request.url ?? '').split('/')
      if (said !== undefined) got.push(decodeURIComponent(said))
      const body =
        path === 'outer'
          ? `<body style="margin:0"><iframe style="width:400px;height:200px" src="http://localhost:${port}/frame"></iframe>`
          : Object.entries(ONCE).find(([name]) => name === path)?.[1]
      const say = `<script>const say = (what) => fetch('/got/' + what, { keepalive: true })</script>`
      response.setHeader('content-type', 'text/html').end(`<!doctype html>${say}${body ?? ''}`)
    })
    port = new URL(origin).port
    const heard = async (what: string): Promise<void> => {
      while (!got.includes(what)) await sleep(50, undefined, { signal: context.signal })
    }
    const open = async (path: string): Promise<number> => {
      got.length = 0
      return Number(/Tab (\d+)/.exec(await call('open_tab', { url: `${origin}/${path}` }))?.[1])
    }

    let tab = await open('date')
    await call('click_at', { x: 30, y: 20, tab })
    // Past the three parts of the date, to the button that opens the calendar.
    for (const key of ['Tab', 'Tab', 'Tab', 'Space', 'Enter']) await call('press_key', { key, tab })
    await sleep(500)
    assert.deepEqual(got, ['Enter'], 'one Enter, and the calendar kept the form from going')

    // The first input of this page, and on nothing the page hears of.
    tab = await open('scrollbar')
    while (!got.some((what) => what.startsWith('size '))) {
      await sleep(50, undefined, { signal: context.signal })
    }
    const [, width, height] = (got.find((what) => what.startsWith('size ')) ?? '').split(' ')
    // In the track, below the thumb.
    await call('click_at', { x: Number(width) - 10, y: Number(height) - 40, tab })
    await sleep(1000)
    assert.equal(got.at(-1), 'at 1', 'one press moves one page')

    tab = await open('outer')
    await call('click_at', { x: 300, y: 100, tab })
    await heard('busy')
    await call('press_key', { key: 'Enter', tab })
    await heard('Enter')
    await sleep(500)
    assert.deepEqual(
      got.filter((what) => what === 'Enter'),
      ['Enter'],
    )
  },
)
