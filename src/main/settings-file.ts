import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { parseSettings, type Settings } from '../shared/settings.ts'

export function readSettings(path: string): Settings {
  try {
    return parseSettings(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    // First run, or a damaged file: start from the defaults.
    return parseSettings(null)
  }
}

export function writeSettings(path: string, settings: Settings): void {
  writeFileSync(`${path}.tmp`, JSON.stringify(settings, null, 2))
  renameSync(`${path}.tmp`, path)
}
