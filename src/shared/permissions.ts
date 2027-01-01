import { en, type Texts } from './i18n/en.ts'

/** What a site has to ask the person for. */
export type Permission = keyof Texts['permission']['uses']
/** What an answer can be kept about; `files` are the ones that agents send to the site. */
export type RuleSubject = keyof Texts['permission']['names']

export interface PermissionPrompt {
  id: number
  origin: string
  /** Several when a site asks for them together, as the camera and the microphone of a call. */
  permissions: Permission[]
  /** The kind of address that opens it, such as "zoommtg:"; empty unless it is another app. */
  app: string
  /** Whether the answer can be kept: nothing of a private tab is. */
  canKeep: boolean
  /** Whether an answer can be taken back later: a No is kept also where no yes is. */
  canChange: boolean
  /** Owning agent ID when the requesting page belongs to an agent tab. */
  agentId?: string
  /** Owning agent display name when the requesting page belongs to an agent tab. */
  agentName?: string
}

/** A screen or a window, with a small picture of it as a data URL. */
export interface ShareSource {
  id: string
  name: string
  picture: string
}
/** What the person lets a site see; `system` asks the system first. */
export type ShareChoice =
  | { type: 'system' }
  | { type: 'tab'; tab: number }
  | ({ type: 'source' } & Omit<ShareSource, 'picture'>)

/** Asked every time, with what to show: no answer to this is kept. */
export const isShare = (permissions: readonly RuleSubject[]): boolean =>
  permissions.includes('display-capture')

/** `always` is kept; the others last until the browser closes. */
export type PermissionAnswer = 'no' | 'now' | 'always'

/** What the person answered, to look at and take back. */
export interface SiteRule {
  origin: string
  permission: RuleSubject
  app: string
  answer: PermissionAnswer
}

const ALLOW = new Set([
  'fullscreen',
  'pointerLock',
  'clipboard-sanitized-write',
  'background-sync',
  'persistent-storage',
  'screen-wake-lock',
  'mediaKeySystem',
  // Embedded sign-ins need these; Electron does not block third-party cookies anyway.
  'storage-access',
  'top-level-storage-access',
])

/** Whether the person is asked, in words that every language has. */
export const isPermission = (name: string): name is Permission =>
  Object.hasOwn(en.permission.uses, name)
export const isRuleSubject = (name: string): name is RuleSubject =>
  Object.hasOwn(en.permission.names, name)

const MEDIA: Permission[] = ['camera', 'microphone']
const MEDIA_TYPES = { video: 'camera', audio: 'microphone' } as const

/** What to ask for. Routine permissions never interrupt; what is not known is refused quietly. */
export function askedBy(
  name: string,
  media: readonly (string | undefined)[] = [],
): Permission[] | 'allow' | 'block' {
  if (name === 'media') {
    const asked = MEDIA.filter((one) =>
      media.some((type) => (type === 'video' || type === 'audio') && MEDIA_TYPES[type] === one),
    )
    return asked.length > 0 ? asked : MEDIA
  }
  if (ALLOW.has(name)) return 'allow'
  return isPermission(name) ? [name] : 'block'
}

/** With `origin`, the site is named: for where its page is not in front of the person. */
export function questionOf(
  permissions: Permission[],
  { permission: words }: Texts,
  origin?: string,
): string {
  const [first] = permissions
  if (!first) return ''
  const what = permissions.length > 1 ? words.call : words.uses[first]
  return origin === undefined ? words.question(what) : words.questionFrom(siteLabel(origin), what)
}

/** The host of an address; what is not one stays as it is. */
export function hostOf(origin: string): string {
  return URL.canParse(origin) ? new URL(origin).host : origin
}

/** The host, or the whole address when it is not https: that is another site of the same host. */
export const siteNameOf = (origin: string): string =>
  origin.startsWith('https://') ? hostOf(origin) : origin

const LONGEST_SITE = 40

/**
 * The host, as a question names it. A long one loses its start and never its end, which says whose
 * it is.
 */
export function siteLabel(origin: string): string {
  const host = hostOf(origin) || origin
  return host.length > LONGEST_SITE ? `…${host.slice(1 - LONGEST_SITE)}` : host
}
