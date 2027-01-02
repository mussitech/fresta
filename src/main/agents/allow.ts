import { existsSync } from 'node:fs'
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { renameWhenFree } from '../json-file.ts'
import { texts } from '../language.ts'

/** Replaces the file in one go, so the program never reads half of it. Follows links. */
async function replace(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const file = existsSync(path) ? await realpath(path) : path
  const mode = existsSync(file) ? (await stat(file)).mode : 0o600
  const draft = `${file}.${process.pid}.tmp`
  await writeFile(draft, text, { mode })
  renameWhenFree(draft, file)
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The settings in a JSON file. What cannot be understood is never written over. */
async function readSettings(path: string): Promise<Record<string, unknown>> {
  const text = existsSync(path) ? (await readFile(path, 'utf8')).trim() : ''
  let settings: unknown = {}
  try {
    if (text !== '') settings = JSON.parse(text)
  } catch {
    // It has comments, or is broken.
    settings = null
  }
  if (!isRecord(settings)) throw unknownFormat(path)
  return settings
}

const unknownFormat = (path: string): Error => new Error(texts().connect.unknownFormat(path))

/** Adds an entry to a group of a JSON settings file, or replaces it, and leaves the rest as it is. */
export async function putInJson(
  path: string,
  group: string,
  name: string,
  entry: object,
): Promise<void> {
  const settings = await readSettings(path)
  const entries = settings[group] ?? {}
  if (!isRecord(entries)) throw unknownFormat(path)
  const next = { ...settings, [group]: { ...entries, [name]: entry } }
  await replace(path, `${JSON.stringify(next, null, 2)}\n`)
}

/** Adds a rule to `permissions.allow` of a JSON settings file, and leaves the rest as it is. */
export async function allowInJson(path: string, rule: string): Promise<void> {
  const settings = await readSettings(path)
  const permissions = settings['permissions'] ?? {}
  const allow = isRecord(permissions) ? (permissions['allow'] ?? []) : null
  if (!isRecord(permissions) || !Array.isArray(allow)) throw unknownFormat(path)
  if (allow.includes(rule)) return
  const rules: unknown[] = [...(allow as unknown[]), rule]
  const next = { ...settings, permissions: { ...permissions, allow: rules } }
  await replace(path, `${JSON.stringify(next, null, 2)}\n`)
}

/** Adds a line to a table that is already in a TOML file. */
export async function allowInToml(path: string, table: string, line: string): Promise<void> {
  const lines = (await readFile(path, 'utf8')).split('\n')
  const start = lines.findIndex((text) => text.trim() === `[${table}]`)
  if (start === -1) throw unknownFormat(path)
  const length = lines.slice(start + 1).findIndex((text) => text.trimStart().startsWith('['))
  const end = length === -1 ? lines.length : start + 1 + length
  if (lines.slice(start, end).some((text) => text.trim() === line)) return
  await replace(path, lines.toSpliced(start + 1, 0, line).join('\n'))
}
