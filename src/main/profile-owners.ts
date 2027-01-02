// Whose a key of the project rules is, among the profiles there are today.
import { accessSync, constants } from 'node:fs'
import type { ProjectError } from '../shared/project-rules.ts'
import { codeOf } from './error-code.ts'
import { createProfileKey, readProfileKey, type ProfileKey } from './profile-key.ts'
import type { OwnerOf } from './project-view.ts'

export interface ProfileFolders {
  /** The ids of the profiles there are. */
  readonly profiles: () => readonly string[]
  /** Throws for a profile whose folder cannot be used. */
  readonly dataDirOf: (id: string) => string
  readonly isDeleting: (id: string) => boolean
}

interface Keys {
  /** Which profile keeps each key; null for a key that more than one keeps. */
  readonly byKey: ReadonlyMap<string, string | null>
  /** A key could not be read, so any key may be kept twice: none of them is a profile's. */
  readonly unsure: boolean
}

export class ProfileOwners {
  readonly #folders: ProfileFolders

  constructor(folders: ProfileFolders) {
    this.#folders = folders
  }

  keyOf(id: string): ProfileKey {
    try {
      return readProfileKey(this.#folders.dataDirOf(id))
    } catch {
      return { kind: 'unreadable' }
    }
  }

  /** Reads every key once, and answers for as many of them as are asked. */
  reader(): OwnerOf {
    const { byKey, unsure } = this.#keys()
    return (key) => {
      const profile = key === null ? null : (byKey.get(key) ?? null)
      if (profile === null) {
        return unsure && key !== null
          ? { state: 'profile-unavailable', profile }
          : { state: 'profile-gone', profile }
      }
      const state = !unsure && this.#usable(profile) ? 'ok' : 'profile-unavailable'
      return { state, profile }
    }
  }

  /** Whether another profile, such as a copy of this one, keeps the key too. */
  isShared(id: string, key: string): boolean {
    return this.#folders.profiles().some((other) => {
      const kept = other === id ? null : this.keyOf(other)
      return kept?.kind === 'key' && kept.key === key
    })
  }

  isUsable(id: string): boolean {
    return this.#folders.profiles().includes(id) && this.#usable(id)
  }

  /** The key to store for a profile, made the first time. */
  keyFor(id: string): { key: string } | { error: ProjectError } {
    if (!this.#folders.profiles().includes(id)) return { error: 'unknown-profile' }
    if (!this.#usable(id)) return { error: 'profile-unavailable' }
    const read = this.keyOf(id)
    const { byKey, unsure } = this.#keys()
    if (unsure || read.kind === 'invalid' || read.kind === 'unreadable') {
      return { error: 'profile-unavailable' }
    }
    if (read.kind === 'key') {
      return byKey.get(read.key) === id ? { key: read.key } : { error: 'profile-unavailable' }
    }
    try {
      return { key: createProfileKey(this.#folders.dataDirOf(id)) }
    } catch (error: unknown) {
      console.error('Could not save the key of a profile:', codeOf(error))
      return { error: 'not-saved' }
    }
  }

  #keys(): Keys {
    const byKey = new Map<string, string | null>()
    let unsure = false
    for (const id of this.#folders.profiles()) {
      const read = this.keyOf(id)
      if (read.kind === 'unreadable') unsure = true
      if (read.kind === 'key') byKey.set(read.key, byKey.has(read.key) ? null : id)
    }
    return { byKey, unsure }
  }

  #usable(id: string): boolean {
    if (this.#folders.isDeleting(id)) return false
    try {
      accessSync(this.#folders.dataDirOf(id), constants.R_OK | constants.W_OK | constants.X_OK)
      return true
    } catch {
      return false
    }
  }
}
