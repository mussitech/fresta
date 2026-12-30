/** How a site lets this account in. */
export type LoginKind = 'password' | 'email'

/** What may be known about an account. The password and the 2FA key never leave the vault. */
export interface LoginInfo {
  id: string
  origin: string
  /** A nickname, such as "admin": the only name agents get. */
  name: string
  username: string
  kind: LoginKind
  hasCode: boolean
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
export type AgentPrompt = AskedLogin &
  (
    | { kind: 'use'; agent: string; folder: string; name: string; env: string }
    | { kind: 'files'; agent: string; paths: string[] }
    | { kind: 'add'; agent: string; name: string; username: string }
  )
/** What the browser offers after the person signed in by hand. */
export type SavePrompt = AskedLogin &
  (
    | { kind: 'save'; username: string; hasPassword: boolean; suggestion: string }
    | { kind: 'update'; username: string; name: string }
  )
export type LoginPrompt = AgentPrompt | SavePrompt

export const isAgentPrompt = (prompt: LoginPrompt): prompt is AgentPrompt =>
  prompt.kind === 'use' || prompt.kind === 'add' || prompt.kind === 'files'

export type LoginAnswer =
  | { type: 'no' }
  | { type: 'now' }
  | { type: 'always' }
  | { type: 'save'; name: string }
  /** The account an agent asked for. */
  | { type: 'fill'; username: string; password: string }

/** The site an address belongs to; https unless it says otherwise. */
export function siteOf(input: string): string | null {
  const text = input.trim()
  const local = /^(localhost|127\.|\[::1\])/.test(text)
  const url = /^https?:\/\//i.test(text) ? text : `${local ? 'http' : 'https'}://${text}`
  if (text === '' || !URL.canParse(url)) return null
  const { origin, protocol } = new URL(url)
  return protocol === 'http:' || protocol === 'https:' ? origin : null
}
