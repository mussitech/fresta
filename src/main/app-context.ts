import { realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { languageFrom, type Language } from '../shared/i18n/languages.ts'
import { DEFAULT_PROFILE_ID, isValidProfileId } from '../shared/profiles.ts'
import {
  isAgentAttentionMode,
  parseAppSettings,
  type AgentAttentionMode,
  type AppSettings,
} from '../shared/settings.ts'
import type { ToolResult } from '../shared/tools.ts'
import type { UpdateState } from '../shared/types.ts'
import { socketPathFor } from './agents/address.ts'
import { AgentList, type Agent, type Agents } from './agents/agents.ts'
import { AgentApps } from './agents/apps.ts'
import { markAllWaitingNow } from './agents/quarantine.ts'
import { listenForAgents } from './agents/server.ts'
import { bindLanguageSource } from './language.ts'
import type { ProfileContext } from './profile-context.ts'
import { readAppSettings, writeAppSettings } from './settings-file.ts'

export { DEFAULT_PROFILE_ID }

const normalizePathCase = (value: string): string =>
  process.platform === 'darwin' || process.platform === 'win32' ? value.toLowerCase() : value

/** Canonicalizes a directory path across symlinks (including missing leaves) and platform case. */
function canonicalDir(dir: string): string {
  const resolved = resolve(dir)
  let current = resolved
  const tail: string[] = []
  let parent = dirname(current)
  while (parent !== current) {
    try {
      const real = realpathSync(current)
      return normalizePathCase(tail.length === 0 ? real : join(real, ...tail.reverse()))
    } catch {
      tail.push(basename(current))
      current = parent
      parent = dirname(current)
    }
  }
  try {
    const real = realpathSync(current)
    return normalizePathCase(tail.length === 0 ? real : join(real, ...tail.reverse()))
  } catch {
    return normalizePathCase(resolved)
  }
}

export interface UpdatesLike {
  readonly state: UpdateState
  watch(isWanted: () => boolean): void
  check(): Promise<void>
  putAway(): void
  install(): void
  dispose(): void
}

export interface ManagedProfile {
  readonly id: string
  readonly dataDir: string
  readonly disposed?: boolean
  readonly agents: Agents
  readonly hasCopiedPasswords: boolean
  readonly pendingPasswordClear?: Promise<void> | null
  clearCopiedPasswords(): Promise<void>
  dispose(): void
}

/** What an agent asks for, done by the profile it is of. */
export interface AgentSocketHandlers<P> {
  readonly call: (profile: P, agent: Agent, tool: string, input: unknown) => Promise<ToolResult>
  readonly onArrive: (profile: P, agent: Agent) => void
  readonly onLeave: (profile: P, agent: Agent) => void
}

export interface AppContextOptions {
  readonly userDataDir: string
  /** Legacy `settings.json` path used for one-time `language`/`updates` fallback when `app.json` is absent. */
  readonly legacySettingsPath?: string
  readonly getLocale: () => string
  readonly updates?: UpdatesLike
  readonly agentApps?: AgentApps
  readonly connector?: readonly [string, ...string[]]
  readonly skill?: string
  readonly autoWatchUpdates?: boolean
  readonly listenAgents?: typeof listenForAgents
}

export interface SavedAppSettingsResult {
  readonly settings: AppSettings
  readonly changed: boolean
  readonly languageChanged: boolean
}

/**
 * Owns app-wide services and global configuration: `app.json` (`language` and `updates`),
 * `Updates`, `AgentApps`, global language synchronization, the registry of active profiles,
 * copied-password aggregation across profiles, the MCP agent socket and the list of agents.
 */
export class AppContext<P extends ManagedProfile = ProfileContext> {
  readonly userDataDir: string
  readonly appSettingsPath: string
  readonly socketPath: string
  readonly updates: UpdatesLike | null
  readonly agentApps: AgentApps | null
  readonly agentList = new AgentList()
  readonly #getLocale: () => string
  readonly #listenAgents: typeof listenForAgents
  readonly #profiles = new Map<string, P>()
  readonly #drainingProfiles = new Set<P>()
  readonly #unbindLanguage: () => void
  #settings: AppSettings
  #disposeAgentServer: (() => void) | null = null
  #disposed = false

  constructor(options: AppContextOptions) {
    this.userDataDir = options.userDataDir
    this.appSettingsPath = join(options.userDataDir, 'app.json')
    this.socketPath = socketPathFor(options.userDataDir)
    this.#getLocale = options.getLocale
    this.#listenAgents = options.listenAgents ?? listenForAgents
    this.updates = options.updates ?? null
    this.agentApps =
      options.agentApps ??
      (options.connector !== undefined && options.skill !== undefined
        ? new AgentApps(options.connector, options.skill)
        : null)

    const loaded = readAppSettings(
      this.appSettingsPath,
      options.legacySettingsPath ?? join(options.userDataDir, 'settings.json'),
    )
    this.#settings = loaded.settings
    if (loaded.migratedFromLegacy) {
      try {
        writeAppSettings(this.appSettingsPath, this.#settings)
      } catch (error: unknown) {
        console.error('Could not migrate app settings to app.json:', error)
      }
    }

    this.#unbindLanguage = bindLanguageSource(() => this.language)
    if (this.updates && options.autoWatchUpdates) {
      this.updates.watch(() => this.#settings.updates === 'auto')
    }
  }

  get disposed(): boolean {
    return this.#disposed
  }

  get settings(): AppSettings {
    return { ...this.#settings }
  }

  /** Resolved UI language from global `app.json`, falling back to OS locale / `--lang`. */
  get language(): Language {
    return this.#settings.language === 'system'
      ? languageFrom(this.#getLocale())
      : this.#settings.language
  }

  /** Updates global app settings (`language`, `updates`, `agentAttention`, `agentAlertSound`) in `app.json`. */
  saveSettings(raw: unknown): SavedAppSettingsResult {
    if (this.#disposed) throw new Error('AppContext is disposed')
    const prevLanguage = this.language
    const next = parseAppSettings(raw, this.#settings)
    const changed =
      next.language !== this.#settings.language ||
      next.updates !== this.#settings.updates ||
      next.agentAttention !== this.#settings.agentAttention ||
      next.agentAlertSound !== this.#settings.agentAlertSound
    if (changed) {
      writeAppSettings(this.appSettingsPath, next)
    }
    this.#settings = next
    return {
      settings: this.settings,
      changed,
      languageChanged: this.language !== prevLanguage,
    }
  }

  /** Updates global `agentAttention` mode in `app.json`, ignoring invalid values. */
  setAgentAttention(mode: AgentAttentionMode): SavedAppSettingsResult {
    if (!isAgentAttentionMode(mode)) {
      return { settings: this.settings, changed: false, languageChanged: false }
    }
    return this.saveSettings({ ...this.#settings, agentAttention: mode })
  }

  /** Updates global `agentAlertSound` toggle in `app.json`, ignoring non-boolean values. */
  setAgentAlertSound(enabled: boolean): SavedAppSettingsResult {
    if (typeof enabled !== 'boolean') {
      return { settings: this.settings, changed: false, languageChanged: false }
    }
    return this.saveSettings({ ...this.#settings, agentAlertSound: enabled })
  }

  registerProfile(profile: P): void {
    if (this.#disposed) throw new Error('AppContext is disposed')
    if (!isValidProfileId(profile.id)) throw new Error('Invalid profile ID')
    if (profile.disposed) throw new Error(`Profile "${profile.id}" is disposed`)
    const existing = this.#profiles.get(profile.id)
    if (existing !== undefined && existing !== profile) {
      throw new Error(`Profile "${profile.id}" is already registered`)
    }
    const resolvedDir = canonicalDir(profile.dataDir)
    if (profile.id !== DEFAULT_PROFILE_ID && resolvedDir === canonicalDir(this.userDataDir)) {
      throw new Error('Only the default profile may use the app userDataDir')
    }
    for (const other of this.#profiles.values()) {
      if (other !== profile && canonicalDir(other.dataDir) === resolvedDir) {
        throw new Error(`Profile dataDir "${resolvedDir}" is already registered by "${other.id}"`)
      }
    }
    this.#drainingProfiles.delete(profile)
    this.#profiles.set(profile.id, profile)
  }

  unregisterProfile(id: string): P | undefined {
    const profile = this.#profiles.get(id)
    if (!profile) return undefined
    if (id === DEFAULT_PROFILE_ID) {
      this.#stopAgentSocket()
      profile.agents.disconnectAll()
    }
    this.#profiles.delete(id)
    this.#retainDrainingProfile(profile)
    return profile
  }

  getProfile(id: string): P | undefined {
    return this.#profiles.get(id)
  }

  get defaultProfile(): P | undefined {
    return this.#profiles.get(DEFAULT_PROFILE_ID)
  }

  get profiles(): readonly P[] {
    return [...this.#profiles.values()]
  }

  /** True when any active or draining unregistered profile still tracks a copied password. */
  hasCopiedPasswords(): boolean {
    for (const profile of this.#profiles.values()) {
      if (profile.hasCopiedPasswords) return true
    }
    for (const profile of this.#drainingProfiles) {
      if (profile.hasCopiedPasswords || (profile.pendingPasswordClear ?? null) !== null) {
        return true
      }
      this.#drainingProfiles.delete(profile)
    }
    return false
  }

  /** Clears copied passwords across every active profile and draining unregistered profile. */
  async clearCopiedPasswords(): Promise<void> {
    const errors: Error[] = []
    const record = async (clearing: Promise<void>): Promise<void> => {
      try {
        await clearing
      } catch (error: unknown) {
        errors.push(error instanceof Error ? error : new Error(String(error)))
      }
    }
    const clearDraining = async (profile: P): Promise<void> => {
      const pending = profile.pendingPasswordClear ?? null
      if (pending !== null) {
        await pending
        if (!profile.hasCopiedPasswords && (profile.pendingPasswordClear ?? null) === null) {
          this.#drainingProfiles.delete(profile)
          return
        }
      }
      if (profile.hasCopiedPasswords) {
        await profile.clearCopiedPasswords()
      }
      if (!profile.hasCopiedPasswords && (profile.pendingPasswordClear ?? null) === null) {
        this.#drainingProfiles.delete(profile)
      }
    }

    const seenDraining = new Set<P>()
    const initialDraining = [...this.#drainingProfiles]
    for (const profile of initialDraining) seenDraining.add(profile)
    const activeTasks = [...this.#profiles.values()].map((profile) => {
      try {
        return record(profile.clearCopiedPasswords())
      } catch (error: unknown) {
        errors.push(error instanceof Error ? error : new Error(String(error)))
        return Promise.resolve()
      }
    })
    await Promise.all([
      ...activeTasks,
      ...initialDraining.map((profile) => record(clearDraining(profile))),
    ])
    for (
      let added = [...this.#drainingProfiles].filter((profile) => !seenDraining.has(profile));
      added.length > 0;
      added = [...this.#drainingProfiles].filter((profile) => !seenDraining.has(profile))
    ) {
      for (const profile of added) seenDraining.add(profile)
      await Promise.all(added.map((profile) => record(clearDraining(profile))))
    }
    if (errors.length > 1) {
      throw new AggregateError(errors, 'Could not clear copied passwords')
    }
    const [firstError] = errors
    if (firstError !== undefined) throw firstError
  }

  /**
   * Starts listening on the MCP agent socket (`agents.sock`). A new connection is of the `default`
   * profile, the only one agents reach for now. What it asks then goes to the profile that has the
   * agent, and to no other: with that one gone, it is an error.
   */
  startAgentSocket(handlers: AgentSocketHandlers<P>): () => void {
    if (this.#disposed) throw new Error('AppContext is disposed')
    if (!this.#profiles.has(DEFAULT_PROFILE_ID)) {
      throw new Error('The default profile must be registered before the agent socket starts')
    }
    this.#stopAgentSocket()
    const stop = this.#listenAgents(
      this.socketPath,
      {
        connect: (client, folder) => {
          const profile = this.#profiles.get(DEFAULT_PROFILE_ID)
          if (!profile || profile.disposed) return null
          return profile.agents.connect(client, folder)
        },
      },
      (agent, tool, input) => {
        const profile = this.#profileOf(agent)
        if (profile) return handlers.call(profile, agent, tool, input)
        return Promise.resolve({
          content: [{ type: 'text', text: 'Browser profile is closed.' }],
          isError: true,
        })
      },
      (agent) => {
        const profile = this.#profileOf(agent)
        if (profile) handlers.onArrive(profile, agent)
      },
      (agent) => {
        const profile = this.#profileOf(agent)
        if (profile) handlers.onLeave(profile, agent)
      },
    )
    const teardown = (): void => {
      if (this.#disposeAgentServer === teardown) this.#disposeAgentServer = null
      stop()
    }
    this.#disposeAgentServer = teardown
    return teardown
  }

  #profileOf(agent: Agent): P | undefined {
    return this.profiles.find(
      (profile) => !profile.disposed && profile.agents.get(agent.id) === agent,
    )
  }

  /** Idempotently tears down the agent socket, updater, all profiles, and global language binding. */
  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    try {
      this.#stopAgentSocket()
      this.updates?.dispose()
      // Before the profiles close, so that they share the one time and leave no mark without one.
      markAllWaitingNow()
      const owned = [...this.#profiles.values()]
      this.#profiles.clear()
      for (const profile of owned) {
        try {
          profile.dispose()
        } catch (error: unknown) {
          console.error(`Could not dispose profile "${profile.id}":`, error)
        }
        this.#retainDrainingProfile(profile)
      }
    } finally {
      this.#unbindLanguage()
    }
  }

  #retainDrainingProfile(profile: P): void {
    const existingPending = profile.pendingPasswordClear ?? null
    if (!profile.hasCopiedPasswords && existingPending === null) return
    this.#drainingProfiles.add(profile)
    const pruneIfCleared = (): void => {
      if (!profile.hasCopiedPasswords && (profile.pendingPasswordClear ?? null) === null) {
        this.#drainingProfiles.delete(profile)
      }
    }
    if (existingPending !== null) {
      void existingPending.then(pruneIfCleared, () => undefined)
    }
    if (!profile.disposed && profile.hasCopiedPasswords) {
      try {
        const clearing = profile.clearCopiedPasswords()
        if (clearing !== existingPending) {
          void clearing.then(pruneIfCleared, () => undefined)
        }
      } catch {
        // Keep profile in #drainingProfiles so clearCopiedPasswords() retries later.
      }
    }
  }

  #stopAgentSocket(): void {
    const stop = this.#disposeAgentServer
    this.#disposeAgentServer = null
    stop?.()
  }
}
