/**
 * An agent drives the packaged app, with no window, through the same MCP connector people use.
 * Needs `npm run package:dir` first. FRESTA_APP points it at another executable.
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { socketPathFor } from '../../src/main/agents/address.ts'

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

test(
  'an agent opens a page, fills it in and reads the answer',
  { timeout: 90_000 },
  async ({ signal }) => {
    const site = createServer((_, response) => {
      response.setHeader('content-type', 'text/html').end(PAGE)
    }).listen(0, '127.0.0.1')
    await once(site, 'listening')
    const { port } = site.address() as AddressInfo

    const profile = await mkdtemp(join(tmpdir(), 'fresta-'))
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
    // Only now, so that the agent has already looked for a browser that was closed.
    const browser = spawn(
      program,
      ['--hidden', '--use-mock-keychain', '--quiet', `--user-data-dir=${profile}`],
      { stdio: 'inherit' },
    )
    after(async () => {
      await agent.close()
      browser.kill()
      site.close()
    })

    while (!existsSync(socketPath)) await sleep(50, undefined, { signal })

    const call = async (name: string, input: Record<string, unknown> = {}): Promise<string> => {
      const { content, isError } = await agent.callTool({ name, arguments: input })
      const text = (content as { text?: string }[]).map((part) => part.text ?? '').join('\n')
      assert.ok(!isError, `${name}: ${text}`)
      return text
    }
    const refOf = (page: string, label: string): number => {
      const line = page.split('\n').find((text) => text.includes(label) && /\[\d+\]/.test(text))
      return Number(/\[(\d+)\]/.exec(line ?? '')?.[1])
    }

    await call('open_tab', { url: `http://127.0.0.1:${port}` })
    const page = await call('read_page')
    await call('type_text', { ref: refOf(page, 'Name'), text: 'Ada' })
    await call('click', { ref: refOf(page, 'Greet') })
    assert.match(await call('read_page'), /Hello Ada/)
  },
)

test('it refuses to run without its sandbox, and leaves the profile unopened', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'fresta-'))
  const { status, stderr } = spawnSync(
    program,
    ['--no-sandbox', '--hidden', '--use-mock-keychain', '--quiet', `--user-data-dir=${profile}`],
    { encoding: 'utf8', timeout: 30_000 },
  )
  assert.equal(status, 1, stderr)
  assert.match(stderr, /does not run without its sandbox/)
  assert.ok(!existsSync(join(profile, 'profiles')))
})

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
