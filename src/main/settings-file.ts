import { parseSettings, type Settings } from '../shared/settings.ts'
import { readJson, writeJson } from './json-file.ts'

export const readSettings = (path: string): Settings => parseSettings(readJson(path))

export const writeSettings = (path: string, settings: Settings): void => {
  writeJson(path, settings)
}
