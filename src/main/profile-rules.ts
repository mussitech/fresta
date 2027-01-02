// The file that says which browser profile an agent's folder belongs to, and its marker.
// Any doubt about what is on disk reads as "damaged" or "unreadable", which the matcher answers
// with "ask".
import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { isRecord } from '../shared/is-record.ts'
import { codeOf } from './error-code.ts'
import { AS_IT_IS } from './open-as-it-is.ts'
import { lstatOrNull, writeFileAtomic } from './profiles.ts'

export const RULES_FILE_NAME = 'agent-profiles.json'
/** Present from the first rule on: without the file, routing still stays on. */
export const RULES_MARKER_NAME = 'agent-profiles.on'

/** Far above what any number of rules made by hand takes. */
const LARGEST_RULES = 1024 * 1024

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
  /** It was read, and what is there is no list. */
  | { readonly state: 'damaged' }
  /** The disk would not give it, which may pass: never taken for damaged, nor written over. */
  | { readonly state: 'unreadable' }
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

/** The text of a small regular file, not reached through a link; null for anything else. */
export function readSmallFile(path: string, largest: number): string | null {
  // Looked at first for Windows, where opening follows a link.
  if (!lstatOrNull(path)?.isFile()) return null
  const file = openSync(path, AS_IT_IS)
  try {
    const status = fstatSync(file)
    return status.isFile() && status.size <= largest ? readFileSync(file, 'utf8') : null
  } finally {
    closeSync(file)
  }
}

function parseFile(path: string): Exclude<StoredRules, { state: 'off' }> {
  let text: string | null
  try {
    text = readSmallFile(path, LARGEST_RULES)
  } catch {
    return { state: 'unreadable' }
  }
  try {
    const rules = text === null ? null : parseRules(JSON.parse(text))
    return rules === null ? { state: 'damaged' } : { state: 'ok', rules }
  } catch {
    return { state: 'damaged' }
  }
}

export function readProfileRules(userDataDir: string): StoredRules {
  const path = join(userDataDir, RULES_FILE_NAME)
  if (!mayExist(join(userDataDir, RULES_MARKER_NAME)) && !mayExist(path)) return { state: 'off' }
  return parseFile(path)
}

/**
 * Saves the rules, turning routing on for good. `stored` is what the caller read for this change:
 * a damaged file is set aside, not written over, and one that could not be read is left alone.
 * Throws when it cannot, and routing stays off if it was.
 */
export function writeProfileRules(
  userDataDir: string,
  rules: ProfileRules,
  stored: StoredRules = readProfileRules(userDataDir),
): void {
  if (parseRules(rules) === null) throw new Error('Invalid profile rules')
  if (stored.state === 'unreadable') throw new Error('The profile rules cannot be read')
  const path = join(userDataDir, RULES_FILE_NAME)
  const marker = join(userDataDir, RULES_MARKER_NAME)
  writeFileAtomic(marker, '')
  try {
    if (stored.state === 'damaged' && mayExist(path)) {
      renameSync(path, `${path}.corrupt.${Date.now()}`)
    }
    writeFileAtomic(path, JSON.stringify(rules))
  } catch (error: unknown) {
    if (stored.state === 'off') rmSync(marker, { force: true })
    throw error
  }
}
