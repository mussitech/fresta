// Which profile an agent's folder belongs to. A wrong answer puts an agent in front of another
// profile's passwords, so every doubt is "ask". Nothing here writes, and paths are compared by
// whole segments, on their real form.
import { statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { linkedWorktree, type Worktree } from './git-worktree.ts'
import type { InsideProblem } from '../shared/project-rules.ts'
import type { ProfileRule, StoredRules } from './profile-rules.ts'
import type { PlatformPath } from 'node:path'
import { resolvePlace, type Disk } from './real-path.ts'

export type Route =
  /** No rule was ever saved: the caller does what it did before there were rules. */
  | { readonly kind: 'off' }
  /** `by`: the saved rule that gave it, as `savedRules` writes each one. */
  | { readonly kind: 'profile'; readonly profile: string; readonly by: string }
  /** `why` is set when a rule that is there is not followed. */
  | { readonly kind: 'ask'; readonly why?: 'two-rules' | 'too-wide' }

export interface RouteRequest {
  readonly stored: StoredRules
  /** The folder the connector named. */
  readonly folder: string
  /** Whether the program shares one process among projects, so its folder says nothing. */
  readonly sharesProcess: boolean
  /**
   * The id of the profile that keeps this random id; null when none does, when more than one
   * does, and when the profile is being deleted or cannot be opened.
   */
  readonly profileOf: (key: string) => string | null
  /** Every download folder in use: none of them, nor what holds one, is covered whole. */
  readonly downloadFolders: readonly string[]
}

const ASK: Route = { kind: 'ask' }
const MOUNTS: Partial<Record<NodeJS.Platform, readonly string[]>> = {
  darwin: ['/Volumes'],
  linux: ['/mnt', '/media', '/run/media'],
}

export type RealFolder =
  /** `path` is the one form a folder is stored and matched in. */
  | { readonly kind: 'folder'; readonly path: string }
  /** Certainly no folder there. */
  | { readonly kind: 'gone' }
  /** As `resolvePlace` says: not followed, or not readable. */
  | { readonly kind: 'refused' | 'unreadable'; readonly reached: string }

const ruleText = ({ folder, profile, inside }: ProfileRule): string =>
  JSON.stringify([folder, profile, inside])
const noProjectText = (key: string | null): string => JSON.stringify([null, key])

/**
 * Each saved rule as one text, to tell later which are new or changed; null when unknown. A
 * damaged file holds none.
 */
export const savedRules = (stored: StoredRules): string[] | null => {
  if (stored.state === 'unreadable') return null
  return stored.state === 'ok'
    ? [noProjectText(stored.rules.noProject), ...stored.rules.rules.map(ruleText)]
    : []
}

/** `from` as `resolvePlace` takes it: the folder that the agent, or the person, is in. */
export function realFolder(
  path: string,
  from: string,
  paths?: PlatformPath,
  disk?: Disk,
): RealFolder {
  const place = resolvePlace(path, from, paths, disk)
  if (place.kind === 'there' && place.directory) return { kind: 'folder', path: place.path }
  return place.kind === 'there' || place.kind === 'gone' ? { kind: 'gone' } : place
}

/** The folder that counts as the project; null for a program with none. */
export const reportedProject = (folder: string, sharesProcess: boolean): string | null =>
  sharesProcess || folder === '/' ? null : folder

export interface Project {
  /** The real folder; the reported one when it cannot be resolved; null for none. */
  readonly folder: string | null
  readonly resolved: boolean
}

export function projectOf(reported: string, sharesProcess: boolean): Project {
  const folder = reportedProject(reported, sharesProcess)
  if (folder === null) return { folder, resolved: true }
  // Never from the reported folder itself: that would let it name the share that is reached.
  const place = realFolder(folder, homedir())
  if (place.kind !== 'folder') return { folder, resolved: false }
  return { folder: place.path === '/' ? null : place.path, resolved: true }
}

/**
 * Whether a rule's folder now leads to one of these, so that both would decide for it. A link
 * that is not followed leads as far as it is known to.
 */
export function leadsTo(
  folder: string,
  places: ReadonlySet<string>,
  /** The folder whose share may be reached; a routing question gives the agent's own. */
  from = folder,
  paths?: PlatformPath,
  disk?: Disk,
): boolean {
  const place = realFolder(folder, from, paths, disk)
  if (place.kind === 'gone') return false
  return places.has(place.kind === 'folder' ? place.path : place.reached)
}

const segments = (path: string): string[] => path.split(sep).filter((part) => part !== '')

function within(path: string, parent: string): boolean {
  const parts = segments(path)
  return segments(parent).every((part, index) => parts[index] === part)
}

const isRoot = (folder: string): boolean => dirname(folder) === folder

/**
 * Why a rule on this folder may not cover what is inside it: not a whole disk, nor the home,
 * downloads or temporary folders, nor any folder that holds one of them. Null when it may.
 */
export function insideProblem(
  folder: string,
  downloadFolders: readonly string[],
): InsideProblem | null {
  if (isRoot(folder)) return 'disk'
  // The folder that holds the disks of one user, whether any is mounted or not.
  if (process.platform === 'linux' && ['/media', '/run/media'].includes(dirname(folder))) {
    return 'disk'
  }
  try {
    // Another device than its parent: the top of a volume.
    if (statSync(folder).dev !== statSync(dirname(folder)).dev) return 'disk'
  } catch {
    return 'unchecked'
  }
  const wide: readonly (readonly [InsideProblem, readonly string[]])[] = [
    ['home', [homedir()]],
    ['downloads', [join(homedir(), 'Downloads'), ...downloadFolders]],
    ['temporary', [tmpdir(), '/tmp']],
    ['disk', MOUNTS[process.platform] ?? []],
  ]
  const holds = (place: string): boolean => {
    const real = realFolder(place, folder)
    return within(real.kind === 'folder' ? real.path : resolve(place), folder)
  }
  return wide.find(([, places]) => places.some(holds))?.[0] ?? null
}

export const mayCoverInside = (folder: string, downloadFolders: readonly string[]): boolean =>
  insideProblem(folder, downloadFolders) === null

interface Found {
  readonly rule: ProfileRule
  /**
   * Where its folder leads today, as far as is known when it is refused or unreadable; null when
   * it is gone.
   */
  readonly leads: string | null
  /** Whether its folder is no longer the folder the rule was made on. */
  readonly broken: boolean
}

function find(rule: ProfileRule, from: string): Found {
  const real = realFolder(rule.folder, from)
  if (real.kind === 'folder') return { rule, leads: real.path, broken: real.path !== rule.folder }
  return { rule, leads: real.kind === 'gone' ? null : real.reached, broken: true }
}

/** Whether the rule was set on this folder or below it, or leads there today. */
const isSetUnder = ({ rule, leads }: Found, folder: string): boolean =>
  within(rule.folder, folder) || (leads !== null && within(leads, folder))

/** What the closest rule over a folder says, whatever its state; null when none covers it. */
function closest(found: readonly Found[], folder: string, request: RouteRequest): Route | null {
  let depth = -1
  let nearest: Found[] = []
  for (const entry of found) {
    // A rule that now leads elsewhere still counts where it was and where it leads.
    const places = [entry.rule.folder, entry.leads].filter(
      (place): place is string => place !== null && within(folder, place),
    )
    if (places.length === 0) continue
    const own = Math.max(...places.map((place) => segments(place).length))
    if (own > depth) {
      depth = own
      nearest = [entry]
    } else if (own === depth) nearest.push(entry)
  }
  const [entry, other] = nearest
  if (entry === undefined) return null
  const { rule } = entry
  if (other !== undefined) return { kind: 'ask', why: 'two-rules' }
  if (entry.broken || rule.profile === null) return ASK
  if (segments(folder).length > depth) {
    if (!rule.inside) return ASK
    if (!mayCoverInside(rule.folder, request.downloadFolders)) {
      return { kind: 'ask', why: 'too-wide' }
    }
  }
  const profile = request.profileOf(rule.profile)
  return profile === null ? ASK : { kind: 'profile', profile, by: ruleText(rule) }
}

/** Whether the path, as far as it is there, is its own real path: no link takes it elsewhere. */
function leadsNowhereElse(path: string, from: string): boolean {
  const place = resolvePlace(path, from)
  return 'linked' in place && !place.linked && place.path === place.walked
}

function matchFolder(
  found: readonly Found[],
  folder: string,
  worktree: Worktree | null,
  request: RouteRequest,
): Route {
  if (worktree === null) return closest(found, folder, request) ?? ASK
  const { root, main } = worktree
  const own = found.filter((one) => isSetUnder(one, root))
  const ownRoute = closest(own, folder, request)
  if (ownRoute !== null) return ownRoute
  const twin = join(main, ...segments(folder).slice(segments(root).length))
  if (!leadsNowhereElse(twin, main)) return ASK
  const mainRoute = closest(found, twin, request)
  if (mainRoute !== null) return mainRoute
  // A repository with rules of its own never borrows those around its worktree.
  if (found.some((one) => isSetUnder(one, main))) return ASK
  return closest(found, folder, request) ?? ASK
}

function noProjectRoute({ stored, profileOf }: RouteRequest): Route {
  const key = stored.state === 'ok' ? stored.rules.noProject : null
  const profile = key === null ? null : profileOf(key)
  return profile === null ? ASK : { kind: 'profile', profile, by: noProjectText(key) }
}

/** For a real folder; `found` are all the rules as they stand, `named` the folder as reported. */
function routeReal(
  found: () => readonly Found[],
  real: string,
  named: string,
  request: RouteRequest,
): Route {
  // The top of a Windows drive or share is a folder like any other.
  if (real === '/') return noProjectRoute(request)
  const worktree = linkedWorktree(real)
  const rules = found()
  // Reached through a link from where a rule no longer holds: that rule may have meant it.
  if (named !== real && rules.some((one) => one.broken && within(named, one.rule.folder))) {
    return ASK
  }
  return matchFolder(rules, real, worktree, request)
}

/** `project`: as `projectOf`, for a caller that has already asked. */
export function routeAgent(
  request: RouteRequest,
  project = (): Project => projectOf(request.folder, request.sharesProcess),
): Route {
  const { stored, folder } = request
  if (stored.state === 'off') return { kind: 'off' }
  if (stored.state !== 'ok') return ASK
  try {
    const { folder: real, resolved } = project()
    if (real === null) return noProjectRoute(request)
    if (!resolved) return ASK
    // Every rule, on any disk: one whose folder is now a link may lead to this one. A share that
    // is away can hold this, so routing asks from a thread of its own.
    const found = (): Found[] => stored.rules.rules.map((rule) => find(rule, real))
    return routeReal(found, real, resolve(folder), request)
  } catch {
    return ASK
  }
}

/** What routing does with a rule, whatever its profile. */
export type Standing =
  | 'followed'
  /** Followed in the folder itself, and asks inside although the rule covers it. */
  | 'too-wide'
  /** Another rule is, or now leads, on the same folder. */
  | 'two-rules'
  /** The folder counts as no project at all. */
  | 'no-project'
  /** Routing could not prove what the folder is. */
  | 'unproven'

const NO_PROJECT = 'no-project'
/** A name that no folder can have, so that no rule is set on it. */
const ANY_CHILD = '\0'

/**
 * Asks the matcher about each rule's own folder, with every rule answering with its folder. Only
 * for a rule whose folder is still where it was.
 */
export function standings(
  rules: readonly ProfileRule[],
  downloadFolders: readonly string[],
): (rule: ProfileRule) => Standing {
  const answering = rules.map((rule) => ({ ...rule, profile: rule.folder }))
  const request: RouteRequest = {
    stored: { state: 'ok', rules: { version: 1, noProject: NO_PROJECT, rules: answering } },
    folder: '',
    sharesProcess: false,
    profileOf: (of) => of,
    downloadFolders,
  }
  let all: Found[] | null = null
  const found = (): Found[] => (all ??= answering.map((rule) => find(rule, rule.folder)))
  return ({ folder, inside }) => {
    try {
      const own = routeReal(found, folder, folder, request)
      if (own.kind === 'profile' && own.profile === NO_PROJECT) return 'no-project'
      if (own.kind === 'ask') return own.why === 'two-rules' ? 'two-rules' : 'unproven'
      if (own.kind !== 'profile' || own.profile !== folder) return 'unproven'
      const below = inside ? closest(found(), join(folder, ANY_CHILD), request) : null
      return below?.kind === 'ask' && below.why === 'too-wide' ? 'too-wide' : 'followed'
    } catch {
      return 'unproven'
    }
  }
}
