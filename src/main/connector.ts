/**
 * The MCP server that agents start. It runs as plain Node, outside the browser window, and
 * passes calls to the browser. It opens the browser only when a tool is really used.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { connect, type Socket } from 'node:net'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js'
import { homepage, version } from '../../package.json'
import { onMessages } from '../shared/lines.ts'
import {
  INSTRUCTIONS,
  MOST_ROOTS,
  SANDBOX_REFUSED,
  TOOLS,
  type FromBrowser,
  type ToBrowser,
  type ToolResult,
  type ToolSpec,
} from '../shared/tools.ts'
import { addressIn } from './agents/address.ts'
import { turnOffCoreDumps } from './core-dumps.ts'
import { sessionName } from './agents/session-name.ts'
import { sleep } from './sleep.ts'

const START_TIMEOUT = 20_000
const PRESENCE_INTERVAL = 3000
const ROOTS_LIMIT = 2000

// What agents send passes through here, and the browser it starts takes the limit from it.
turnOffCoreDumps()

const [, , socketPath, ...browserArgs] = process.argv
if (!socketPath) throw new Error('Usage: connector <socket> [browser arguments]')

const server = new McpServer(
  { name: 'fresta', title: 'Fresta', version, websiteUrl: homepage },
  { instructions: INSTRUCTIONS },
)
const waiting = new Map<number, (result: ToolResult) => void>()
let nextId = 1
let connection: Promise<Socket> | null = null
let toldName: string | null = null
// Read once: the folder of a session can be deleted while it runs, and `cwd` then throws.
const folder = process.cwd()
// What tells the browser that a new connection is this same process. It chooses no profile.
const token = randomUUID()

const failure = (text: string): ToolResult => ({ content: [{ type: 'text', text }], isError: true })
const send = (socket: Socket, message: ToBrowser): void => {
  socket.write(`${JSON.stringify(message)}\n`)
}

/** The folders the program says it works in; none when it does not say, or not in time. */
async function askRoots(): Promise<string[]> {
  if (!server.server.getClientCapabilities()?.roots) return []
  try {
    const { roots } = await server.server.listRoots(undefined, { timeout: ROOTS_LIMIT })
    return roots.slice(0, MOST_ROOTS).map((root) => root.uri)
  } catch {
    return []
  }
}

/** The person can name a session, or change its name, at any time. */
function tellName(socket: Socket): void {
  const name = sessionName()
  if (name === toldName) return
  toldName = name
  send(socket, { type: 'session', name })
}

async function join(path: string): Promise<Socket> {
  if (connection) return connection
  // What throws here, with the browser closed or its address not yet written, leaves no connection
  // to keep: the next call tries again. Kept, it would have no `close` to clear it.
  const socket = connect(addressIn(path))
  connection = new Promise<Socket>((resolve, reject) => {
    socket.on('error', reject)
    socket.on('connect', () => {
      void askRoots().then((roots) => {
        if (socket.destroyed) return
        send(socket, {
          type: 'hello',
          client: server.server.getClientVersion()?.name ?? 'Agent',
          folder,
          token,
          roots,
        })
        toldName = null
        tellName(socket)
        resolve(socket)
      })
    })
    socket.on('close', () => {
      reject(new Error('The browser was closed.'))
      connection = null
      for (const answer of waiting.values()) {
        answer(failure('The browser was closed. Call the tool again to reopen it.'))
      }
      waiting.clear()
    })
    onMessages(socket, (message) => {
      const { id, result } = message as FromBrowser
      waiting.get(id)?.(result)
      waiting.delete(id)
    })
  })
  return connection
}

/** Starts the browser. What it returns says why, once that start has ended in an error. */
function startBrowser(): () => string | null {
  const env = { ...process.env }
  delete env['ELECTRON_RUN_AS_NODE']
  const args = ['--started-by-agent', ...browserArgs]
  if (!args.includes('--quiet')) delete env['FRESTA_TEST_DOWNLOADS_DIR']
  const bundle = /^(.*?\.app)\/Contents\/MacOS\//.exec(process.execPath)?.[1]
  const testDownloads = args.includes('--quiet')
    ? env['FRESTA_TEST_DOWNLOADS_DIR']?.trim()
    : undefined
  const openEnv =
    testDownloads !== undefined && testDownloads !== ''
      ? ['--env', `FRESTA_TEST_DOWNLOADS_DIR=${testDownloads}`]
      : []
  // `open -g` is what keeps macOS from bringing the new window to the front.
  const child =
    process.platform === 'darwin' && bundle
      ? spawn('/usr/bin/open', ['-g', '-n', ...openEnv, '-a', bundle, '--args', ...args], {
          env,
          stdio: 'ignore',
        })
      : spawn(process.execPath, args, { env, stdio: 'ignore', detached: true })
  let failed: string | null = null
  child.on('error', (error) => {
    failed = `The browser could not be started: ${error.message}`
  })
  // Status 0 is a browser that handed over to the one already open. On macOS this is `open`,
  // which does not tell how the browser ended.
  child.on('exit', (status) => {
    if (status === 0) return
    failed =
      status === SANDBOX_REFUSED
        ? 'Fresta does not run without its sandbox: remove the option that turns it off, such as --no-sandbox, or the variable ELECTRON_DISABLE_SANDBOX, from how it is started.'
        : 'The browser ended with an error as soon as it started.'
  })
  child.unref()
  return () => failed
}

async function reachBrowser(path: string): Promise<Socket> {
  try {
    return await join(path)
  } catch {
    // Closed: started below.
  }
  const startFailure = startBrowser()
  const deadline = Date.now() + START_TIMEOUT
  for (;;) {
    await sleep(250)
    try {
      return await join(path)
    } catch (error) {
      const reason = startFailure()
      if (reason !== null) throw new Error(reason, { cause: error })
      if (Date.now() > deadline) throw error
    }
  }
}

for (const [name, entry] of Object.entries(TOOLS)) {
  const spec: ToolSpec = entry
  const readOnlyHint = spec.readOnly === true
  const annotations: ToolAnnotations = {
    title: spec.title,
    readOnlyHint,
    ...(readOnlyHint
      ? {}
      : {
          destructiveHint: spec.destructive ?? true,
          idempotentHint: spec.idempotent ?? false,
        }),
    openWorldHint: spec.openWorld ?? true,
  }
  server.registerTool(
    name,
    {
      title: spec.title,
      description: spec.description,
      inputSchema: entry.input.shape,
      annotations,
    },
    async (args: unknown) => {
      const socket = await reachBrowser(socketPath).catch((error: unknown) => {
        throw new Error(`Could not open Fresta: ${String(error)}`)
      })
      const { content, isError = false } = await new Promise<ToolResult>((resolve) => {
        const id = nextId++
        waiting.set(id, resolve)
        send(socket, { type: 'call', id, tool: name, input: args })
      })
      return { content, isError }
    },
  )
}

// Shows this agent as connected whenever the browser is open, without ever opening it.
server.server.oninitialized = () => {
  const appear = (): void => {
    join(socketPath).then(tellName, () => {
      // The browser is closed.
    })
  }
  appear()
  setInterval(appear, PRESENCE_INTERVAL)
}
process.stdin.on('end', () => process.exit(0))
void server.connect(new StdioServerTransport())
