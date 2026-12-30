import type { Texts } from '../shared/i18n/en.ts'
import { LANGUAGES, type Language } from '../shared/i18n/languages.ts'

let current: Language = 'en'

export const setLanguage = (language: Language): void => {
  current = language
}
export const language = (): Language => current

/** What the person reads, in the language chosen now: ask for it each time, never keep it. */
export const texts = (): Texts => LANGUAGES[current].texts
