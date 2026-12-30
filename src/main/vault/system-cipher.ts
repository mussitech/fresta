import { safeStorage } from 'electron'
import { texts } from '../language.ts'
import type { Cipher } from './vault.ts'

/** The key is kept by the system: Keychain, Windows Data Protection or the Linux keyring. */
export const systemCipher: Cipher = {
  problem: async () => {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) {
      return texts().vault.noSafePlace
    }
    const plain =
      process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'
    return plain ? texts().vault.noKeyring : null
  },
  encrypt: (text) => safeStorage.encryptStringAsync(text),
  decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
}
