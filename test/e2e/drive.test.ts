/**
 * An agent drives the packaged app, with no window, through the same MCP connector people use.
 * Needs `npm run package:dir` first. FRESTA_APP points it at another executable.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, test } from 'node:test'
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

test('an agent opens a page, fills it in and reads the answer', { timeout: 90_000 }, async () => {
  const site = createServer((_, response) => {
    response.setHeader('content-type', 'text/html').end(PAGE)
  }).listen(0, '127.0.0.1')
  await once(site, 'listening')
  const { port } = site.address() as AddressInfo

  const profile = await mkdtemp(join(tmpdir(), 'fresta-'))
  const browser = spawn(
    program,
    [
      '--hidden',
      '--use-mock-keychain',
      '--quiet',
      `--user-data-dir=${profile}`,
      // Hosted Linux machines do not let programs make their own sandbox.
      ...(process.platform === 'linux' && process.env['CI'] ? ['--no-sandbox'] : []),
    ],
    { stdio: 'inherit' },
  )
  const agent = new Client({ name: 'e2e', version: '1' })
  after(async () => {
    await agent.close()
    browser.kill()
    site.close()
  })

  await agent.connect(
    new StdioClientTransport({
      command: program,
      args: [
        join(resources, 'app.asar/out/main/connector.js'),
        socketPathFor(profile),
        '--hidden',
        '--quiet',
        `--user-data-dir=${profile}`,
      ],
      env: { ...(process.env as Record<string, string>), ELECTRON_RUN_AS_NODE: '1' },
    }),
  )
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
})
