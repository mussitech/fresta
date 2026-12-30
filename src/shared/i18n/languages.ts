import { en, type Texts } from './en.ts'
import { es } from './es.ts'
import { pt } from './pt.ts'

/** To add a language: a file like `es.ts`, and a line here. */
export const LANGUAGES = {
  en: { name: 'English', texts: en },
  pt: { name: 'Português', texts: pt },
  es: { name: 'Español', texts: es },
} as const satisfies Record<string, { name: string; texts: Texts }>

export type Language = keyof typeof LANGUAGES

export const isLanguage = (value: unknown): value is Language =>
  typeof value === 'string' && Object.hasOwn(LANGUAGES, value)

/** The first of the languages a person reads, such as "pt-BR", that the browser speaks. */
export const languageFrom = (preferred: readonly string[]): Language =>
  preferred.map((tag) => tag.toLowerCase().split(/[-_]/)[0]).find(isLanguage) ?? 'en'
