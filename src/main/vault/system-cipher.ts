import { safeStorage } from 'electron'
import type { Cipher } from './vault.ts'

/** The key is kept by the system: Keychain, Windows Data Protection or the Linux keyring. */
export const systemCipher: Cipher = {
  problem: async () => {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) {
      return 'This computer has no safe place for passwords.'
    }
    const plain =
      process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'
    return plain ? 'Install a keyring (GNOME Keyring or KWallet) to keep passwords safely.' : null
  },
  encrypt: (text) => safeStorage.encryptStringAsync(text),
  decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
}
