import { createContext, use } from 'react'
import { en, type Texts } from '../shared/i18n/en.ts'

export const TextContext = createContext<Texts>(en)

/** Every text of the interface, in the language of the person. */
export const useText = (): Texts => use(TextContext)
