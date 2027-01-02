// One question to the matcher, as plain data, so that it can be answered off the main thread: a
// disk that does not answer then holds no window. The matcher decides; here only the folders that
// a program says it works in add doubt, and never choose.
import { homedir } from 'node:os'
import type { PlatformPath } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  leadsTo,
  projectOf,
  realFolder,
  reportedProject,
  routeAgent,
  type Route,
} from './profile-route.ts'
import type { Disk } from './real-path.ts'
import type { StoredRules } from './profile-rules.ts'

export interface RouteQuery {
  readonly stored: StoredRules
  readonly folder: string
  readonly sharesProcess: boolean
  /** The `roots/list` of the program, as URIs. */
  readonly roots: readonly string[]
  /** The profile of each key that the rules name; null when it has none that can be used. */
  readonly owners: Readonly<Record<string, string | null>>
  readonly downloadFolders: readonly string[]
}

export interface RouteAnswer {
  readonly route: Route | { readonly kind: 'ask'; readonly why: 'folders-differ' | 'unchecked' }
  /** What the rules say by themselves, to tell later whether they changed. */
  readonly ruled: string
  /** The folder that is asked about; null for "no project folder". */
  readonly folder: string | null
  /** Whether `folder` is a real folder, which a rule can be set on. */
  readonly resolved: boolean
  /** The other folders that the program says it works in. */
  readonly also: readonly string[]
  /** The folders of other rules that now lead to `folder`: a rule saved on it replaces them. */
  readonly leadsHere: readonly string[]
}

const keyOf = (route: Route): string =>
  route.kind === 'profile' ? `profile:${route.profile}` : route.kind

/** For a question that got no answer. */
export const unchecked = ({ folder, sharesProcess }: RouteQuery): RouteAnswer => ({
  route: { kind: 'ask', why: 'unchecked' },
  ruled: 'ask',
  folder: reportedProject(folder, sharesProcess),
  resolved: false,
  also: [],
  leadsHere: [],
})

/** The roots that are not the project folder. One that names no local file raises no doubt. */
function otherFolders(roots: readonly string[], folder: string): string[] {
  return roots.flatMap((uri) => {
    if (!uri.startsWith('file:')) return []
    let path: string
    try {
      path = fileURLToPath(uri)
    } catch {
      // Another computer's, which is not the folder either.
      return [uri]
    }
    const place = realFolder(path, homedir())
    return place.kind === 'folder' && place.path === folder ? [] : [path]
  })
}

/** Looked at from the agent's folder, so that no rule's share is reached unless that is on it. */
export function rulesLeadingTo(
  stored: StoredRules,
  folder: string,
  paths?: PlatformPath,
  disk?: Disk,
): string[] {
  if (stored.state !== 'ok') return []
  const here = new Set([folder])
  return stored.rules.rules
    .map((rule) => rule.folder)
    .filter((other) => other !== folder && leadsTo(other, here, folder, paths, disk))
}

export function answerRoute(query: RouteQuery): RouteAnswer {
  const { stored, sharesProcess, owners, downloadFolders } = query
  const project = projectOf(query.folder, sharesProcess)
  const route = routeAgent(
    {
      stored,
      folder: query.folder,
      sharesProcess,
      profileOf: (key) => owners[key] ?? null,
      downloadFolders,
    },
    () => project,
  )
  const { folder, resolved } = project
  // A program with no folder of its own is in `/`: any other root is a doubt.
  const also = sharesProcess ? [] : otherFolders(query.roots, folder ?? '/')
  return {
    route:
      also.length > 0 && route.kind === 'profile' ? { kind: 'ask', why: 'folders-differ' } : route,
    ruled: keyOf(route),
    folder,
    resolved,
    also,
    leadsHere: resolved && folder !== null ? rulesLeadingTo(stored, folder) : [],
  }
}
