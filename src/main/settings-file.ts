import { existsSync } from 'node:fs'
import {
  DEFAULT_APP_SETTINGS,
  parseAppSettings,
  parseProfileSettings,
  parseSettings,
  type AppSettings,
  type ProfileSettings,
  type Settings,
} from '../shared/settings.ts'
import { isRecord } from '../shared/is-record.ts'
import { readJson, readJsonIfThere, writeJson } from './json-file.ts'

export const readSettings = (path: string): Settings => parseSettings(readJson(path))

export const writeSettings = (path: string, settings: Settings): void => {
  writeJson(path, settings)
}

export const readProfileSettings = (path: string): ProfileSettings =>
  parseProfileSettings(readJson(path))

/**
 * For what must not be decided on the built-in levels in place of the saved ones: throws when the
 * file is there and cannot be read, or holds no settings.
 */
export function readSavedProfileSettings(path: string): ProfileSettings {
  const saved = readJsonIfThere(path)
  if (saved !== undefined && !isRecord(saved)) throw new Error('The file holds no settings')
  return parseProfileSettings(saved)
}

export const writeProfileSettings = (path: string, settings: ProfileSettings): void => {
  writeJson(path, settings)
}

export interface LoadedAppSettings {
  readonly settings: AppSettings
  readonly migratedFromLegacy: boolean
}

/**
 * Reads global `app.json` (`language` and `updates`).
 * When `app.json` does not exist yet, falls back to reading `language` and `updates`
 * from legacy `settings.json` so v1.0.3 users keep their preferences seamlessly.
 */
export function readAppSettings(appPath: string, legacySettingsPath?: string): LoadedAppSettings {
  if (existsSync(appPath)) {
    return { settings: parseAppSettings(readJson(appPath)), migratedFromLegacy: false }
  }
  if (legacySettingsPath !== undefined && existsSync(legacySettingsPath)) {
    const legacy = readJson(legacySettingsPath)
    if (typeof legacy === 'object' && legacy !== null && !Array.isArray(legacy)) {
      const migratedFromLegacy =
        'language' in legacy ||
        'updates' in legacy ||
        'agentAttention' in legacy ||
        'agentAlertSound' in legacy
      return {
        settings: parseAppSettings(legacy, DEFAULT_APP_SETTINGS),
        migratedFromLegacy,
      }
    }
  }
  return { settings: { ...DEFAULT_APP_SETTINGS }, migratedFromLegacy: false }
}

export const writeAppSettings = (path: string, settings: AppSettings): void => {
  writeJson(path, settings)
}
