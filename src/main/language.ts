import type { Texts } from '../shared/i18n/en.ts'
import { LANGUAGES, type Language } from '../shared/i18n/languages.ts'

export type LanguageSource = () => Language

const DEFAULT_LANGUAGE: Language = 'en'
let currentSource: LanguageSource | null = null

/**
 * Binds the process-wide UI language reader to `AppContext`'s global settings.
 * Returns an idempotent teardown that unbinds only if this source is still active.
 */
export function bindLanguageSource(source: LanguageSource): () => void {
  currentSource = source
  return () => {
    if (currentSource === source) currentSource = null
  }
}

export const language = (): Language => (currentSource ? currentSource() : DEFAULT_LANGUAGE)

/** What the person reads, in the language chosen now: ask for it each time, never keep it. */
export const texts = (): Texts => LANGUAGES[language()].texts
