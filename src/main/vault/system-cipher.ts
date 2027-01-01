import { safeStorage } from 'electron'
import { keyringCipher } from './keyring-cipher.ts'

export const systemCipher = keyringCipher(safeStorage, process.platform)
