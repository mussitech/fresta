import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CertificateAllowlist } from '../src/main/certificates.ts'
import { watchResponseHeaders } from '../src/main/passkeys.ts'

const SITE = 'https://meet.example.com'

test('certificate exceptions are listed without private sessions and taken back by origin', async () => {
  let changes = 0
  const allowlist = new CertificateAllowlist(() => changes++)
  const own = { id: 'persist:default' }
  const account = { id: 'persist:account-1' }
  const secret = { id: 'private-1' }
  const other = 'https://other.test'
  const allow = (session: object, origin: string, isPrivate: boolean): void => {
    const certificate = {
      subject: 'CN',
      issuer: 'CN',
      validFrom: 0,
      validTo: 0,
      fingerprint: 'sha256/AAAA',
      serialNumber: '1',
    }
    allowlist.allow(session, origin, 'sha256/AAAA', false, { certificate, error: 'e', isPrivate })
  }
  allow(own, SITE, false)
  allow(account, SITE, false)
  allow(own, other, false)
  allow(secret, SITE, true)
  allow(secret, 'https://only-private.test', true)
  assert.deepEqual(allowlist.listed(), [SITE, other])

  // What the profile does not list is not taken back, whatever the screen sends.
  assert.deepEqual(allowlist.listedWith('https://only-private.test'), [])

  const before = changes
  assert.deepEqual(allowlist.listedWith(SITE), [own, account])
  for (const session of [own, account]) {
    await allowlist.takeBack(session, new Set([SITE]), () => Promise.resolve())
  }
  assert.ok(changes > before)
  assert.equal(allowlist.isAllowed(own, SITE, 'sha256/AAAA', false), false)
  assert.equal(allowlist.isAllowed(account, SITE, 'sha256/AAAA', false), false)
  assert.equal(allowlist.isAllowed(own, other, 'sha256/AAAA', false), true)
  assert.equal(allowlist.isAllowed(secret, SITE, 'sha256/AAAA', false), true)
  assert.deepEqual(allowlist.listed(), [other])

  allowlist.forgetSession(own)
  assert.deepEqual(allowlist.listed(), [])
})

// An agent is kept off a site by `hasOrigin`, and a connection already open asks for no certificate.
test('a site stays closed to agents until the connections of its exception are gone', async () => {
  const allowlist = new CertificateAllowlist()
  const own = {}
  allowlist.allow(own, SITE, 'sha256/AAAA', false)
  const closing = Promise.withResolvers<undefined>()
  const taking = allowlist.takeBack(own, new Set([SITE]), () => closing.promise)
  assert.equal(allowlist.isAllowed(own, SITE, 'sha256/AAAA', false), false)
  assert.equal(allowlist.hasOrigin(own, SITE), true)
  closing.resolve(undefined)
  await taking
  assert.equal(allowlist.hasOrigin(own, SITE), false)

  // What could not be closed is still listed and kept off, until a later try succeeds.
  const certificate = {
    subject: 'CN',
    issuer: 'CN',
    validFrom: 0,
    validTo: 0,
    fingerprint: 'sha256/AAAA',
    serialNumber: '1',
  }
  allowlist.allow(own, SITE, 'sha256/AAAA', false, { certificate, error: 'e', isPrivate: false })
  await assert.rejects(allowlist.takeBack(own, new Set([SITE]), () => Promise.reject(new Error())))
  assert.equal(allowlist.hasOrigin(own, SITE), true)
  assert.deepEqual(allowlist.listed(), [SITE])
  // Clear data takes it back too, by this.
  assert.deepEqual([...allowlist.originsOf(own)], [SITE])
  await allowlist.takeBack(own, new Set([SITE]), () => Promise.resolve())
  assert.equal(allowlist.hasOrigin(own, SITE), false)
  assert.deepEqual(allowlist.listed(), [])
})

test('headers of a response with nothing to change are left as they came', () => {
  const answers: object[] = []
  watchResponseHeaders(
    {
      webRequest: {
        onHeadersReceived: (_, listener) => {
          const responseHeaders = { 'content-disposition': ['attachment'] }
          const url = 'https://site.test/file'
          listener({ url, resourceType: 'xhr', responseHeaders }, (answer) => answers.push(answer))
        },
      },
    },
    () => false,
  )
  assert.deepEqual(answers, [{}])
})
