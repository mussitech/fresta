// One question to the matcher, as plain data, so that it can be answered off the main thread: a
// disk that does not answer then holds no window. The matcher decides; here only the folders that
// a program says it works in add doubt, and never choose.
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { realFolder, routeAgent, type Route } from './profile-route.ts'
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
  readonly route: Route | { readonly kind: 'ask'; readonly why: 'folders-differ' }
  /** What the rules say by themselves, to tell later whether they changed. */
  readonly ruled: string
  /** The folder that is asked about; null for "no project folder". */
  readonly folder: string | null
  /** Whether `folder` is a real folder, which a rule can be set on. */
  readonly resolved: boolean
  /** The other folders that the program says it works in. */
  readonly also: readonly string[]
}

const keyOf = (route: Route): string =>
  route.kind === 'profile' ? `profile:${route.profile}` : route.kind

function projectOf({ folder, sharesProcess }: RouteQuery) {
  if (sharesProcess || folder === '/') return { folder: null, resolved: true }
  // Never from the reported folder itself: that would let it name the share that is reached.
  const place = realFolder(folder, homedir())
  if (place.kind !== 'folder') return { folder, resolved: false }
  return { folder: place.path === '/' ? null : place.path, resolved: true }
}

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

export function answerRoute(query: RouteQuery): RouteAnswer {
  const { stored, sharesProcess, owners, downloadFolders } = query
  const route = routeAgent({
    stored,
    folder: query.folder,
    sharesProcess,
    profileOf: (key) => owners[key] ?? null,
    downloadFolders,
  })
  const project = projectOf(query)
  const also = project.folder === null ? [] : otherFolders(query.roots, project.folder)
  return {
    route:
      also.length > 0 && route.kind === 'profile' ? { kind: 'ask', why: 'folders-differ' } : route,
    ruled: keyOf(route),
    ...project,
    also,
  }
}
