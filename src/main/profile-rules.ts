// The file that says which browser profile an agent's folder belongs to, and its marker.
// Any doubt about what is on disk reads as "damaged", which the matcher answers with "ask".
import { lstatSync, readFileSync, renameSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { isRecord } from '../shared/is-record.ts'
import { codeOf } from './error-code.ts'
import { writeFileAtomic } from './profiles.ts'

export const RULES_FILE_NAME = 'agent-profiles.json'
/** Present from the first rule on: without the file, routing still stays on. */
export const RULES_MARKER_NAME = 'agent-profiles.on'

export interface ProfileRule {
  /** The real path of the folder, as `realFolder` answered when the rule was made. */
  readonly folder: string
  /** The random id kept with the profile, never its reusable name; null: ask. */
  readonly profile: string | null
  /** Whether the folders inside are covered too. */
  readonly inside: boolean
}

export interface ProfileRules {
  readonly version: 1
  /** For programs that share one process among projects, and for the folder `/`; null: ask. */
  readonly noProject: string | null
  readonly rules: readonly ProfileRule[]
}

export type StoredRules =
  /** No rule was ever saved: agents go where they went before there were rules. */
  | { readonly state: 'off' }
  | { readonly state: 'damaged' }
  | { readonly state: 'ok'; readonly rules: ProfileRules }

const hasOnly = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).length === keys.length && keys.every((key) => key in value)

const isProfile = (value: unknown): value is string | null =>
  value === null || (typeof value === 'string' && value !== '')

function parseRule(value: unknown): ProfileRule | null {
  if (!isRecord(value) || !hasOnly(value, ['folder', 'profile', 'inside'])) return null
  const { folder, profile, inside } = value
  if (typeof folder !== 'string' || !isAbsolute(folder) || resolve(folder) !== folder) return null
  if (!isProfile(profile) || typeof inside !== 'boolean') return null
  return { folder, profile, inside }
}

/** One bad entry spoils the whole file: a rule left out could hand its folder to a rule above. */
function parseRules(value: unknown): ProfileRules | null {
  if (!isRecord(value) || !hasOnly(value, ['version', 'noProject', 'rules'])) return null
  const { version, noProject, rules } = value
  if (version !== 1 || !isProfile(noProject) || !Array.isArray(rules)) return null
  const parsed: ProfileRule[] = []
  const folders = new Set<string>()
  for (const entry of rules) {
    const rule = parseRule(entry)
    if (rule === null || folders.has(rule.folder)) return null
    folders.add(rule.folder)
    parsed.push(rule)
  }
  return { version, noProject, rules: parsed }
}

/** False only when there is certainly nothing at the path. */
function mayExist(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch (error: unknown) {
    return codeOf(error) !== 'ENOENT'
  }
}

function parseFile(path: string): ProfileRules | null {
  try {
    if (!lstatSync(path).isFile()) return null
    return parseRules(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    return null
  }
}

export function readProfileRules(userDataDir: string): StoredRules {
  const path = join(userDataDir, RULES_FILE_NAME)
  if (!mayExist(join(userDataDir, RULES_MARKER_NAME)) && !mayExist(path)) return { state: 'off' }
  const rules = parseFile(path)
  return rules === null ? { state: 'damaged' } : { state: 'ok', rules }
}

/** Saves the rules, turning routing on for good. A damaged file is set aside, not written over. */
export function writeProfileRules(userDataDir: string, rules: ProfileRules): void {
  if (parseRules(rules) === null) throw new Error('Invalid profile rules')
  const path = join(userDataDir, RULES_FILE_NAME)
  writeFileAtomic(join(userDataDir, RULES_MARKER_NAME), '')
  if (mayExist(path) && parseFile(path) === null) renameSync(path, `${path}.corrupt.${Date.now()}`)
  writeFileAtomic(path, JSON.stringify(rules))
}
