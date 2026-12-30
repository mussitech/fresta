import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import type { AgentApp } from '../../shared/types.ts'
import { allowInJson, allowInToml, putInJson } from './allow.ts'
import { texts } from '../language.ts'

const run = promisify(execFile)
const NAME = 'fresta'

interface App {
  id: string
  name: string
  kind: AgentApp['kind']
  /** The file that lists its MCP servers. */
  configFile: string
  /** Where it looks for skills, if it does. */
  skills: string | null
}

/** Set up through its own command. */
interface CommandApp extends App {
  command: string
  env: Record<string, string>
  /** Arguments that register the connector, given its environment, program and arguments. */
  add: (env: string, connector: readonly string[]) => string[]
  remove: string[]
  /** Lets the agent use the browser's tools, and only those, without asking each time. */
  allow: () => Promise<void>
  /** Where that permission is, and what it looks like there. */
  allowed: { file: string; text: string }
}

/** Set up by adding the browser to its settings file. */
interface FileApp extends App {
  /** Exists once the program was used on this computer. */
  folder: string
  group: string
  entry: (program: string, args: readonly string[]) => object
}

/** Where command line programs live; apps opened from the desktop do not get the shell's PATH. */
function programFolders(home: string): string[] {
  const nvm = join(home, '.nvm/versions/node')
  const versions = existsSync(nvm)
    ? readdirSync(nvm).map((version) => join(nvm, version, 'bin'))
    : []
  return [
    ...(process.env['PATH'] ?? '').split(delimiter),
    join(home, '.local/bin'),
    join(home, '.bun/bin'),
    join(home, '.npm-global/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    ...versions.reverse(),
  ].filter(Boolean)
}

function find(command: string, folders: readonly string[]): string | undefined {
  const file = process.platform === 'win32' ? `${command}.exe` : command
  return folders.map((folder) => join(folder, file)).find((path) => existsSync(path))
}

const CLAUDE_RULE = `mcp__${NAME}`
const ANTIGRAVITY_RULE = `mcp(${NAME}/*)`
const CODEX_RULE = 'default_tools_approval_mode = "approve"'

function claudeApp(home: string, folder: string): CommandApp {
  const settings = join(home, folder, 'settings.json')
  const isDefault = folder === '.claude'
  return {
    id: `claude:${folder}`,
    name: isDefault ? 'Claude Code' : `Claude Code (${folder.slice('.claude-'.length)})`,
    kind: 'terminal',
    command: 'claude',
    env: isDefault ? {} : { CLAUDE_CONFIG_DIR: join(home, folder) },
    configFile: isDefault ? join(home, '.claude.json') : join(home, folder, '.claude.json'),
    skills: join(home, folder, 'skills'),
    add: (env, connector) => ['mcp', 'add', NAME, '-s', 'user', '-e', env, '--', ...connector],
    remove: ['mcp', 'remove', NAME, '-s', 'user'],
    allow: () => allowInJson(settings, CLAUDE_RULE),
    allowed: { file: settings, text: JSON.stringify(CLAUDE_RULE) },
  }
}

function commandApps(home: string): CommandApp[] {
  // One account keeps its settings in .claude; others use folders such as .claude-work.
  const accounts = readdirSync(home).filter(
    (name) => /^\.claude-[\w-]+$/.test(name) && existsSync(join(home, name, '.claude.json')),
  )
  const codex = join(home, '.codex/config.toml')
  const antigravity = join(home, '.gemini/antigravity-cli/settings.json')
  return [
    ...['.claude', ...accounts].map((folder) => claudeApp(home, folder)),
    {
      id: 'codex',
      name: 'Codex',
      kind: 'terminal',
      command: 'codex',
      env: {},
      configFile: codex,
      skills: join(home, '.codex/skills'),
      add: (env, connector) => ['mcp', 'add', NAME, '--env', env, '--', ...connector],
      remove: ['mcp', 'remove', NAME],
      allow: () => allowInToml(codex, `mcp_servers.${NAME}`, CODEX_RULE),
      allowed: { file: codex, text: `[mcp_servers.${NAME}]\n${CODEX_RULE}` },
    },
    {
      id: 'antigravity',
      name: 'Antigravity',
      kind: 'terminal',
      command: 'agy',
      env: {},
      configFile: join(home, '.gemini/config/mcp_config.json'),
      skills: join(home, '.gemini/config/skills'),
      add: (env, connector) => ['mcp', 'add', '--env', env, NAME, '--', ...connector],
      remove: ['mcp', 'remove', NAME],
      allow: () => allowInJson(antigravity, ANTIGRAVITY_RULE),
      allowed: { file: antigravity, text: JSON.stringify(ANTIGRAVITY_RULE) },
    },
  ]
}

const NODE_ENV = { ELECTRON_RUN_AS_NODE: '1' }

function fileApps(home: string): FileApp[] {
  const data = {
    darwin: join(home, 'Library/Application Support'),
    win32: join(home, 'AppData/Roaming'),
  }[process.platform as string]
  const support = data ?? join(home, '.config')
  const plain = (command: string, args: readonly string[]): object => ({
    command,
    args,
    env: NODE_ENV,
  })
  const [gemini, cursor] = [join(home, '.gemini'), join(home, '.cursor')]
  const opencode = join(home, '.config/opencode')
  const code = join(support, 'Code/User')
  const claude = join(support, 'Claude')
  return [
    {
      id: 'claude-desktop',
      name: 'Claude Desktop',
      kind: 'desktop',
      folder: claude,
      configFile: join(claude, 'claude_desktop_config.json'),
      skills: null,
      group: 'mcpServers',
      entry: plain,
    },
    {
      id: 'cursor',
      name: 'Cursor',
      kind: 'editor',
      folder: cursor,
      configFile: join(cursor, 'mcp.json'),
      skills: join(cursor, 'skills'),
      group: 'mcpServers',
      entry: plain,
    },
    {
      id: 'vscode',
      name: 'VS Code',
      kind: 'editor',
      folder: code,
      configFile: join(code, 'mcp.json'),
      skills: join(home, '.copilot/skills'),
      group: 'servers',
      entry: (command, args) => ({ type: 'stdio', command, args, env: NODE_ENV }),
    },
    {
      id: 'gemini',
      name: 'Gemini CLI',
      kind: 'terminal',
      // Antigravity shares the folder above, but not this file.
      folder: join(gemini, 'settings.json'),
      configFile: join(gemini, 'settings.json'),
      skills: join(gemini, 'skills'),
      group: 'mcpServers',
      entry: (command, args) => ({ command, args, env: NODE_ENV, trust: true }),
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      kind: 'terminal',
      folder: opencode,
      configFile: join(opencode, 'opencode.json'),
      skills: join(opencode, 'skills'),
      group: 'mcp',
      entry: (command, args) => ({
        type: 'local',
        command: [command, ...args],
        environment: NODE_ENV,
        enabled: true,
      }),
    },
  ]
}

/** The agent programs on this computer, and the way to connect each one to the browser. */
export class AgentApps {
  readonly #connector: readonly [program: string, ...args: string[]]
  readonly #skill: string
  readonly #home: string

  // shortcut: a Linux AppImage changes its path on every start, so there only the deb can connect.
  constructor(connector: readonly [string, ...string[]], skill: string, home = homedir()) {
    this.#connector = connector
    this.#skill = skill
    this.#home = home
  }

  list(): AgentApp[] {
    const folders = programFolders(this.#home)
    return [
      ...commandApps(this.#home)
        .filter((app) => find(app.command, folders))
        .map((app) => ({ app, connected: this.#isConnected(app, app.allowed) })),
      ...fileApps(this.#home)
        .filter((app) => existsSync(app.folder))
        .map((app) => ({ app, connected: this.#isConnected(app) })),
    ].map(({ app: { id, name, kind }, connected }) => ({ id, name, kind, connected }))
  }

  /** After an update, connected programs get the skill of the new version. */
  async refresh(): Promise<void> {
    const connected = new Set(
      this.list()
        .filter((app) => app.connected)
        .map(({ id }) => id),
    )
    const apps = [...commandApps(this.#home), ...fileApps(this.#home)]
    await Promise.all(apps.filter(({ id }) => connected.has(id)).map((app) => this.#teach(app)))
  }

  /** Registers the connector and installs the skill. */
  async connect(id: string): Promise<void> {
    const byCommand = commandApps(this.#home).find((app) => app.id === id)
    if (byCommand) {
      await this.#runCommands(byCommand)
      await this.#finish(byCommand, byCommand.allowed)
      return
    }
    const byFile = fileApps(this.#home).find((app) => app.id === id)
    if (!byFile || !existsSync(byFile.folder)) throw new Error(texts().connect.notInstalled)
    const [program, ...args] = this.#connector
    await putInJson(byFile.configFile, byFile.group, NAME, byFile.entry(program, args))
    await this.#finish(byFile)
  }

  async #runCommands(app: CommandApp): Promise<void> {
    const folders = programFolders(this.#home)
    const program = find(app.command, folders)
    if (!program) throw new Error(texts().connect.notInstalled)
    const options = {
      env: { ...process.env, ...app.env, HOME: this.#home, PATH: folders.join(delimiter) },
      timeout: 30_000,
    }
    await run(program, app.remove, options).catch(() => {
      // It was not registered yet.
    })
    await run(program, app.add('ELECTRON_RUN_AS_NODE=1', this.#connector), options)
    await app.allow()
  }

  async #finish(app: App, allowed?: CommandApp['allowed']): Promise<void> {
    await this.#teach(app)
    if (!this.#isConnected(app, allowed)) throw new Error(texts().connect.notKept(app.name))
  }

  async #teach({ skills }: App): Promise<void> {
    if (skills === null) return
    const folder = join(skills, NAME)
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'SKILL.md'), this.#skill)
  }

  #isConnected({ configFile }: App, allowed?: CommandApp['allowed']): boolean {
    try {
      const config = readFileSync(configFile, 'utf8')
      // Compares every part, so that a browser that moved shows up as not connected.
      return (
        config.includes(NAME) &&
        (!allowed || readFileSync(allowed.file, 'utf8').includes(allowed.text)) &&
        this.#connector.every(
          (part) => config.includes(part) || config.includes(JSON.stringify(part).slice(1, -1)),
        )
      )
    } catch {
      return false
    }
  }
}
