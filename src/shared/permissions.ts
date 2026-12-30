import { en, type Texts } from './i18n/en.ts'

/** What a site has to ask the person for. */
export type Permission = keyof Texts['permission']['names']

export interface PermissionPrompt {
  id: number
  origin: string
  /** Several when a site asks for them together, as the camera and the microphone of a call. */
  permissions: Permission[]
  /** The kind of address that opens it, such as "zoommtg:"; empty unless it is another app. */
  app: string
  /** Whether the answer can be kept: nothing of a private tab is. */
  canKeep: boolean
}

/** `always` is kept; the others last until the browser closes. */
export type PermissionAnswer = 'no' | 'now' | 'always'

/** What the person answered, to look at and take back. */
export interface SiteRule {
  origin: string
  permission: Permission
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

export function questionOf(permissions: Permission[], { permission: words }: Texts): string {
  const [first] = permissions
  if (!first) return ''
  return words.question(permissions.length > 1 ? words.call : words.uses[first])
}
