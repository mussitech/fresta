// The random id that the project rules name a profile by, kept inside the profile's own folder:
// a profile's name and id can be used again, and `profiles.json` can be rebuilt.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readSmallFile } from './profile-rules.ts'
import { lstatOrNull, writeFileAtomic } from './profiles.ts'

export const PROFILE_KEY_FILE_NAME = 'rules-key'

const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export type ProfileKey =
  | { readonly kind: 'key'; readonly key: string }
  | { readonly kind: 'none' }
  /** Something is there and it is no key: never written over. */
  | { readonly kind: 'invalid' }
  /** The disk would not say: it may be any key, also another profile's. */
  | { readonly kind: 'unreadable' }

export function readProfileKey(dataDir: string): ProfileKey {
  const path = join(dataDir, PROFILE_KEY_FILE_NAME)
  try {
    if (lstatOrNull(path) === null) return { kind: 'none' }
    const key = readSmallFile(path, 64)
    return key !== null && KEY.test(key) ? { kind: 'key', key } : { kind: 'invalid' }
  } catch {
    return { kind: 'unreadable' }
  }
}

/** Only for a profile that has none. Throws when it cannot be saved. */
export function createProfileKey(dataDir: string): string {
  const key = randomUUID()
  writeFileAtomic(join(dataDir, PROFILE_KEY_FILE_NAME), key)
  return key
}
