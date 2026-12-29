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

const ASK = new Map([
  ['media', 'use your camera or microphone'],
  ['geolocation', 'know your location'],
  ['notifications', 'show notifications'],
  ['clipboard-read', 'read your clipboard'],
  ['openExternal', 'open another app'],
])

/** Routine permissions never interrupt; sensitive ones ask; the rest is blocked quietly. */
export function policyFor(permission: string): PermissionPolicy {
  if (ALLOW.has(permission)) return 'allow'
  return ASK.has(permission) ? 'ask' : 'block'
}

export function describePermission(permission: string): string {
  return ASK.get(permission) ?? permission
}
