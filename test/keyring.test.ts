import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { keyringCipher, type SystemStorage } from '../src/main/vault/keyring-cipher.ts'
import { CannotSaveError, Vault } from '../src/main/vault/vault.ts'

/** Safe storage on Linux: `v11` with the key of an open keyring, else `v10` with the public one. */
function linux() {
  const keyring = { isOpen: false }
  const storage: SystemStorage = {
    isAsyncEncryptionAvailable: () => Promise.resolve(true),
    encryptStringAsync: (text) =>
      Promise.resolve(Buffer.from(`${keyring.isOpen ? 'v11' : 'v10'}${text}`)),
    decryptStringAsync: (data) =>
      data.toString('latin1', 0, 3) === 'v11' && !keyring.isOpen
        ? Promise.reject(new Error('no key'))
        : Promise.resolve({ result: data.subarray(3).toString() }),
  }
  return { keyring, cipher: keyringCipher(storage, 'linux') }
}

const form = {
  origin: 'https://example.com',
  name: 'admin',
  username: 'made-up',
  kind: 'password' as const,
  password: 'made-up-password',
  code: '',
}
const newPath = (): string => join(mkdtempSync(join(tmpdir(), 'fresta-keyring-')), 'accounts')
const markOf = (path: string): string => readFileSync(path).toString('latin1', 0, 3)

/** As a version before this one left it where the keyring did not work. */
async function exposedVault(): Promise<string> {
  const path = newPath()
  const { keyring, cipher } = linux()
  keyring.isOpen = true
  await new Vault(path, cipher).save(form)
  writeFileSync(path, Buffer.concat([Buffer.from('v10'), readFileSync(path).subarray(3)]))
  return path
}

void test('without a keyring nothing is written, and an exposed vault still opens', async () => {
  const path = await exposedVault()
  const before = readFileSync(path)
  const vault = new Vault(path, linux().cipher)
  await vault.ready
  assert.equal(vault.list().length, 1)
  await assert.rejects(vault.save({ ...form, name: 'other' }), CannotSaveError)
  await vault.reseal()
  assert.deepEqual(readFileSync(path), before)
})

void test('an exposed vault is written again with the keyring, and survives a failed write', async () => {
  const path = await exposedVault()
  const before = readFileSync(path)
  const { keyring, cipher } = linux()
  keyring.isOpen = true
  const vault = new Vault(path, cipher)
  // The new file cannot be made.
  mkdirSync(`${path}.tmp`)
  await vault.reseal()
  assert.deepEqual(readFileSync(path), before)
  rmdirSync(`${path}.tmp`)
  await vault.reseal()
  assert.equal(markOf(path), 'v11')
  const again = new Vault(path, cipher)
  await again.ready
  assert.equal(again.reveal(again.list()[0]?.id ?? '').password, form.password)
})

void test('a vault that the closed keyring holds is said to be so, and is left alone', async () => {
  const path = newPath()
  const { keyring, cipher } = linux()
  keyring.isOpen = true
  await new Vault(path, cipher).save(form)
  const before = readFileSync(path)
  keyring.isOpen = false
  const vault = new Vault(path, cipher)
  await vault.ready
  assert.equal(vault.isKeyringClosed, true)
  await assert.rejects(vault.save(form), CannotSaveError)
  assert.deepEqual(readFileSync(path), before)
})
