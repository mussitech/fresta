/**
 * `fill_code` in the packaged app, with no window: a local mail page and a local page that asks for
 * the code. Needs `npm run package:dir` first. FRESTA_APP points it at another executable.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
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

const CODE = '483920'
/** Says to the server what each field holds, and shows it to nobody. */
const REPORT = `<script>addEventListener('input', () => fetch('/got', { method: 'POST',
  body: [...document.querySelectorAll('input')].map((i) => i.value).join('|') }))</script>`
const PAGES: Record<string, string> = {
  '/mail':
    '<title>Mail</title><h1>Inbox</h1><ul><li><a href="#">Your code is 111222</a></li></ul><iframe src="/message" width="600" height="300"></iframe>',
  '/message': `<h1>Confirm it is you</h1>
    <div>Your verification code is:<br><b>483 920</b><br>It expires in 10 minutes.</div>
    <p>Acme, 1 Main St, San Francisco, CA 94103. Help: help@example.com</p>`,
  '/two': `<title>Mail</title><div><p>Old code: 111222</p><button>Reply to the old</button></div>
    <div><p>New code: ${CODE}<button>Copy</button></p><button>Reply to the new</button></div>`,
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
    const site = createServer((request, response) => {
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
    }).listen(0, '127.0.0.1')
    await once(site, 'listening')
    const origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`

    const profile = await mkdtemp(join(tmpdir(), 'fresta-'))
    const args = ['--hidden', '--quiet', `--user-data-dir=${profile}`]
    const socketPath = socketPathFor(profile)
    const agent = new Client({ name: 'e2e', version: '1' })
    await agent.connect(
      new StdioClientTransport({
        command: program,
        args: [connector, socketPath, ...args],
        env: { ...(process.env as Record<string, string>), ELECTRON_RUN_AS_NODE: '1' },
      }),
    )
    const browser = spawn(
      program,
      ['--enable-features=WaylandWindowDecorations', '--use-mock-keychain', '--lang=en', ...args],
      { stdio: 'pipe' },
    )
    let logged = ''
    for (const stream of [browser.stdout, browser.stderr]) {
      stream.on('data', (chunk: Buffer) => (logged += chunk.toString()))
    }
    context.after(async () => {
      await agent.close()
      if (browser.exitCode === null) {
        const closed = once(browser, 'close')
        browser.kill()
        await closed
      }
      site.close()
      await rm(profile, { recursive: true, force: true, maxRetries: 5 })
    })
    while (!existsSync(socketPath)) await sleep(50, undefined, { signal: context.signal })

    const answers: string[] = []
    const answer = async (name: string, input: Record<string, unknown>) => {
      const { content, isError } = await agent.callTool({ name, arguments: input })
      const text = (content as { text?: string }[]).map((part) => part.text ?? '').join('\n')
      return { text, isError: isError === true }
    }
    /** An answer of a tool that has no business with the code. */
    const call = async (name: string, input: Record<string, unknown>): Promise<string> => {
      const { text, isError } = await answer(name, input)
      assert.ok(!isError, `${name}: ${text}`)
      return text
    }
    const refOf = (page: string, label: string): number => {
      const line = page.split('\n').find((text) => text.includes(label) && /\[\d+\]/.test(text))
      return Number(/\[(\d+)\]/.exec(line ?? '')?.[1])
    }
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

    // The list has the words of `near`, and the open message has another code.
    const old = await fill({
      into: refOf(one, 'Verification code'),
      from_tab: mail,
      near: 'Your code is',
      tab: code,
    })
    assert.ok(old.isError, old.text)
    assert.match(old.text, /not in the open message/)

    const filled = await fill({ into: refOf(one, 'Verification code'), from_tab: mail, tab: code })
    assert.ok(!filled.isError, filled.text)
    await holds(`${CODE}|`)
    assert.match(filled.text, /Filled in the code on 127\.0\.0\.1/)
    answers.push(await call('read_page', { tab: code }))

    await call('navigate', { to: `${origin}/boxes`, tab: code })
    await call('navigate', { to: `${origin}/two`, tab: mail })
    const boxes = await call('read_page', { tab: code })
    const into = refOf(boxes, 'Digit 1')

    const unsure = await fill({ into, from_tab: mail, tab: code })
    assert.ok(unsure.isError, unsure.text)
    assert.match(unsure.text, /2 different codes/)
    assert.doesNotMatch(unsure.text, /111222/)

    const chosen = await fill({ into, from_tab: mail, near: 'New code', tab: code })
    assert.ok(!chosen.isError, chosen.text)
    await holds('4|8|3|9|2|0')
    answers.push(await call('read_page', { tab: code }))

    for (const text of [...answers, logged]) {
      assert.doesNotMatch(text, /483[ -]?920/)
    }
  },
)
