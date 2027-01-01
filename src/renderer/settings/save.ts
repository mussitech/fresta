import { parseSettings, type Settings } from '../../shared/settings.ts'

/** Saves one change over the settings as they are, keeping only values that are valid. */
export function save(settings: Settings, change: object): void {
  void window.browser.run({
    type: 'save-settings',
    settings: parseSettings({ ...settings, ...change }),
  })
}
