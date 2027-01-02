// The list of project folders as the person sees and changes it: one for the whole app. Every
// change reads the file, and writes it, with nothing in between, so two windows lose nothing.
import { accessSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import {
  parseProjectRequest,
  type AccessComparison,
  type AgentAccess,
  type PickedFolder,
  type ProjectChange,
  type ProjectError,
  type ProjectRuleState,
  type ProjectRulesView,
  type ProjectRuleView,
} from '../shared/project-rules.ts'
import { DEFAULT_PROFILE_ID } from '../shared/profiles.ts'
import { codeOf } from './error-code.ts'
import { createProfileKey, readProfileKey, type ProfileKey } from './profile-key.ts'
import { mayCoverInside, realFolder, routeAgent, type RealFolder } from './profile-route.ts'
import {
  readProfileRules,
  writeProfileRules,
  type ProfileRule,
  type ProfileRules,
} from './profile-rules.ts'

export interface ProjectRulesOptions {
  readonly userDataDir: string
  /** The ids of the profiles there are. */
  readonly profiles: () => readonly string[]
  /** Throws for a profile whose folder cannot be used. */
  readonly dataDirOf: (id: string) => string
  readonly isDeleting: (id: string) => boolean
  /** Every download folder in use. */
  readonly downloadFolders: () => readonly string[]
  /** What the agents of a profile may do; null when it cannot be opened. */
  readonly accessOf: (id: string) => AgentAccess | null
  /** Throws when it cannot be saved. */
  readonly setAccess: (id: string, access: AgentAccess) => void
  /** Every window is to read the list again. */
  readonly onChange: () => void
}

const EMPTY: ProfileRules = { version: 1, noProject: null, rules: [] }

type Failure = Extract<ProjectChange, { ok: false }>
const fail = (error: ProjectError, folder: string | null = null): Failure => ({
  ok: false,
  error,
  folder,
})

const folderState = (place: Exclude<RealFolder, { kind: 'folder' }>) =>
  `folder-${place.kind}` as const

const uses = (rules: ProfileRules, key: string): boolean =>
  rules.noProject === key || rules.rules.some((rule) => rule.profile === key)

export class ProjectRules {
  readonly #options: ProjectRulesOptions
  /** Real paths that came from the system's picker: the person is there. */
  readonly #picked = new Set<string>()
  #version = 0

  constructor(options: ProjectRulesOptions) {
    this.#options = options
  }

  /** Goes up with each saved change. */
  get version(): number {
    return this.#version
  }

  /** Answers one request of a screen. `pickFolders` opens the system's picker in its window. */
  async handle(raw: unknown, pickFolders: () => Promise<readonly string[]>): Promise<unknown> {
    const request = parseProjectRequest(raw)
    if (request === null) throw new Error('Invalid project request')
    switch (request.type) {
      case 'list':
        return this.list()
      case 'pick':
        return this.picked(await pickFolders())
      case 'add':
        return this.add(request.folders, request.profile, request.inside)
      case 'change':
        return this.change(request.folder, request)
      case 'remove':
        return this.remove(request.folder)
      case 'use-new-place':
        return this.useNewPlace(request.folder, request.to)
      case 'no-project':
        return this.setNoProject(request.profile)
      case 'access':
        return this.access(request.profile)
      case 'copy-access':
        return this.copyAccess(request.profile)
    }
  }

  list(): ProjectRulesView {
    const stored = readProfileRules(this.#options.userDataDir)
    const rules = stored.state === 'ok' ? stored.rules : EMPTY
    const keys = this.#keys()
    const { noProject } = rules
    const fallback = noProject === null ? null : (keys.get(noProject) ?? null)
    return {
      file: stored.state === 'off' ? 'none' : stored.state,
      rules: rules.rules.map((rule) => this.#view(rule, keys)),
      noProject: {
        profile: fallback,
        state:
          noProject === null
            ? 'ask'
            : fallback === null
              ? 'profile-gone'
              : this.#usable(fallback)
                ? 'ok'
                : 'profile-unavailable',
      },
    }
  }

  /** The id of the usable profile that keeps this key, as the matcher takes it. */
  profileOf(key: string): string | null {
    const id = this.#keys().get(key) ?? null
    return id !== null && this.#usable(id) ? id : null
  }

  picked(paths: readonly string[]): PickedFolder[] {
    return paths.map((path) => {
      const place = realFolder(path, path)
      if (place.kind !== 'folder') {
        return { folder: path, problem: folderState(place), mayCoverInside: false }
      }
      this.#picked.add(place.path)
      return { folder: place.path, problem: null, mayCoverInside: this.#mayCover(place.path) }
    })
  }

  add(folders: readonly string[], profile: string, inside: boolean): ProjectChange {
    const added = new Set<string>()
    for (const folder of folders) {
      // A path that the picker did not give may not choose which share is reached.
      const place = realFolder(folder, this.#picked.has(folder) ? folder : homedir())
      if (place.kind !== 'folder') return fail(folderState(place), folder)
      if (inside && !this.#mayCover(place.path)) return fail('too-wide', folder)
      added.add(place.path)
    }
    const kept = this.#keyFor(profile)
    if ('error' in kept) return fail(kept.error)
    const current = this.#current()
    const rules = [
      ...current.rules.filter((rule) => !added.has(rule.folder)),
      ...[...added].map((folder) => ({ folder, profile: kept.key, inside })),
    ]
    return this.#save({ ...current, rules }, this.#offer(current, profile, kept.key))
  }

  change(folder: string, patch: { profile?: string; inside?: boolean }): ProjectChange {
    const current = this.#current()
    const rule = current.rules.find((one) => one.folder === folder)
    if (rule === undefined) return fail('unknown-rule', folder)
    if (patch.inside === true && !rule.inside) {
      const place = realFolder(folder, folder)
      if (place.kind !== 'folder') return fail(folderState(place), folder)
      if (place.path !== folder) return fail('place-changed', folder)
      if (!this.#mayCover(folder)) return fail('too-wide', folder)
    }
    let { profile } = rule
    let offer: AccessComparison | null = null
    if (patch.profile !== undefined) {
      const kept = this.#keyFor(patch.profile)
      if ('error' in kept) return fail(kept.error, folder)
      profile = kept.key
      offer = this.#offer(current, patch.profile, kept.key)
    }
    const next = { folder, profile, inside: patch.inside ?? rule.inside }
    return this.#save(
      { ...current, rules: current.rules.map((one) => (one === rule ? next : one)) },
      offer,
    )
  }

  remove(folder: string): ProjectChange {
    const current = this.#current()
    const rules = current.rules.filter((rule) => rule.folder !== folder)
    if (rules.length === current.rules.length) return fail('unknown-rule', folder)
    const next = { ...current, rules }
    const saved = this.#save(next, null)
    return saved.ok ? { ...saved, follows: this.#follows(next, folder) } : saved
  }

  useNewPlace(folder: string, to: string): ProjectChange {
    const current = this.#current()
    const rule = current.rules.find((one) => one.folder === folder)
    if (rule === undefined) return fail('unknown-rule', folder)
    const place = realFolder(folder, folder)
    if (place.kind !== 'folder') return fail(folderState(place), folder)
    if (place.path !== to) return fail('place-changed', folder)
    if (current.rules.some((one) => one !== rule && one.folder === to)) {
      return fail('already-listed', folder)
    }
    if (rule.inside && !this.#mayCover(to)) return fail('too-wide', folder)
    const rules = current.rules.map((one) => (one === rule ? { ...rule, folder: to } : one))
    return this.#save({ ...current, rules }, null)
  }

  setNoProject(profile: string | null): ProjectChange {
    const current = this.#current()
    // Asking is what an empty row does already, and saving it would be a first rule.
    if (profile === null && readProfileRules(this.#options.userDataDir).state === 'off') {
      return { ok: true, list: this.list(), offer: null, follows: null }
    }
    if (profile === null) return this.#save({ ...current, noProject: null }, null)
    const kept = this.#keyFor(profile)
    if ('error' in kept) return fail(kept.error)
    return this.#save({ ...current, noProject: kept.key }, this.#offer(current, profile, kept.key))
  }

  access(profile: string): AccessComparison | null {
    if (profile === DEFAULT_PROFILE_ID || !this.#usableId(profile)) return null
    const current = this.#options.accessOf(profile)
    const defaults = this.#options.accessOf(DEFAULT_PROFILE_ID)
    if (current === null || defaults === null) return null
    const same =
      current.agentAccounts === defaults.agentAccounts &&
      current.agentUploads === defaults.agentUploads &&
      current.agentDownloads === defaults.agentDownloads
    return same ? null : { profile, current, defaults }
  }

  copyAccess(profile: string): boolean {
    const comparison = this.access(profile)
    if (comparison === null) return false
    try {
      this.#options.setAccess(profile, comparison.defaults)
      return true
    } catch (error: unknown) {
      console.error('Could not copy the agent access:', codeOf(error))
      return false
    }
  }

  /**
   * Sets every rule of a profile to ask, before it is deleted. Throws when that cannot be saved,
   * and then the profile must stay. A damaged list is left as it is: all of it asks already.
   */
  releaseProfile(id: string): void {
    const read = this.#keyOf(id)
    const stored = readProfileRules(this.#options.userDataDir)
    if (read.kind !== 'key' || stored.state !== 'ok' || !uses(stored.rules, read.key)) return
    const { noProject, rules } = stored.rules
    this.#write({
      version: 1,
      noProject: noProject === read.key ? null : noProject,
      rules: rules.map((rule) => (rule.profile === read.key ? { ...rule, profile: null } : rule)),
    })
  }

  #current(): ProfileRules {
    const stored = readProfileRules(this.#options.userDataDir)
    return stored.state === 'ok' ? stored.rules : EMPTY
  }

  #write(rules: ProfileRules): void {
    writeProfileRules(this.#options.userDataDir, rules)
    this.#version += 1
    this.#options.onChange()
  }

  #save(rules: ProfileRules, offer: AccessComparison | null): ProjectChange {
    try {
      this.#write(rules)
    } catch (error: unknown) {
      console.error('Could not save the project rules:', codeOf(error))
      return fail('not-saved')
    }
    return { ok: true, list: this.list(), offer, follows: null }
  }

  #offer(before: ProfileRules, profile: string, key: string): AccessComparison | null {
    return uses(before, key) ? null : this.access(profile)
  }

  #mayCover(folder: string): boolean {
    return mayCoverInside(folder, this.#options.downloadFolders())
  }

  #keyOf(id: string): ProfileKey {
    try {
      return readProfileKey(this.#options.dataDirOf(id))
    } catch {
      return { kind: 'unreadable' }
    }
  }

  /** Which profile keeps each key; null for a key that more than one keeps. */
  #keys(): Map<string, string | null> {
    const keys = new Map<string, string | null>()
    for (const id of this.#options.profiles()) {
      const read = this.#keyOf(id)
      if (read.kind === 'key') keys.set(read.key, keys.has(read.key) ? null : id)
    }
    return keys
  }

  #usable(id: string): boolean {
    if (this.#options.isDeleting(id)) return false
    try {
      accessSync(this.#options.dataDirOf(id), constants.R_OK | constants.W_OK | constants.X_OK)
      return true
    } catch {
      return false
    }
  }

  #usableId(id: string): boolean {
    return this.#options.profiles().includes(id) && this.#usable(id)
  }

  /** The key to store for a profile, made the first time. */
  #keyFor(id: string): { key: string } | { error: ProjectError } {
    if (!this.#options.profiles().includes(id)) return { error: 'unknown-profile' }
    if (!this.#usable(id)) return { error: 'profile-unavailable' }
    const read = this.#keyOf(id)
    if (read.kind === 'unreadable') return { error: 'profile-unavailable' }
    if (read.kind === 'key') {
      return this.#keys().get(read.key) === id
        ? { key: read.key }
        : { error: 'profile-unavailable' }
    }
    try {
      return { key: createProfileKey(this.#options.dataDirOf(id)) }
    } catch (error: unknown) {
      console.error('Could not save the key of a profile:', codeOf(error))
      return { error: 'not-saved' }
    }
  }

  #view(rule: ProfileRule, keys: ReadonlyMap<string, string | null>): ProjectRuleView {
    // shortcut: a rule on a share that is away can hold this; read it off the main thread then.
    const place = realFolder(rule.folder, rule.folder)
    const profile = rule.profile === null ? null : (keys.get(rule.profile) ?? null)
    const state: ProjectRuleState =
      place.kind !== 'folder'
        ? folderState(place)
        : place.path !== rule.folder
          ? 'moved'
          : profile === null
            ? 'profile-gone'
            : this.#usable(profile)
              ? 'ok'
              : 'profile-unavailable'
    return {
      folder: rule.folder,
      inside: rule.inside,
      profile,
      state,
      ...(state === 'moved' && place.kind === 'folder' && { leads: place.path }),
      mayCoverInside: place.kind === 'folder' && this.#mayCover(place.path),
    }
  }

  /** Which rule now decides for a folder: the matcher, answering with the rule's own folder. */
  #follows(rules: ProfileRules, folder: string): string | null {
    const route = routeAgent({
      stored: {
        state: 'ok',
        rules: {
          version: 1,
          noProject: null,
          rules: rules.rules.map((rule) => ({
            ...rule,
            profile:
              rule.profile !== null && this.profileOf(rule.profile) !== null ? rule.folder : null,
          })),
        },
      },
      folder,
      sharesProcess: false,
      profileOf: (of) => of,
      downloadFolders: this.#options.downloadFolders(),
    })
    return route.kind === 'profile' ? route.profile : null
  }
}
