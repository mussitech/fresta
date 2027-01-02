// The list of project folders as the person sees and changes it: one for the whole app. Every
// change reads the file, and writes it, with nothing in between, so two windows lose nothing.
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  parseProjectRequest,
  type AccessComparison,
  type AccessCopy,
  type AccessUnreadable,
  type AgentAccess,
  type PickedFolder,
  type ProjectChange,
  type ProjectError,
  type ProjectRulesView,
  type ReplacedRule,
} from '../shared/project-rules.ts'
import { DEFAULT_PROFILE_ID } from '../shared/profiles.ts'
import { codeOf } from './error-code.ts'
import { ProfileOwners, type ProfileFolders } from './profile-owners.ts'
import { insideProblem, leadsTo, mayCoverInside, realFolder } from './profile-route.ts'
import {
  readProfileRules,
  writeProfileRules,
  type ProfileRule,
  type ProfileRules,
  type StoredRules,
} from './profile-rules.ts'
import { folderState, followed, NO_RULES, rulesView } from './project-view.ts'
import { readSavedProfileSettings } from './settings-file.ts'
import { shownShort } from './shown-text.ts'

export interface ProjectRulesOptions extends ProfileFolders {
  readonly userDataDir: string
  /** Every download folder in use. */
  readonly downloadFolders: () => readonly string[]
  /** What the agents of an open profile may do now; null when it is not open. */
  readonly openAccessOf: (id: string) => AgentAccess | null
  /** Throws when it cannot be saved. */
  readonly setAccess: (id: string, access: AgentAccess) => void
  /** Each save of the list, with what it wrote over; before `onChange`. */
  readonly onSave: (before: StoredRules) => void
  /** Every window is to read the list again. */
  readonly onChange: () => void
}

type Failure = Extract<ProjectChange, { ok: false }>
type Offer = Extract<ProjectChange, { ok: true }>['offer']
/** A change that is saved, before the list is read again for a screen. */
type Saved = { readonly ok: true; readonly offer: Offer; readonly rules: ProfileRules } | Failure
const fail = (error: ProjectError, folder: string | null = null): Failure => ({
  ok: false,
  error,
  folder,
})

/** The list as read for one change: the same is what the write is decided by. */
interface Opened {
  readonly ok: true
  readonly stored: StoredRules
  readonly rules: ProfileRules
}

const sameAccess = (one: AgentAccess, other: AgentAccess): boolean =>
  one.agentAccounts === other.agentAccounts &&
  one.agentUploads === other.agentUploads &&
  one.agentDownloads === other.agentDownloads

const uses = (rules: ProfileRules, key: string): boolean =>
  rules.noProject === key || rules.rules.some((rule) => rule.profile === key)

export class ProjectRules {
  readonly #options: ProjectRulesOptions
  readonly #owners: ProfileOwners
  /** Real paths that came from the system's picker: the person is there. */
  readonly #picked = new Set<string>()
  #version = 0

  constructor(options: ProjectRulesOptions) {
    this.#options = options
    this.#owners = new ProfileOwners(options)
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
        return this.add(
          request.folders,
          request.profile,
          request.inside,
          request.replaces,
          request.startOver,
        )
      case 'change':
        return this.change(request.folder, request)
      case 'remove':
        return this.remove(request.folder)
      case 'use-new-place':
        return this.useNewPlace(request.folder, request.to, request.replaces)
      case 'no-project':
        return this.setNoProject(request.profile, request.startOver)
      case 'access':
        return this.access(request.profile)
      case 'copy-access':
        return this.copyAccess(request.profile, request.current, request.defaults)
    }
  }

  list(stored = this.#read()): ProjectRulesView {
    const { ownerOf, unreadable } = this.#owners.reader()
    return rulesView(stored, ownerOf, unreadable, this.#options.downloadFolders())
  }

  /** The id of the usable profile that keeps this key, as the matcher takes it. */
  profileOf(key: string): string | null {
    const owner = this.#owners.reader().ownerOf(key)
    return owner.state === 'ok' ? owner.profile : null
  }

  picked(paths: readonly string[]): PickedFolder[] {
    return paths.map((path) => {
      const place = realFolder(path, path)
      if (place.kind !== 'folder') {
        return {
          folder: path,
          short: shownShort(path),
          problem: folderState(place.kind),
          mayCoverInside: false,
          insideProblem: 'unchecked',
        }
      }
      this.#picked.add(place.path)
      const problem = insideProblem(place.path, this.#options.downloadFolders())
      return {
        folder: place.path,
        short: shownShort(place.path),
        problem: null,
        mayCoverInside: problem === null,
        insideProblem: problem,
      }
    })
  }

  add(
    folders: readonly string[],
    profile: string,
    inside: boolean,
    replaces: readonly ReplacedRule[],
    startOver = false,
  ): ProjectChange {
    const added = new Set<string>()
    for (const folder of folders) {
      // A path that the picker did not give may not choose which share is reached.
      const place = realFolder(folder, this.#picked.has(folder) ? folder : homedir())
      if (place.kind !== 'folder') return fail(folderState(place.kind), folder)
      // What the person saw is what gets the rule.
      if (place.path !== folder) return fail('place-changed', folder)
      // `/` counts as no project, so a rule there would never be followed.
      if (folder === '/' || (inside && !this.#mayCover(folder))) return fail('too-wide', folder)
      added.add(folder)
    }
    const opened = this.#open(startOver)
    if (!opened.ok) return opened
    const current = opened.rules
    // The newest answer stands: also a rule whose folder now leads to an added one goes.
    const replaced = current.rules.filter(
      (rule) => added.has(rule.folder) || leadsTo(rule.folder, added),
    )
    return this.#listed(this.#put(opened, [...added], replaced, replaces, profile, inside))
  }

  /**
   * The rule that the card of a waiting agent asks for; `folder` null for the row of programs with
   * no project folder. `folder` and `leadsHere` are as the matcher just answered off the main
   * thread, so no folder is looked at here.
   */
  remember(
    folder: string | null,
    profile: string,
    replaces: readonly ReplacedRule[],
    leadsHere: readonly string[],
    startOver = false,
  ): Saved {
    const opened = this.#open(startOver)
    if (!opened.ok) return opened
    if (folder === null) return this.#putRow(opened, profile)
    const replaced = opened.rules.rules.filter(
      (rule) => rule.folder === folder || leadsHere.includes(rule.folder),
    )
    // A rule that is already on the folder keeps what it covers.
    const inside = replaced.find((rule) => rule.folder === folder)?.inside ?? false
    return this.#put(opened, [folder], replaced, replaces, profile, inside)
  }

  change(folder: string, patch: { profile?: string; inside?: boolean }): ProjectChange {
    const opened = this.#open()
    if (!opened.ok) return opened
    const current = opened.rules
    const rule = current.rules.find((one) => one.folder === folder)
    if (rule === undefined) return fail('unknown-rule', folder)
    if (patch.inside === true && !rule.inside) {
      const place = realFolder(folder, folder)
      if (place.kind !== 'folder') return fail(folderState(place.kind), folder)
      if (place.path !== folder) return fail('place-changed', folder)
      if (!this.#mayCover(folder)) return fail('too-wide', folder)
    }
    let { profile } = rule
    let offer: Offer = null
    if (patch.profile !== undefined) {
      const kept = this.#owners.keyFor(patch.profile)
      if ('error' in kept) return fail(kept.error, folder)
      profile = kept.key
      offer = this.#offer(current, patch.profile, kept.key)
    }
    const next = { folder, profile, inside: patch.inside ?? rule.inside }
    const rules = current.rules.map((one) => (one === rule ? next : one))
    return this.#listed(this.#save({ ...current, rules }, opened.stored, offer))
  }

  remove(folder: string): ProjectChange {
    const opened = this.#open()
    if (!opened.ok) return opened
    const current = opened.rules
    const rules = current.rules.filter((rule) => rule.folder !== folder)
    if (rules.length === current.rules.length) return fail('unknown-rule', folder)
    const next = { ...current, rules }
    const saved = this.#listed(this.#save(next, opened.stored, null))
    if (!saved.ok) return saved
    const { ownerOf } = this.#owners.reader()
    const follows = followed(next, folder, ownerOf, this.#options.downloadFolders())
    return { ...saved, follows }
  }

  /** The moved rule takes the new place, and replaces any other rule there or leading there. */
  useNewPlace(folder: string, to: string, replaces: readonly ReplacedRule[]): ProjectChange {
    const opened = this.#open()
    if (!opened.ok) return opened
    const current = opened.rules
    const rule = current.rules.find((one) => one.folder === folder)
    if (rule === undefined) return fail('unknown-rule', folder)
    const place = realFolder(folder, folder)
    if (place.kind !== 'folder') return fail(folderState(place.kind), folder)
    if (place.path !== to) return fail('place-changed', folder)
    if (to === '/' || (rule.inside && !this.#mayCover(to))) return fail('too-wide', folder)
    const there = new Set([to])
    const replaced = current.rules.filter(
      (one) => one !== rule && (one.folder === to || leadsTo(one.folder, there)),
    )
    const unseen = this.#unseen(replaced, replaces)
    if (unseen !== null) return unseen
    const rules = current.rules.flatMap((one) => {
      if (one === rule) return [{ ...rule, folder: to }]
      return replaced.includes(one) ? [] : [one]
    })
    return this.#listed(this.#save({ ...current, rules }, opened.stored, null))
  }

  setNoProject(profile: string | null, startOver = false): ProjectChange {
    const opened = this.#open(startOver)
    if (!opened.ok) return opened
    const { stored, rules: current } = opened
    // Asking is what an empty row does already, and saving it would be a first rule.
    if (profile === null && stored.state === 'off') {
      return { ok: true, list: this.list(stored), offer: null, follows: null }
    }
    if (profile === null) {
      return this.#listed(this.#save({ ...current, noProject: null }, stored, null))
    }
    return this.#listed(this.#putRow(opened, profile))
  }

  access(profile: string): AccessComparison | AccessUnreadable | null {
    const compared = this.#compare(profile)
    return compared === 'same' ? null : compared
  }

  /** Writes only what the person saw: `current` and `defaults` must still be today's. */
  copyAccess(profile: string, current: AgentAccess, defaults: AgentAccess): AccessCopy {
    const now = this.#compare(profile)
    if (now === null) return { result: 'failed' }
    if (now === 'same') return { result: 'same' }
    if (now === 'unreadable') return { result: 'unreadable' }
    if (!sameAccess(now.current, current) || !sameAccess(now.defaults, defaults)) {
      return { result: 'changed', comparison: now }
    }
    try {
      this.#options.setAccess(profile, now.defaults)
    } catch (error: unknown) {
      console.error('Could not copy the agent access:', codeOf(error))
      return { result: 'failed' }
    }
    this.#changed()
    return { result: 'copied' }
  }

  /**
   * Sets every rule of a profile to ask, before it is deleted, also when a copy keeps the same
   * key. When its key cannot be read it may be any key, also one that a readable profile keeps a
   * copy of: every rule asks. Throws when that cannot be saved, and then the profile must stay. A damaged list is left
   * as it is: all of it asks already.
   */
  releaseProfile(id: string): void {
    const stored = this.#read()
    if (stored.state === 'unreadable') throw new Error('The project rules cannot be read')
    if (stored.state !== 'ok') return
    const { noProject, rules } = stored.rules
    if (noProject === null && rules.every((rule) => rule.profile === null)) return
    const read = this.#owners.keyOf(id)
    if (read.kind !== 'key' && read.kind !== 'unreadable') return
    const goes = (key: string | null): boolean =>
      key !== null && (read.kind !== 'key' || key === read.key)
    if (!goes(noProject) && !rules.some((rule) => goes(rule.profile))) return
    this.#write(
      {
        version: 1,
        noProject: goes(noProject) ? null : noProject,
        rules: rules.map((rule) => (goes(rule.profile) ? { ...rule, profile: null } : rule)),
      },
      stored,
    )
    this.#changed()
  }

  #read(): StoredRules {
    return readProfileRules(this.#options.userDataDir)
  }

  /** Saves a rule on each of `added`, in the place of `replaced`, which the person must have seen. */
  #put(
    opened: Opened,
    added: readonly string[],
    replaced: readonly ProfileRule[],
    replaces: readonly ReplacedRule[],
    profile: string,
    inside: boolean,
  ): Saved {
    const current = opened.rules
    const unseen = this.#unseen(replaced, replaces)
    if (unseen !== null) return unseen
    const kept = this.#owners.keyFor(profile)
    if ('error' in kept) return fail(kept.error)
    const rules = [
      ...current.rules.filter((rule) => !replaced.includes(rule)),
      ...added.map((folder) => ({ folder, profile: kept.key, inside })),
    ]
    return this.#save({ ...current, rules }, opened.stored, this.#offer(current, profile, kept.key))
  }

  #putRow({ rules: current, stored }: Opened, profile: string): Saved {
    const kept = this.#owners.keyFor(profile)
    if ('error' in kept) return fail(kept.error)
    const offer = this.#offer(current, profile, kept.key)
    return this.#save({ ...current, noProject: kept.key }, stored, offer)
  }

  #listed(saved: Saved): ProjectChange {
    if (!saved.ok) return saved
    const list = this.list({ state: 'ok', rules: saved.rules })
    return { ok: true, list, offer: saved.offer, follows: null }
  }

  /** Null when the request named exactly the rules it replaces, each with the profile it has. */
  #unseen(replaced: readonly ProfileRule[], named: readonly ReplacedRule[]): Failure | null {
    const { ownerOf } = this.#owners.reader()
    const rules = replaced.map(({ folder, profile, inside }) => ({
      folder,
      short: shownShort(folder),
      profile: ownerOf(profile).profile,
      inside,
    }))
    const seen =
      rules.length === named.length &&
      rules.every((rule) =>
        named.some(
          (one) =>
            one.folder === rule.folder &&
            one.profile === rule.profile &&
            one.inside === rule.inside,
        ),
      )
    return seen ? null : { ok: false, error: 'replaces-differ', folder: null, replaces: rules }
  }

  /** A damaged list is replaced only when the screen says to start a new one. */
  #open(startOver = false): Opened | Failure {
    const stored = this.#read()
    if (stored.state === 'unreadable') return fail('not-saved')
    if (stored.state === 'damaged' && !startOver) return fail('list-damaged')
    return { ok: true, stored, rules: stored.state === 'ok' ? stored.rules : NO_RULES }
  }

  #write(rules: ProfileRules, stored: StoredRules): void {
    writeProfileRules(this.#options.userDataDir, rules, stored)
    this.#version += 1
    this.#options.onSave(stored)
  }

  /** After a save, which has happened whatever this does. */
  #changed(): void {
    try {
      this.#options.onChange()
    } catch (error: unknown) {
      console.error('Could not tell the windows about the project rules:', codeOf(error))
    }
  }

  #save(rules: ProfileRules, stored: StoredRules, offer: Offer): Saved {
    try {
      this.#write(rules, stored)
    } catch (error: unknown) {
      console.error('Could not save the project rules:', codeOf(error))
      return fail('not-saved')
    }
    this.#changed()
    return { ok: true, offer, rules }
  }

  #offer(before: ProfileRules, profile: string, key: string): Offer {
    return uses(before, key) ? null : this.access(profile)
  }

  /** Null for Default and for a profile that cannot be used. */
  #compare(profile: string): AccessComparison | AccessUnreadable | 'same' | null {
    if (profile === DEFAULT_PROFILE_ID || !this.#owners.isUsable(profile)) return null
    try {
      const current = this.#accessOf(profile)
      const defaults = this.#accessOf(DEFAULT_PROFILE_ID)
      return sameAccess(current, defaults) ? 'same' : { profile, current, defaults }
    } catch (error: unknown) {
      console.error('Could not read the agent access:', codeOf(error))
      return 'unreadable'
    }
  }

  /**
   * Throws when the saved settings cannot be read, also for an open profile. One that is open with
   * other levels than it saved could not read them as it opened: neither is taken.
   */
  #accessOf(id: string): AgentAccess {
    const saved = readSavedProfileSettings(join(this.#options.dataDirOf(id), 'settings.json'))
    const open = this.#options.openAccessOf(id)
    if (open !== null && !sameAccess(open, saved)) {
      throw new Error('The open levels are not the saved ones')
    }
    const { agentAccounts, agentUploads, agentDownloads } = saved
    return { agentAccounts, agentUploads, agentDownloads }
  }

  #mayCover(folder: string): boolean {
    return mayCoverInside(folder, this.#options.downloadFolders())
  }
}
