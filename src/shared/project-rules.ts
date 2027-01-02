// What the screens and the browser say to each other about which profile each project folder uses.
// A `profile` here is always the id of a profile, as in `BrowserState.profiles`.
import { isRecord } from './is-record.ts'
import { isValidProfileId } from './profiles.ts'
import { AGENT_ACCOUNT_LEVELS, AGENT_FILE_LEVELS, type Settings } from './settings.ts'

/**
 * How a rule stands today. `ok`: the agent gets the profile. `too-wide` and `no-project` say what
 * happens instead; with any other the agent asks.
 */
export type ProjectRuleState =
  | 'ok'
  /** Followed in the folder itself; "everything inside" no longer holds there, so it asks. */
  | 'too-wide'
  /** Another rule is, or now leads, on the same folder. */
  | 'doubled'
  /** `/`: it counts as no project, so the no-project row decides and this rule does nothing. */
  | 'no-project'
  | 'folder-gone'
  /** The folder now leads elsewhere: off until the person confirms the new place. */
  | 'moved'
  | 'folder-refused'
  | 'folder-unreadable'
  /** No profile keeps the rule's key, or more than one does. */
  | 'profile-gone'
  /** The profile is there and cannot be opened. */
  | 'profile-unavailable'

/** Why "everything inside" cannot be chosen: what the folder is, or holds. */
export type InsideProblem = 'home' | 'disk' | 'downloads' | 'temporary' | 'unchecked'

export interface ProjectRuleView {
  /** As stored: what names the rule in every request. */
  folder: string
  /** The same folder for showing, as `~/…` under the home folder. */
  short: string
  /** Whether the folders inside are covered too. */
  inside: boolean
  /** Null when the rule has none: `profile-gone`, or a folder problem over a gone profile. */
  profile: string | null
  state: ProjectRuleState
  /** Where a `moved` folder leads today. */
  leads?: string
  leadsShort?: string
  /** Whether "everything inside" can be chosen for it. */
  mayCoverInside: boolean
  /** Null when it can. */
  insideProblem: InsideProblem | null
}

export interface ProjectRulesView {
  /**
   * `none`: no rule was ever saved, all agents use Default. `damaged`: what is there is no list,
   * and a new one may be started. `unreadable`: it could not be read now; try again.
   */
  file: 'none' | 'ok' | 'damaged' | 'unreadable'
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
  short: string
  problem: 'folder-gone' | 'folder-refused' | 'folder-unreadable' | null
  mayCoverInside: boolean
  insideProblem: InsideProblem | null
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
  /** The list on disk is damaged, and the request did not say to start a new one. */
  | 'list-damaged'
  /** The folder no longer leads where the screen said. */
  | 'place-changed'
  /** The list could not be read or written; nothing changed. */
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

/** What became of a request to copy Default's access. Only `copied` wrote anything. */
export type AccessCopy =
  | { result: 'copied' }
  /** The profile's access is Default's already. */
  | { result: 'same' }
  /** Not what the person saw any more: show this and ask again. */
  | { result: 'changed'; comparison: AccessComparison }
  | { result: 'failed' }

export interface ProjectsApi {
  list: () => Promise<ProjectRulesView>
  /** Opens the system's picker; empty when the person cancels. */
  pick: () => Promise<PickedFolder[]>
  /**
   * All or none. A folder that is already listed, or that a moved rule leads to, takes the new
   * answer. `startOver`: replace a damaged list, whose file is kept aside.
   */
  add: (
    folders: string[],
    profile: string,
    inside: boolean,
    startOver?: boolean,
  ) => Promise<ProjectChange>
  change: (folder: string, patch: { profile?: string; inside?: boolean }) => Promise<ProjectChange>
  remove: (folder: string) => Promise<ProjectChange>
  /** `to` is the `leads` that the person saw. Any other rule on that place is replaced. */
  useNewPlace: (folder: string, to: string) => Promise<ProjectChange>
  setNoProject: (profile: string | null, startOver?: boolean) => Promise<ProjectChange>
  /** Null when there is nothing to offer: Default, no such profile, or the same access. */
  access: (profile: string) => Promise<AccessComparison | null>
  /**
   * Copies Default's three levels, once, if both are still as the person saw them. "Always on
   * this site" is never copied.
   */
  copyAccess: (profile: string, current: AgentAccess, defaults: AgentAccess) => Promise<AccessCopy>
}

export type ProjectRequest =
  | { type: 'list' }
  | { type: 'pick' }
  | { type: 'add'; folders: string[]; profile: string; inside: boolean; startOver: boolean }
  | { type: 'change'; folder: string; profile?: string; inside?: boolean }
  | { type: 'remove'; folder: string }
  | { type: 'use-new-place'; folder: string; to: string }
  | { type: 'no-project'; profile: string | null; startOver: boolean }
  | { type: 'access'; profile: string }
  | { type: 'copy-access'; profile: string; current: AgentAccess; defaults: AgentAccess }

const MOST_FOLDERS = 100

const isFolder = (value: unknown): value is string => typeof value === 'string' && value !== ''

function parseAccess(value: unknown): AgentAccess | null {
  if (!isRecord(value)) return null
  const agentAccounts = AGENT_ACCOUNT_LEVELS.find((level) => level === value['agentAccounts'])
  const agentUploads = AGENT_FILE_LEVELS.find((level) => level === value['agentUploads'])
  const agentDownloads = AGENT_FILE_LEVELS.find((level) => level === value['agentDownloads'])
  return agentAccounts && agentUploads && agentDownloads
    ? { agentAccounts, agentUploads, agentDownloads }
    : null
}

/** Reads what a screen sent; null for anything else. */
export function parseProjectRequest(value: unknown): ProjectRequest | null {
  if (!isRecord(value)) return null
  const { type, folder, folders, profile, inside, to, startOver = false } = value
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
        typeof inside === 'boolean' &&
        typeof startOver === 'boolean'
        ? { type, folders, profile, inside, startOver }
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
      return (profile === null || isValidProfileId(profile)) && typeof startOver === 'boolean'
        ? { type, profile, startOver }
        : null
    case 'access':
      return isValidProfileId(profile) ? { type, profile } : null
    case 'copy-access': {
      const current = parseAccess(value['current'])
      const defaults = parseAccess(value['defaults'])
      return isValidProfileId(profile) && current && defaults
        ? { type, profile, current, defaults }
        : null
    }
    default:
      return null
  }
}
