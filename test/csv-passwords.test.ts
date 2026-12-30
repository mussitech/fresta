import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parsePasswordCsv } from '../src/main/vault/csv.ts'
import { Vault, type Cipher } from '../src/main/vault/vault.ts'

const RFC_TOTP_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ' // RFC 6238 test vector, gitleaks:allow
const RFC_OTPAUTH = `otpauth://totp/Portal:ana?secret=${RFC_TOTP_SECRET}&digits=8`

function makeCipher(): { cipher: Cipher; encryptCalls: () => number } {
  let calls = 0
  const cipher: Cipher = {
    problem: () => Promise.resolve(null),
    encrypt: (text) => {
      calls++
      return Promise.resolve(Buffer.from(Buffer.from(text).map((byte) => byte ^ 0x5a)))
    },
    decrypt: (data) => Promise.resolve(Buffer.from(data.map((byte) => byte ^ 0x5a)).toString()),
  }
  return { cipher, encryptCalls: () => calls }
}

void test('parses Chrome, Firefox, 1Password, and Bitwarden CSV exports with RFC 4180 edge cases', () => {
  const chromeCsv = [
    '\uFEFFname,url,username,password,note',
    '"My ""Shop"", Inc.",https://shop.test/login,ana@shop.test,"  p""ass,word  ","line 1',
    'line 2"',
    '',
    '  ',
    'Missing Pass,https://nopass.test,bob@nopass.test,,',
    'Bad Scheme,javascript:alert(1),eve,should-not-leak,',
  ].join('\r\n')

  const chrome = parsePasswordCsv(chromeCsv)
  assert.equal(chrome.hasColumns, true)
  assert.equal(chrome.invalid, 2)
  assert.deepEqual(chrome.rows, [
    {
      name: 'My "Shop", Inc.',
      url: 'https://shop.test/login',
      username: 'ana@shop.test',
      password: '  p"ass,word  ',
      code: '',
    },
  ])
  assert.ok(!JSON.stringify(chrome).includes('should-not-leak'))

  const firefoxCsv = [
    '"url","username","password","httpRealm","formActionOrigin","guid","timeCreated","timeLastUsed","timePasswordChanged"',
    '"https://bank.test","bia@bank.test","fx-pass-1","","https://bank.test","{1}","1","2","3"',
    '"chrome://FirefoxAccounts","sync@example.test","fx-sync-secret","","","","1","2","3"',
  ].join('\n')

  const firefox = parsePasswordCsv(firefoxCsv)
  assert.equal(firefox.hasColumns, true)
  assert.equal(firefox.invalid, 1)
  assert.deepEqual(firefox.rows, [
    {
      name: '',
      url: 'https://bank.test',
      username: 'bia@bank.test',
      password: 'fx-pass-1',
      code: '',
    },
  ])
  assert.ok(!JSON.stringify(firefox).includes('fx-sync-secret'))

  const onePasswordCsv = [
    'Title,Website,Username,Password,OTPAuth',
    `Portal,https://portal.test/auth,ana@portal.test,op-pass-1,"${RFC_OTPAUTH}"`,
  ].join('\n')
  const onePassword = parsePasswordCsv(onePasswordCsv)
  assert.equal(onePassword.hasColumns, true)
  assert.equal(onePassword.invalid, 0)
  assert.equal(onePassword.rows.length, 1)
  assert.equal(onePassword.rows[0]?.code, RFC_OTPAUTH)

  const bitwardenCsv = [
    'folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp',
    `Work,,login,Admin Portal,,,,https://admin.example.test,admin@example.test,bw-pass-1,${RFC_OTPAUTH}`,
    'Work,,note,Secure Note,"some note",,,,,,',
    'Work,,login,Mobile App,,,,android://hash@app.example.test,user,android-secret,',
  ].join('\n')
  const bitwarden = parsePasswordCsv(bitwardenCsv)
  assert.equal(bitwarden.hasColumns, true)
  assert.equal(bitwarden.invalid, 2)
  assert.deepEqual(bitwarden.rows, [
    {
      name: 'Admin Portal',
      url: 'https://admin.example.test',
      username: 'admin@example.test',
      password: 'bw-pass-1',
      code: RFC_OTPAUTH,
    },
  ])
  assert.ok(!JSON.stringify(bitwarden).includes('android-secret'))

  const missingColumns = parsePasswordCsv('name,username,note\nShop,ana,hello\n')
  assert.deepEqual(missingColumns, { rows: [], invalid: 0, hasColumns: false })
})

void test('parsePasswordCsv discards unclosed quotes at EOF and rejects whitespace-only passwords', () => {
  const unclosedCsv = [
    'name,url,username,password,note',
    'Good,https://good.test,ana@good.test," p@ss word ",ok',
    'BlankPass,https://blank.test,carl@blank.test,"   \t  ",ok',
    'Broken,https://broken.test,bob@broken.test,"unclosed-secret',
    'Swallowed,https://swallowed.test,eva@swallowed.test,swallowed-secret,ok',
  ].join('\n')

  const parsed = parsePasswordCsv(unclosedCsv)
  assert.equal(parsed.hasColumns, true)
  assert.equal(parsed.invalid, 2)
  assert.deepEqual(parsed.rows, [
    {
      name: 'Good',
      url: 'https://good.test',
      username: 'ana@good.test',
      password: ' p@ss word ',
      code: '',
    },
  ])
  assert.ok(!JSON.stringify(parsed).includes('unclosed-secret'))
  assert.ok(!JSON.stringify(parsed).includes('swallowed-secret'))
})

void test('Vault.importLogins writes atomically once (0o600), encrypts secrets, deduplicates, and disambiguates', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vault-csv-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  const path = join(dir, 'accounts')
  const { cipher, encryptCalls } = makeCipher()
  const vault = new Vault(path, cipher)

  await vault.save({
    origin: 'https://shop.test',
    name: 'Admin',
    username: 'ana@shop.test',
    kind: 'password',
    password: 'existing-secret-password',
    code: '',
  })
  await vault.saveSite({
    origin: 'https://shop.test',
    group: '',
    env: '',
    domains: ['auth.shop.test'],
  })
  const writesBefore = encryptCalls()

  const secretA = '  spaced-secret-A  '
  const secretB = 'secret-with-bad-totp-B'
  const secretBadUrl = 'never-leak-bad-url-secret'

  const result = await vault.importLogins([
    // Exact duplicate on the same site (via associated domain) -> skipped.
    {
      name: 'Admin Copy',
      url: 'https://auth.shop.test/login',
      username: 'ana@shop.test',
      password: 'existing-secret-password',
      code: '',
    },
    // Same site, case-insensitive colliding nickname, different password -> disambiguated to "admin 2".
    {
      name: 'admin',
      url: 'https://shop.test/signin',
      username: 'bia@shop.test',
      password: secretA,
      code: RFC_OTPAUTH,
    },
    // Exact duplicate of the row just added in the same batch -> skipped.
    {
      name: 'admin',
      url: 'https://shop.test/signin',
      username: 'bia@shop.test',
      password: secretA,
      code: RFC_OTPAUTH,
    },
    // Third account on same site colliding with "admin" -> disambiguated to "admin 3"; bad TOTP ignored, password kept.
    {
      name: 'admin',
      url: 'https://shop.test',
      username: 'carlos@shop.test',
      password: secretB,
      code: 'not-a-valid-totp',
    },
    // Empty name derives nickname via nicknameOf (no email); empty name+username falls back to hostname.
    {
      name: '',
      url: 'https://portal.test/login',
      username: 'dana@portal.test',
      password: ' p@ss word ',
      code: '',
    },
    {
      name: '',
      url: 'https://router.test',
      username: '',
      password: 'router-secret-1',
      code: '',
    },
    // Invalid URL, empty password, and whitespace-only password -> failed.
    {
      name: 'Firefox Sync',
      url: 'chrome://FirefoxAccounts',
      username: 'sync',
      password: secretBadUrl,
      code: '',
    },
    {
      name: 'Empty Pass',
      url: 'https://empty.test',
      username: 'user',
      password: '',
      code: '',
    },
    {
      name: 'Whitespace Pass',
      url: 'https://spaces.test',
      username: 'user',
      password: '   \t ',
      code: '',
    },
  ])

  assert.deepEqual(result, { added: 4, skipped: 2, failed: 3 })
  assert.equal(encryptCalls() - writesBefore, 1, 'must persist entire batch in one atomic write')
  if (process.platform !== 'win32') {
    assert.equal(statSync(path).mode & 0o777, 0o600)
  }

  // Raw file bytes and serialized result/list must contain ZERO plaintext passwords or TOTP secrets.
  const rawDisk = readFileSync(path)
  const serializedResult = JSON.stringify(result)
  const serializedList = JSON.stringify(vault.list())
  for (const secret of [
    'existing-secret-password',
    secretA,
    secretB,
    ' p@ss word ',
    'router-secret-1',
    secretBadUrl,
    RFC_TOTP_SECRET,
  ]) {
    assert.ok(!rawDisk.includes(secret), 'vault file on disk must never contain plaintext secrets')
    assert.ok(!serializedResult.includes(secret), 'import result must never contain secrets')
    assert.ok(!serializedList.includes(secret), 'vault.list() must never contain secrets')
  }

  // Re-open from disk to confirm durability, nicknames, verbatim passwords, and TOTP handling.
  const reopened = new Vault(path, cipher)
  await reopened.ready
  const shopLogins = reopened.list('https://shop.test')
  assert.deepEqual(
    shopLogins.map(({ name, username, hasCode }) => ({ name, username, hasCode })),
    [
      { name: 'Admin', username: 'ana@shop.test', hasCode: false },
      { name: 'admin 2', username: 'bia@shop.test', hasCode: true },
      { name: 'admin 3', username: 'carlos@shop.test', hasCode: false },
    ],
  )
  const bia = shopLogins.find((login) => login.username === 'bia@shop.test')
  assert.ok(bia)
  assert.equal(reopened.reveal(bia.id).password, secretA)
  assert.equal(reopened.reveal(bia.id).code?.at(59_000), '94287082')

  const portalLogin = reopened.list('https://portal.test')[0]
  assert.ok(portalLogin)
  assert.equal(portalLogin.name, 'dana')
  assert.ok(!portalLogin.name.includes('@'))
  assert.equal(reopened.reveal(portalLogin.id).password, ' p@ss word ')
  assert.equal(reopened.list('https://router.test')[0]?.name, 'router.test')

  // Locked cipher rejects cleanly without leaking secrets or touching the existing vault file.
  const lockedPath = join(dir, 'locked')
  const validBlob = await cipher.encrypt(JSON.stringify({ version: 1, logins: [], sites: [] }))
  writeFileSync(lockedPath, validBlob)
  const lockedVault = new Vault(lockedPath, {
    ...cipher,
    problem: () => Promise.resolve('Keyring locked'),
  })
  await assert.rejects(
    lockedVault.importLogins([
      {
        name: 'Test',
        url: 'https://locked.test',
        username: 'u',
        password: 'super-secret-locked-pw',
        code: '',
      },
    ]),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.equal(error.message, 'Keyring locked')
      assert.ok(!error.message.includes('super-secret-locked-pw'))
      return true
    },
  )
  assert.deepEqual(readFileSync(lockedPath), validBlob)
})
