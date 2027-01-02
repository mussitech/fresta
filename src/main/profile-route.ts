// Which profile an agent's folder belongs to. A wrong answer puts an agent in front of another
// profile's passwords, so every doubt is "ask". Nothing here writes, and paths are compared by
// whole segments, on their real form.
import { realpathSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, parse, resolve, sep } from 'node:path'
import { codeOf } from './error-code.ts'
import { linkedWorktree, type Worktree } from './git-worktree.ts'
import type { ProfileRule, StoredRules } from './profile-rules.ts'
import { lstatOrNull } from './profiles.ts'

export type Route =
  /** No rule was ever saved: the caller does what it did before there were rules. */
  | { readonly kind: 'off' }
  | { readonly kind: 'profile'; readonly profile: string }
  | { readonly kind: 'ask' }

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

/** The one form a folder is stored and matched in; null when it is not a folder that is there. */
export function realFolder(path: string): string | null {
  if (!isAbsolute(path)) return null
  try {
    const real = realpathSync.native(path)
    return statSync(real).isDirectory() ? real : null
  } catch {
    return null
  }
}

const segments = (path: string): string[] => path.split(sep).filter((part) => part !== '')

function within(path: string, parent: string): boolean {
  const parts = segments(path)
  return segments(parent).every((part, index) => parts[index] === part)
}

const isRoot = (folder: string): boolean => dirname(folder) === folder

/** The disk or share that a path is on, as far as its text says. */
function volumeOf(path: string): string {
  // shortcut: knows only the usual places of mounted disks; a share mounted elsewhere counts as
  // the system disk and is still asked of the disk. Read the table of mounts when that shows.
  const top = MOUNTS[process.platform]?.find((place) => path !== place && within(path, place))
  if (top === undefined) return parse(path).root.toLowerCase()
  // Under `media` a folder of each user holds their disks.
  const below = segments(top).length + (top.endsWith('media') ? 2 : 1)
  return join(sep, ...segments(path).slice(0, below))
}

/**
 * Whether a rule on this folder may cover what is inside it: not a whole disk, nor the home,
 * downloads or temporary folders, nor any folder that holds one of them.
 */
export function mayCoverInside(folder: string, downloadFolders: readonly string[]): boolean {
  if (isRoot(folder)) return false
  // The folder that holds the disks of one user, whether any is mounted or not.
  if (process.platform === 'linux' && ['/media', '/run/media'].includes(dirname(folder))) {
    return false
  }
  try {
    // Another device than its parent: the top of a volume.
    if (statSync(folder).dev !== statSync(dirname(folder)).dev) return false
  } catch {
    return false
  }
  const wide = [
    homedir(),
    join(homedir(), 'Downloads'),
    tmpdir(),
    '/tmp',
    ...(MOUNTS[process.platform] ?? []),
    ...downloadFolders,
  ]
  return wide.every((place) => !within(realFolder(place) ?? resolve(place), folder))
}

interface Found {
  readonly rule: ProfileRule
  /** Where its folder leads today; null when it is gone. */
  readonly real: string | null
}

const isBroken = ({ rule, real }: Found): boolean => real !== rule.folder

/** Whether the rule was set on this folder or below it, or leads there today. */
const isSetUnder = ({ rule, real }: Found, folder: string): boolean =>
  within(rule.folder, folder) || (real !== null && within(real, folder))

/** What the closest rule over a folder says, whatever its state; null when none covers it. */
function closest(found: readonly Found[], folder: string, request: RouteRequest): Route | null {
  let depth = -1
  let nearest: Found[] = []
  for (const entry of found) {
    // A rule that now leads elsewhere still counts where it was and where it leads.
    const places = [entry.rule.folder, entry.real].filter(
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
  if (other !== undefined || isBroken(entry) || rule.profile === null) return ASK
  if (segments(folder).length > depth) {
    if (!rule.inside || !mayCoverInside(rule.folder, request.downloadFolders)) return ASK
  }
  const profile = request.profileOf(rule.profile)
  return profile === null ? ASK : { kind: 'profile', profile }
}

/** Whether the path, as far as it is there, is its own real path: no link takes it elsewhere. */
function leadsNowhereElse(path: string): boolean {
  for (let probe = path; ; probe = dirname(probe)) {
    try {
      return realpathSync.native(probe) === probe
    } catch (error: unknown) {
      if (codeOf(error) !== 'ENOENT' && codeOf(error) !== 'ENOTDIR') throw error
      // Something is there and leads nowhere: a broken link.
      if (lstatOrNull(probe) !== null || isRoot(probe)) return false
    }
  }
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
  if (!leadsNowhereElse(twin)) return ASK
  const mainRoute = closest(found, twin, request)
  if (mainRoute !== null) return mainRoute
  // A repository with rules of its own never borrows those around its worktree.
  if (found.some((one) => isSetUnder(one, main))) return ASK
  return closest(found, folder, request) ?? ASK
}

export function routeAgent(request: RouteRequest): Route {
  const { stored, folder, sharesProcess, profileOf } = request
  if (stored.state === 'off') return { kind: 'off' }
  if (stored.state === 'damaged') return ASK
  const { rules, noProject } = stored.rules
  const noProjectRoute = (): Route => {
    const profile = noProject === null ? null : profileOf(noProject)
    return profile === null ? ASK : { kind: 'profile', profile }
  }
  try {
    if (sharesProcess) return noProjectRoute()
    const real = realFolder(folder)
    if (real === null) return ASK
    // The top of a Windows drive or share is a folder like any other.
    if (real === '/') return noProjectRoute()
    const worktree = linkedWorktree(real)
    const named = resolve(folder)
    // A rule on a disk or share that none of these is on is left alone: it may be away, and asking
    // the disk for it would stall the browser. The system disk is always asked.
    const near = new Set([homedir(), named, real, worktree?.main ?? real].map(volumeOf))
    const found = rules
      .filter((rule) => near.has(volumeOf(rule.folder)))
      .map((rule) => ({ rule, real: realFolder(rule.folder) }))
    // Reached through a link from where a rule no longer holds: that rule may have meant it.
    if (named !== real && found.some((one) => isBroken(one) && within(named, one.rule.folder))) {
      return ASK
    }
    return matchFolder(found, real, worktree, request)
  } catch {
    return ASK
  }
}
