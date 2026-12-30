import { en, type Texts } from './i18n/en.ts'

export type PermissionPolicy = 'allow' | 'ask' | 'block'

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
const isAsked = (permission: string): permission is keyof Texts['permission']['kinds'] =>
  Object.hasOwn(en.permission.kinds, permission)

/** Routine permissions never interrupt; sensitive ones ask; the rest is blocked quietly. */
export function policyFor(permission: string): PermissionPolicy {
  if (ALLOW.has(permission)) return 'allow'
  return isAsked(permission) ? 'ask' : 'block'
}

export const describePermission = (permission: string, { permission: words }: Texts): string =>
  isAsked(permission) ? words.kinds[permission] : permission
