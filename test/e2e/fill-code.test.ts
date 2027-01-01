/**
 * `fill_code` in the packaged app, with no window: a local mail page and a local page that asks for
 * the code. Needs `npm run package:dir` first. FRESTA_APP points it at another executable.
 */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { rm } from 'node:fs/promises'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { startBrowser } from './harness.ts'

const CODE = '483920'
/** Says to the server what each field holds, and shows it to nobody. */
const REPORT = `<script>addEventListener('input', () => fetch('/got', { method: 'POST',
  body: [...document.querySelectorAll('input')].map((i) => i.value).join('|') }))</script>`
const PAGES: Record<string, string> = {
  '/mail':
    '<title>Mail</title><h1>Inbox</h1><ul><li><a href="#">Your code is 111222</a></li></ul><iframe src="/message" width="600" height="300"></iframe>',
  '/message': `<h1>Confirm it is you</h1>
    <div>Your verification code is:<br><b>483 920</b><br>It expires in 10 minutes.</div>
    <p>Questions? Write to help@example.com</p>`,
  '/two': `<title>Mail</title><div><p>Old code: 111222</p><button>Reply to the old</button></div>
    <div><p>New code: ${CODE}<button>Copy</button></p><button>Reply to the new</button></div>`,
  '/changed': `<title>Mail</title><p>Old code: 111222</p><p>A newer code: ${CODE}</p>`,
  '/nowhere': `<title>Code</title><iframe sandbox="allow-scripts" src="/one" width="600" height="300"></iframe>`,
  '/one': `<title>Code</title><form><label>Verification code <input autocomplete="one-time-code"></label>
    <label>Password <input type="password"></label></form>${REPORT}`,
  '/boxes': `<title>Code</title><form><h2>Enter your verification code</h2>
    ${Array.from({ length: 6 }, (_, at) => `<input maxlength="1" size="1" aria-label="Digit ${at + 1}">`).join('')}
    </form>${REPORT}`,
}

void test(
  'the code of a message goes into the code field, and the agent is never told it',
  { timeout: 90_000 },
  async (context) => {
    // Every report: the boxes send one each, and they may arrive out of order.
    const got = new Set<string>()
    const { call, answer, refOf, browser, origin, profile } = await startBrowser(
      context,
      (request, response) => {
        if (request.url === '/got') {
          let body = ''
          request.on('data', (chunk: Buffer) => (body += chunk.toString()))
          request.on('end', () => {
            got.add(body)
            response.end()
          })
          return
        }
        response
          .setHeader('content-type', 'text/html; charset=utf-8')
          .end(PAGES[request.url ?? ''] ?? '')
      },
      { stdio: 'pipe' },
    )
    let logged = ''
    for (const stream of [browser.stdout, browser.stderr]) {
      stream?.on('data', (chunk: Buffer) => (logged += chunk.toString()))
    }
    context.after(async () => {
      if (browser.exitCode === null && browser.signalCode === null) await once(browser, 'close')
      await rm(profile, { recursive: true, force: true, maxRetries: 5 })
    })

    const answers: string[] = []
    const tabOf = (said: string): number => Number(/Tab (\d+)/.exec(said)?.[1])
    const holds = async (value: string): Promise<void> => {
      while (!got.has(value)) await sleep(50, undefined, { signal: context.signal })
    }
    const fill = async (input: Record<string, unknown>) => {
      const result = await answer('fill_code', input)
      answers.push(result.text)
      return result
    }

    const mail = tabOf(await call('open_tab', { url: `${origin}/mail` }))
    const code = tabOf(await call('open_tab', { url: `${origin}/one` }))
    const one = await call('read_page', { tab: code })

    const refused = await fill({ into: refOf(one, 'Password'), from_tab: mail, tab: code })
    assert.ok(refused.isError, refused.text)
    assert.match(refused.text, /password or card field/)
    assert.doesNotMatch(refused.text, /type_text/)

    const into = refOf(one, 'Verification code')
    const listed = await fill({ into, from_tab: mail, tab: code })
    assert.ok(!listed.isError, listed.text)
    assert.match(listed.text, /nothing was filled/)
    assert.match(listed.text, /1: "[^\n]*\[1\]/)
    assert.equal(got.size, 0)

    const filled = await fill({ into, from_tab: mail, pick: 1, tab: code })
    assert.ok(!filled.isError, filled.text)
    await holds(`${CODE}|`)
    assert.match(filled.text, /Filled in the code on 127\.0\.0\.1/)
    answers.push(await call('read_page', { tab: code }))

    await call('navigate', { to: `${origin}/nowhere`, tab: code })
    const framed = await call('read_page', { tab: code })
    const nowhere = await fill({
      into: refOf(framed, 'Verification code'),
      from_tab: mail,
      tab: code,
    })
    assert.match(nowhere.text, /does not say which site/)

    await call('navigate', { to: `${origin}/boxes`, tab: code })
    await call('navigate', { to: `${origin}/two`, tab: mail })
    const boxes = await call('read_page', { tab: code })
    const first = refOf(boxes, 'Digit 1')
    got.clear()

    const unsure = await fill({ into: first, from_tab: mail, tab: code })
    assert.match(unsure.text, /1: "Old code: \[1\]/)
    assert.match(unsure.text, /New code: \[2\]/)
    assert.doesNotMatch(unsure.text, /111222/)

    await call('navigate', { to: `${origin}/changed`, tab: mail })
    const again = await fill({ into: first, from_tab: mail, pick: 2, tab: code })
    assert.match(again.text, /is not what the list was made from: nothing was filled/)
    assert.match(again.text, /A newer code: \[2\]/)
    assert.equal(got.size, 0)

    const chosen = await fill({ into: first, from_tab: mail, pick: 2, tab: code })
    assert.ok(!chosen.isError, chosen.text)
    await holds('4|8|3|9|2|0')
    answers.push(await call('read_page', { tab: code }))

    for (const text of [...answers, logged]) {
      assert.doesNotMatch(text, /483[ -]?920/)
    }
  },
)
