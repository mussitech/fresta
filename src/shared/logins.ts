import { isLocalHost } from './address.ts'

/** How a site lets this account in. */
export type LoginKind = 'password' | 'email'

/** How long a password stays on screen or on the clipboard, in milliseconds. */
export const SECRET_SHOWN_FOR = 30_000

/** What its owner sees after the system has checked who is asking. */
export interface SeenPassword {
  password: string
  /** A newer one, which the site may have or not. */
  next: string | null
}

/** What may be known about an account without asking its owner. */
export interface LoginInfo {
  id: string
  origin: string
  /** A nickname, such as "admin": the only name agents get. */
  name: string
  username: string
  kind: LoginKind
  hasCode: boolean
  /** An agent created it, with a password that nobody has seen. */
  byAgent: boolean
  /** A new password waits until the site takes it; the old one is still in use. */
  isChanging: boolean
  /** The agents that use it without asking, as "Claude in ~/my-project". */
  allowed: string[]
}

/** The usual environments, in order; any other name works too. */
export const ENVIRONMENTS = ['Dev', 'Staging', 'Production']

/** What all the accounts of a site share. */
export interface SiteInfo {
  origin: string
  /** Such as a client or a product; empty for none. */
  group: string
  env: string
  /** Other origins where the accounts of this site also sign in. */
  domains: string[]
}

export type SiteDetails = Omit<SiteInfo, 'origin'>

export interface LoginForm {
  /** The account being edited: an empty password or key then keeps the saved one. */
  id?: string
  origin: string
  name: string
  username: string
  kind: LoginKind
  password: string
  /** What changes for the whole site along with the account. */
  site?: SiteDetails
  /** The key a site shows when 2FA is set up: base32 or an otpauth:// address. */
  code: string
}

/** The field of a sign-in form that the person is in. */
export type FieldKind = 'username' | 'password' | 'code'
/** The accounts offered next to that field; `chosen` is the one the arrow keys are on, or -1. */
export interface FillOffer {
  kind: FieldKind
  logins: LoginInfo[]
  chosen: number
}
/** What goes into the page once the person chose; empty for what it does not get. */
export interface Fill {
  origin: string
  username: string
  password: string
  code: string
}

interface AskedLogin {
  id: number
  origin: string
}
/** What an agent asks for, and waits for. */
export type AgentPrompt = AskedLogin & { agentId: string; agent: string } & (
    | { kind: 'use'; folder: string; name: string; env: string }
    | { kind: 'files'; paths: string[] }
    | { kind: 'new'; folder: string; name: string; username: string }
    | { kind: 'change'; folder: string; name: string; env: string }
    | { kind: 'add'; name: string; username: string }
  )
/** What the browser offers after the person signed in by hand. */
export type SavePrompt = AskedLogin &
  (
    | { kind: 'save'; username: string; hasPassword: boolean }
    | { kind: 'update'; username: string; name: string }
  )
export type LoginPrompt = AgentPrompt | SavePrompt

export const isAgentPrompt = (prompt: LoginPrompt): prompt is AgentPrompt =>
  prompt.kind !== 'save' && prompt.kind !== 'update'

export type LoginAnswer =
  | { type: 'no' }
  | { type: 'now' }
  | { type: 'always' }
  /** The account just used; without a nickname it gets one from its username. */
  | { type: 'save'; username: string; name: string }
  /** The account an agent asked for. */
  | { type: 'fill'; username: string; password: string }

/** The nickname of an account that was not given one. */
export const nicknameOf = (username: string, origin: string): string =>
  username.trim().replace(/@.*/, '') || new URL(origin).hostname

/** The site an address belongs to; https unless it says otherwise. */
export function siteOf(input: string): string | null {
  const text = input.trim()
  if (text === '') return null
  const hasScheme = /^https?:\/\//i.test(text)
  const candidate = hasScheme ? text : `https://${text}`
  if (!URL.canParse(candidate)) return null
  const parsed = new URL(candidate)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (!hasScheme && isLocalHost(parsed.hostname)) return new URL(`http://${text}`).origin
  return parsed.origin
}
