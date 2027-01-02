// What the screens and the browser say to each other about which profile each project folder uses.
// A `profile` here is always the id of a profile, as in `BrowserState.profiles`.
import { isRecord } from './is-record.ts'
import { isValidProfileId } from './profiles.ts'
import type { Settings } from './settings.ts'

/** How a rule stands today. Everything but `ok` means that the agent asks. */
export type ProjectRuleState =
  | 'ok'
  | 'folder-gone'
  /** The folder now leads elsewhere: off until the person confirms the new place. */
  | 'moved'
  | 'folder-refused'
  | 'folder-unreadable'
  /** No profile keeps the rule's key, or more than one does. */
  | 'profile-gone'
  /** The profile is there and cannot be opened. */
  | 'profile-unavailable'

export interface ProjectRuleView {
  /** As stored: what names the rule in every request. */
  folder: string
  /** Whether the folders inside are covered too. */
  inside: boolean
  /** Null when the rule has none: `profile-gone`, or a folder problem over a gone profile. */
  profile: string | null
  state: ProjectRuleState
  /** Where a `moved` folder leads today. */
  leads?: string
  /** Whether "everything inside" can be chosen for it. */
  mayCoverInside: boolean
}

export interface ProjectRulesView {
  /** `none`: no rule was ever saved, all agents use Default. `damaged`: the list cannot be read. */
  file: 'none' | 'ok' | 'damaged'
  rules: ProjectRuleView[]
  /** The row for agents without a project folder; `ask` is "Ask each time". */
  noProject: {
    profile: string | null
    state: 'ask' | 'ok' | 'profile-gone' | 'profile-unavailable'
  }
}

/** One folder the person chose in the system's picker. */
export interface PickedFolder {
  /** The real path, or what was picked when it has a problem. */
  folder: string
  problem: 'folder-gone' | 'folder-refused' | 'folder-unreadable' | null
  mayCoverInside: boolean
}

export type AgentAccess = Pick<Settings, 'agentAccounts' | 'agentUploads' | 'agentDownloads'>

/** What a profile's agents may do beside what Default's may. */
export interface AccessComparison {
  profile: string
  current: AgentAccess
  defaults: AgentAccess
}

export type ProjectError =
  /** A whole disk, home, Downloads, a temporary folder, or one that holds them. */
  | 'too-wide'
  | 'folder-gone'
  | 'folder-refused'
  | 'folder-unreadable'
  | 'unknown-profile'
  | 'profile-unavailable'
  | 'unknown-rule'
  /** Another rule is already on the new place. */
  | 'already-listed'
  /** The folder no longer leads where the screen said. */
  | 'place-changed'
  /** Writing failed; nothing changed. */
  | 'not-saved'

export type ProjectChange =
  | {
      ok: true
      list: ProjectRulesView
      /** Set when a profile got its first rule and its agents have other access than Default's. */
      offer: AccessComparison | null
      /** After `remove`: the rule folder that this one follows now; null: its agents are asked. */
      follows: string | null
    }
  | { ok: false; error: ProjectError; folder: string | null }

export interface ProjectsApi {
  list: () => Promise<ProjectRulesView>
  /** Opens the system's picker; empty when the person cancels. */
  pick: () => Promise<PickedFolder[]>
  /** All or none. A folder that is already listed takes the new answer. */
  add: (folders: string[], profile: string, inside: boolean) => Promise<ProjectChange>
  change: (folder: string, patch: { profile?: string; inside?: boolean }) => Promise<ProjectChange>
  remove: (folder: string) => Promise<ProjectChange>
  /** `to` is the `leads` that the person saw. */
  useNewPlace: (folder: string, to: string) => Promise<ProjectChange>
  setNoProject: (profile: string | null) => Promise<ProjectChange>
  /** Null when there is nothing to offer: Default, no such profile, or the same access. */
  access: (profile: string) => Promise<AccessComparison | null>
  /** Copies Default's three levels, once. "Always on this site" is never copied. */
  copyAccess: (profile: string) => Promise<boolean>
}

export type ProjectRequest =
  | { type: 'list' }
  | { type: 'pick' }
  | { type: 'add'; folders: string[]; profile: string; inside: boolean }
  | { type: 'change'; folder: string; profile?: string; inside?: boolean }
  | { type: 'remove'; folder: string }
  | { type: 'use-new-place'; folder: string; to: string }
  | { type: 'no-project'; profile: string | null }
  | { type: 'access'; profile: string }
  | { type: 'copy-access'; profile: string }

const MOST_FOLDERS = 100

const isFolder = (value: unknown): value is string => typeof value === 'string' && value !== ''

/** Reads what a screen sent; null for anything else. */
export function parseProjectRequest(value: unknown): ProjectRequest | null {
  if (!isRecord(value)) return null
  const { type, folder, folders, profile, inside, to } = value
  switch (type) {
    case 'list':
    case 'pick':
      return { type }
    case 'add':
      return Array.isArray(folders) &&
        folders.length > 0 &&
        folders.length <= MOST_FOLDERS &&
        folders.every(isFolder) &&
        isValidProfileId(profile) &&
        typeof inside === 'boolean'
        ? { type, folders, profile, inside }
        : null
    case 'change':
      if (!isFolder(folder)) return null
      if (profile !== undefined && !isValidProfileId(profile)) return null
      if (inside !== undefined && typeof inside !== 'boolean') return null
      return {
        type,
        folder,
        ...(profile !== undefined && { profile }),
        ...(inside !== undefined && { inside }),
      }
    case 'remove':
      return isFolder(folder) ? { type, folder } : null
    case 'use-new-place':
      return isFolder(folder) && isFolder(to) ? { type, folder, to } : null
    case 'no-project':
      return profile === null || isValidProfileId(profile) ? { type, profile } : null
    case 'access':
    case 'copy-access':
      return isValidProfileId(profile) ? { type, profile } : null
    default:
      return null
  }
}
