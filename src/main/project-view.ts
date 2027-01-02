// The list of project folders as a screen draws it. What a row says about routing is what the
// matcher answers, never a rule of its own.
import type {
  ProjectRuleState,
  ProjectRulesView,
  ProjectRuleView,
} from '../shared/project-rules.ts'
import { insideProblem, realFolder, routeAgent, standings, type Standing } from './profile-route.ts'
import type { ProfileRule, ProfileRules, StoredRules } from './profile-rules.ts'
import { shortFolder } from './short-folder.ts'

/** Whose a stored key is today. Only `ok` is a profile that routing reaches. */
export type Owner =
  | { readonly state: 'ok'; readonly profile: string }
  | { readonly state: 'profile-unavailable'; readonly profile: string | null }
  | { readonly state: 'profile-gone'; readonly profile: null }

export type OwnerOf = (key: string | null) => Owner

export const NO_RULES: ProfileRules = { version: 1, noProject: null, rules: [] }

export const folderState = (kind: 'gone' | 'refused' | 'unreadable') => `folder-${kind}` as const

/** What the screen draws when the folder is where it was; `ok` defers to the profile. */
const STANDING: Record<Standing, ProjectRuleState> = {
  followed: 'ok',
  'too-wide': 'too-wide',
  'two-rules': 'doubled',
  'no-project': 'no-project',
  unproven: 'folder-refused',
}

function ruleView(
  rule: ProfileRule,
  ownerOf: OwnerOf,
  standingOf: (rule: ProfileRule) => Standing,
  downloadFolders: readonly string[],
): ProjectRuleView {
  // shortcut: a rule on a share that is away can hold this; read it off the main thread then.
  const place = realFolder(rule.folder, rule.folder)
  const owner = ownerOf(rule.profile)
  let state: ProjectRuleState
  let leads: string | null = null
  if (place.kind !== 'folder') {
    state = folderState(place.kind)
  } else if (place.path !== rule.folder) {
    state = 'moved'
    leads = place.path
  } else {
    const standing = standingOf(rule)
    const followed = standing === 'followed' || standing === 'too-wide'
    state = followed && owner.state !== 'ok' ? owner.state : STANDING[standing]
  }
  const problem =
    place.kind === 'folder' ? insideProblem(place.path, downloadFolders) : ('unchecked' as const)
  return {
    folder: rule.folder,
    short: shortFolder(rule.folder),
    inside: rule.inside,
    profile: owner.profile,
    state,
    ...(leads !== null && { leads, leadsShort: shortFolder(leads) }),
    mayCoverInside: problem === null,
    insideProblem: problem,
  }
}

export function rulesView(
  stored: StoredRules,
  ownerOf: OwnerOf,
  unreadableProfiles: readonly string[],
  downloadFolders: readonly string[],
): ProjectRulesView {
  const { rules, noProject } = stored.state === 'ok' ? stored.rules : NO_RULES
  const standingOf = standings(rules, downloadFolders)
  const fallback = ownerOf(noProject)
  return {
    file: stored.state === 'off' ? 'none' : stored.state,
    rules: rules.map((rule) => ruleView(rule, ownerOf, standingOf, downloadFolders)),
    noProject: {
      profile: fallback.profile,
      state: noProject === null ? 'ask' : fallback.state,
    },
    unreadableProfiles: [...unreadableProfiles],
  }
}

/** Which rule now decides for a folder: the matcher, answering with the rule's own folder. */
export function followed(
  rules: ProfileRules,
  folder: string,
  ownerOf: OwnerOf,
  downloadFolders: readonly string[],
): string | null {
  const route = routeAgent({
    stored: {
      state: 'ok',
      rules: {
        version: 1,
        noProject: null,
        rules: rules.rules.map((rule) => ({
          ...rule,
          profile: ownerOf(rule.profile).state === 'ok' ? rule.folder : null,
        })),
      },
    },
    folder,
    sharesProcess: false,
    profileOf: (of) => of,
    downloadFolders,
  })
  return route.kind === 'profile' ? route.profile : null
}
