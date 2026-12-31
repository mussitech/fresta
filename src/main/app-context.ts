import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { languageFrom, type Language } from '../shared/i18n/languages.ts'
import { parseAppSettings, type AppSettings } from '../shared/settings.ts'
import type { ToolResult } from '../shared/tools.ts'
import type { UpdateState } from '../shared/types.ts'
import { socketPathFor } from './agents/address.ts'
import type { Agent, Agents } from './agents/agents.ts'
import { AgentApps } from './agents/apps.ts'
import { listenForAgents } from './agents/server.ts'
import { bindLanguageSource } from './language.ts'
import type { ProfileContext } from './profile-context.ts'
import { readAppSettings, writeAppSettings } from './settings-file.ts'

export const DEFAULT_PROFILE_ID = 'default'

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
  readonly agents: Agents
  readonly hasCopiedPasswords: boolean
  clearCopiedPasswords(): Promise<void>
  dispose(): void
}

export interface AgentSocketHandlers {
  readonly call: (agent: Agent, tool: string, input: unknown) => Promise<ToolResult>
  readonly onArrive: (agent: Agent) => void
  readonly onLeave: (agent: Agent) => void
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
 * copied-password aggregation across profiles, and the `default`-profile-only MCP agent socket.
 */
export class AppContext<P extends ManagedProfile = ProfileContext> {
  readonly userDataDir: string
  readonly appSettingsPath: string
  readonly socketPath: string
  readonly updates: UpdatesLike | null
  readonly agentApps: AgentApps | null
  readonly #getLocale: () => string
  readonly #listenAgents: typeof listenForAgents
  readonly #profiles = new Map<string, P>()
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

  /** Updates global `language` and `updates` in `app.json`. */
  saveSettings(raw: unknown): SavedAppSettingsResult {
    const prevLanguage = this.language
    const next = parseAppSettings(raw, this.#settings)
    const changed =
      next.language !== this.#settings.language || next.updates !== this.#settings.updates
    const explicit =
      typeof raw === 'object' && raw !== null && ('language' in raw || 'updates' in raw)
    if (changed || (explicit && !existsSync(this.appSettingsPath))) {
      writeAppSettings(this.appSettingsPath, next)
    }
    this.#settings = next
    return {
      settings: this.settings,
      changed,
      languageChanged: this.language !== prevLanguage,
    }
  }

  registerProfile(profile: P): void {
    if (this.#disposed) throw new Error('AppContext is disposed')
    const existing = this.#profiles.get(profile.id)
    if (existing !== undefined && existing !== profile) {
      throw new Error(`Profile "${profile.id}" is already registered`)
    }
    this.#profiles.set(profile.id, profile)
  }

  unregisterProfile(id: string): P | undefined {
    const profile = this.#profiles.get(id)
    if (!profile) return undefined
    if (id === DEFAULT_PROFILE_ID) this.#stopAgentSocket()
    this.#profiles.delete(id)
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

  /** True when any active profile still tracks a password it copied to the system clipboard. */
  hasCopiedPasswords(): boolean {
    for (const profile of this.#profiles.values()) {
      if (profile.hasCopiedPasswords) return true
    }
    return false
  }

  /** Clears copied passwords across every active profile, even if one profile throws. */
  async clearCopiedPasswords(): Promise<void> {
    const errors: Error[] = []
    await Promise.all(
      [...this.#profiles.values()].map(async (profile) => {
        try {
          await profile.clearCopiedPasswords()
        } catch (error: unknown) {
          errors.push(error instanceof Error ? error : new Error(String(error)))
        }
      }),
    )
    const [firstError] = errors
    if (firstError !== undefined) throw firstError
  }

  /**
   * Starts listening on the MCP agent socket (`agents.sock`) bound strictly to the `default`
   * profile. Non-default profiles are never allowed to bind the agent socket in v1.1.0.
   */
  bindAgentSocket(profile: P, handlers: AgentSocketHandlers): () => void {
    if (this.#disposed) throw new Error('AppContext is disposed')
    if (profile.id !== DEFAULT_PROFILE_ID) {
      throw new Error('The agent socket may only be bound to the default profile')
    }
    if (this.#profiles.get(DEFAULT_PROFILE_ID) !== profile) {
      throw new Error('The default profile must be registered before binding the agent socket')
    }
    this.#stopAgentSocket()
    const stop = this.#listenAgents(
      this.socketPath,
      profile.agents,
      handlers.call,
      handlers.onArrive,
      handlers.onLeave,
    )
    const teardown = (): void => {
      if (this.#disposeAgentServer === teardown) this.#disposeAgentServer = null
      stop()
    }
    this.#disposeAgentServer = teardown
    return teardown
  }

  /** Idempotently tears down the agent socket, updater, all profiles, and global language binding. */
  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    try {
      this.#stopAgentSocket()
      this.updates?.dispose()
      const owned = [...this.#profiles.values()]
      this.#profiles.clear()
      for (const profile of owned) {
        try {
          profile.dispose()
        } catch (error: unknown) {
          console.error(`Could not dispose profile "${profile.id}":`, error)
        }
      }
    } finally {
      this.#unbindLanguage()
    }
  }

  #stopAgentSocket(): void {
    const stop = this.#disposeAgentServer
    this.#disposeAgentServer = null
    stop?.()
  }
}
