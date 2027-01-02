/**
 * The packaged app with no window, on a profile of its own, and an agent connected to it through
 * the same MCP connector people use. FRESTA_APP points it at another executable.
 */
import assert from 'node:assert/strict'
import { spawn, type StdioOptions } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { createServer, type RequestListener } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { z } from 'zod'
import { socketPathFor } from '../../src/main/agents/address.ts'

const mac = `dist/mac${process.arch === 'arm64' ? '-arm64' : ''}/Fresta.app/Contents/MacOS/Fresta`
const unpacked =
  process.platform === 'win32' ? 'dist/win-unpacked/Fresta.exe' : 'dist/linux-unpacked/fresta'
export const program = resolve(
  process.env['FRESTA_APP'] ?? (process.platform === 'darwin' ? mac : unpacked),
)
export const resources = join(
  dirname(program),
  process.platform === 'darwin' ? '../Resources' : 'resources',
)

const ADDRESS = z.object({ port: z.number() })
const PARTS = z.array(z.object({ text: z.string().optional() }))
/** The environment of this process, to run the app as Node.js. */
const asNode = (): Record<string, string> => ({
  ...z.record(z.string(), z.string()).parse({ ...process.env }),
  ELECTRON_RUN_AS_NODE: '1',
})

/** The browser showing `serve`'s pages, with an agent on it and no tab opened yet. */
export async function startBrowser(
  context: TestContext,
  serve: RequestListener,
  {
    settings,
    args = () => [],
    stdio = 'inherit',
    prepare,
  }: {
    settings?: object
    args?: (origin: string) => string[]
    stdio?: StdioOptions
    /** Writes in the data folder before the app starts; the agent's program is in what it gives. */
    prepare?: (profile: string) => Promise<string>
  } = {},
) {
  const site = createServer(serve).listen(0, '127.0.0.1')
  await once(site, 'listening')
  const { port } = ADDRESS.parse(site.address())
  const origin = `http://127.0.0.1:${port}`

  const profile = await mkdtemp(join(tmpdir(), 'fresta-'))
  if (settings) await writeFile(join(profile, 'settings.json'), JSON.stringify(settings))
  const project = await prepare?.(profile)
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
      env: asNode(),
      ...(project === undefined ? {} : { cwd: project }),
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
      ...args(origin),
    ],
    { stdio, env: { ...process.env, FRESTA_TEST_DOWNLOADS_DIR: got } },
  )
  context.after(async () => {
    await agent.close()
    browser.kill()
    site.close()
  })

  while (!existsSync(socketPath)) {
    const ended = browser.exitCode ?? browser.signalCode
    assert.equal(ended, null, `The browser ended (${ended}) before an agent could reach it`)
    await sleep(50, undefined, { signal: context.signal })
  }

  const answer = async (name: string, input: Record<string, unknown> = {}) => {
    const { content, isError } = await agent.callTool({ name, arguments: input })
    const text = PARTS.parse(content)
      .map((part) => part.text ?? '')
      .join('\n')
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
  return { call, answer, refOf, browser, profile, origin, got }
}
