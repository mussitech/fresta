import { texts } from '../language.ts'
import { parseContents, without } from './contents.ts'
import { CannotSaveError, type Cipher } from './vault.ts'

/** What of `safeStorage` is used: apart from Electron, so that a test can run it. */
export interface SystemStorage {
  isAsyncEncryptionAvailable: () => Promise<boolean>
  encryptStringAsync: (text: string) => Promise<Buffer>
  decryptStringAsync: (data: Buffer) => Promise<{ result: string }>
}

/**
 * The key is kept by the system: Keychain, Windows Data Protection or the Linux keyring. Where Linux
 * gives none, Chromium says nothing and uses a fixed key that is public, marked `v10`: nothing is
 * ever written with it. Only the mark tells: the name of the desktop says nothing of the keyring.
 * macOS marks its own files `v10` too, with a key of the Keychain.
 */
export function keyringCipher(storage: SystemStorage, platform: NodeJS.Platform): Cipher {
  const isLinux = platform === 'linux'
  const isFixedKey = (data: Buffer): boolean => isLinux && data.toString('latin1', 0, 3) === 'v10'
  /** What the last try found, for those that must not ask the system again. */
  let known: string | null = null
  const encrypt = async (text: string): Promise<Buffer> => {
    const data = await storage.encryptStringAsync(text)
    known = isFixedKey(data) ? texts().vault.noKeyring : null
    if (known !== null) throw new CannotSaveError(known)
    return data
  }
  return {
    problem: async () => {
      if (!(await storage.isAsyncEncryptionAvailable())) {
        known = texts().vault.noSafePlace
        return known
      }
      known = null
      if (!isLinux) return null
      try {
        await encrypt('probe')
        return null
      } catch (error) {
        if (error instanceof CannotSaveError) return error.message
        throw error
      }
    },
    knownProblem: () => known,
    // The one write with the public key: what it writes is read from the file itself.
    takeOut: async (data, removal) => {
      if (!isFixedKey(data)) throw new CannotSaveError(texts().vault.noKeyring)
      const { result } = await storage.decryptStringAsync(data)
      return storage.encryptStringAsync(JSON.stringify(without(parseContents(result), removal)))
    },
    encrypt,
    decrypt: async (data) => (await storage.decryptStringAsync(data)).result,
    isExposed: isFixedKey,
    needsKeyring: (data) => isLinux && !isFixedKey(data),
  }
}
