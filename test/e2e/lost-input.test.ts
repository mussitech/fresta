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
for (const type of ['keydown', 'mousedown', 'click'])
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
      ['press_key', { key: 'a' }, ['keydown']],
      ['click_at', { x: 300, y: 300 }, ['mousedown', 'click']],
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
