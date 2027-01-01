import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  beganAfter,
  CertificateAllowlist,
  certOriginOf,
  isCertificateErrorCode,
  SiteCertStore,
  toSiteCertificate,
} from '../src/main/certificates.ts'
import {
  brandInitialOf,
  brandNameOf,
  isLocalHost,
  resolveAddress as resolve,
  securityOf,
} from '../src/shared/address.ts'
import {
  accountDisplayOf,
  filterSiteAccounts,
  isRedundantAccountName,
  siteOf,
  type LoginInfo,
  type SiteInfo,
} from '../src/shared/logins.ts'
import { askedBy } from '../src/shared/permissions.ts'
import { DEFAULT_SETTINGS, parseSettings, SEARCH_ENGINES } from '../src/shared/settings.ts'

const resolveAddress = (input: string) => resolve(input, SEARCH_ENGINES.duckduckgo.url)

test('opens hosts over https and local servers over http', () => {
  assert.equal(resolveAddress('github.com'), 'https://github.com/')
  assert.equal(resolveAddress('localhost:3000/a'), 'http://localhost:3000/a')
})

test('never turns typed text into a script or a local file', () => {
  for (const input of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x']) {
    assert.match(resolveAddress(input), /^https:\/\/duckduckgo\.com\/\?q=/)
  }
})

test('searches for anything that is not an address', () => {
  assert.equal(
    resolveAddress('como fazer pão'),
    'https://duckduckgo.com/?q=como%20fazer%20p%C3%A3o',
  )
})

test('sites cannot interrupt with routine permissions, nor get unknown ones', () => {
  assert.equal(askedBy('storage-access'), 'allow')
  assert.equal(askedBy('usb'), 'block')
  assert.equal(askedBy('toString'), 'block')
  assert.deepEqual(askedBy('geolocation'), ['geolocation'])
})

test('the microphone alone never brings the camera', () => {
  assert.deepEqual(askedBy('media', ['audio']), ['microphone'])
  assert.deepEqual(askedBy('media', ['audio', 'video']), ['camera', 'microphone'])
  assert.deepEqual(askedBy('media', ['unknown']), ['camera', 'microphone'])
})

test('damaged settings fall back to the defaults', () => {
  assert.deepEqual(parseSettings({ searchEngine: 'toString', homePage: 1 }), DEFAULT_SETTINGS)
})

test('recognises only loopback hosts as local, including in resolveAddress and siteOf', () => {
  for (const host of [
    'localhost',
    'app.localhost',
    'a.b.localhost.',
    '127.0.0.1',
    '::1',
    '[::1]',
    'LOCALHOST.',
  ]) {
    assert.equal(isLocalHost(host), true, host)
  }
  for (const host of [
    'evil-localhost.com',
    'localhost.evil.com',
    '127.0.0.2',
    '.localhost',
    'localhost..',
    '[localhost]',
    '',
  ]) {
    assert.equal(isLocalHost(host), false, host)
  }
  assert.equal(resolveAddress('app.localhost:3000'), 'http://app.localhost:3000/')
  assert.equal(resolveAddress('[::1]:5173'), 'http://[::1]:5173/')
  assert.equal(resolveAddress('localhost.evil.com'), 'https://localhost.evil.com/')
  assert.equal(siteOf('app.localhost:3000'), 'http://app.localhost:3000')
  assert.equal(siteOf('localhost.evil.com'), 'https://localhost.evil.com')
})

test('marks plain http on remote hosts as insecure, while localhost and internal pages stay neutral', () => {
  assert.equal(securityOf('https://example.com'), 'secure')
  assert.equal(securityOf('http://example.com'), 'insecure')
  assert.equal(securityOf('http://127.0.0.2:8080'), 'insecure')
  for (const url of [
    'http://localhost:3000',
    'http://app.localhost',
    'http://127.0.0.1:8080',
    'http://[::1]:5173',
    'fresta://settings',
    'about:blank',
    '',
  ]) {
    assert.equal(securityOf(url), 'neutral', url)
  }
})

test('certificate exceptions are scoped per session, origin and fingerprint, and never apply to agents', () => {
  const allowlist = new CertificateAllowlist()
  const defaultSession = { id: 'persist:default' }
  const privateSession = { id: 'apart-1' }
  const accountSession = { id: 'persist:account-1' }
  const origin = 'https://self-signed.test'
  const fp = 'sha256/AAAA'

  assert.equal(allowlist.isAllowed(defaultSession, origin, fp, false), false)
  assert.equal(allowlist.hasOrigin(defaultSession, origin), false)

  // Agent tabs can never add or use exceptions.
  assert.equal(allowlist.allow(defaultSession, origin, fp, true), false)
  assert.equal(allowlist.isAllowed(defaultSession, origin, fp, true), false)
  assert.equal(allowlist.hasOrigin(defaultSession, origin), false)

  // Empty or opaque origins and empty fingerprints are rejected.
  assert.equal(allowlist.allow(defaultSession, '', fp, false), false)
  assert.equal(allowlist.allow(defaultSession, 'null', fp, false), false)
  assert.equal(allowlist.allow(defaultSession, origin, '', false), false)

  // Human exception applies across tabs sharing the same session, and stays isolated from others.
  assert.equal(allowlist.allow(defaultSession, origin, fp, false), true)
  assert.equal(allowlist.isAllowed(defaultSession, origin, fp, false), true)
  assert.equal(allowlist.hasOrigin(defaultSession, origin), true)
  assert.equal(allowlist.isAllowed(defaultSession, origin, 'sha256/BBBB', false), false)
  assert.equal(allowlist.isAllowed(defaultSession, 'https://other.test', fp, false), false)
  assert.equal(allowlist.isAllowed(defaultSession, 'http://self-signed.test', fp, false), false)

  // Different sessions (private / account) stay completely isolated.
  assert.equal(allowlist.isAllowed(privateSession, origin, fp, false), false)
  assert.equal(allowlist.hasOrigin(privateSession, origin), false)
  assert.equal(allowlist.allowedInfo(privateSession, origin), null)
  assert.equal(allowlist.isAllowed(accountSession, origin, fp, false), false)
  assert.equal(allowlist.hasOrigin(accountSession, origin), false)
  assert.equal(allowlist.allowedInfo(accountSession, origin), null)

  // Even in the same session where a human bypassed the cert, agent checks are always rejected
  // while hasOrigin remains true so agent tabs block before reusing a hot TLS socket.
  assert.equal(allowlist.hasOrigin(defaultSession, origin), true)
  assert.equal(allowlist.isAllowed(defaultSession, origin, fp, true), false)

  // Forgetting a session erases its exceptions without touching other sessions.
  assert.equal(allowlist.allow(privateSession, origin, fp, false), true)
  allowlist.forgetSession(defaultSession)
  assert.equal(allowlist.isAllowed(defaultSession, origin, fp, false), false)
  assert.equal(allowlist.hasOrigin(defaultSession, origin), false)
  assert.equal(allowlist.isAllowed(privateSession, origin, fp, false), true)
  assert.equal(allowlist.hasOrigin(privateSession, origin), true)

  assert.equal(isCertificateErrorCode(-202), true)
  assert.equal(isCertificateErrorCode(-200), true)
  assert.equal(isCertificateErrorCode(-3), false)
  assert.equal(isCertificateErrorCode(-105), false)
})

test('certificate exceptions share display metadata within a session without PEM data and revoke per origin', () => {
  const allowlist = new CertificateAllowlist()
  const sessionA = { id: 'persist:default' }
  const sessionB = { id: 'apart-2' }
  const raw = {
    subjectName: 'self-signed.test',
    issuerName: 'Self Signed CA',
    validStart: 1_700_000_000,
    validExpiry: 1_800_000_000,
    fingerprint: 'sha256/AAAA',
    serialNumber: '01AB',
    data: '-----BEGIN CERTIFICATE-----\nSECRET\n-----END CERTIFICATE-----',
  }
  const cert = toSiteCertificate(raw)
  assert.deepEqual(cert, {
    subject: 'self-signed.test',
    issuer: 'Self Signed CA',
    validFrom: 1_700_000_000_000,
    validTo: 1_800_000_000_000,
    fingerprint: 'sha256/AAAA',
    serialNumber: '01AB',
  })
  assert.equal('data' in cert, false)

  const originA = 'https://self-signed.test'
  const originB = 'https://other-bad.test'
  assert.equal(allowlist.allowedInfo(sessionA, originA), null)
  assert.equal(
    allowlist.allow(sessionA, originA, cert.fingerprint, false, {
      certificate: cert,
      error: 'net::ERR_CERT_AUTHORITY_INVALID',
    }),
    true,
  )
  assert.equal(allowlist.allow(sessionA, originB, 'sha256/BBBB', false), true)
  assert.equal(allowlist.allow(sessionB, originA, cert.fingerprint, false), true)
  assert.deepEqual([...allowlist.originsOf(sessionA)], [originA, originB])
  assert.deepEqual([...allowlist.originsOf(sessionB)], [originA])
  assert.deepEqual([...allowlist.originsOf({ id: 'empty' })], [])

  // Another tab in sessionA reads the same certificate metadata; sessionB stays isolated.
  assert.deepEqual(allowlist.allowedInfo(sessionA, originA), {
    certificate: cert,
    error: 'net::ERR_CERT_AUTHORITY_INVALID',
  })
  assert.deepEqual(allowlist.allowedInfo(sessionB, originA), {
    certificate: null,
    error: null,
  })

  // Revoking one origin removes only that exception in sessionA without affecting originB or sessionB.
  assert.equal(allowlist.revoke(sessionA, originA), true)
  assert.equal(allowlist.revoke(sessionA, originA), false)
  assert.equal(allowlist.isAllowed(sessionA, originA, cert.fingerprint, false), false)
  assert.equal(allowlist.hasOrigin(sessionA, originA), false)
  assert.equal(allowlist.allowedInfo(sessionA, originA), null)
  assert.equal(allowlist.hasOrigin(sessionA, originB), true)
  assert.equal(allowlist.hasOrigin(sessionB, originA), true)
  assert.deepEqual([...allowlist.originsOf(sessionA)], [originB])

  assert.equal(allowlist.revoke(sessionA, originB), true)
  assert.deepEqual([...allowlist.originsOf(sessionA)], [])
  assert.equal(allowlist.revoke(sessionA, ''), false)
  assert.equal(allowlist.revoke({ id: 'unknown' }, originA), false)
})

test('a page began after an exception was taken back only when both clocks say so', () => {
  const removal = { wall: 1000, mono: 50 }
  assert.equal(beganAfter({ wall: 1001, mono: 51 }, removal), true)
  // The system clock was set back after the page began.
  assert.equal(beganAfter({ wall: 1001, mono: 49 }, removal), false)
  // The computer slept, and only one clock counted it.
  assert.equal(beganAfter({ wall: 999, mono: 51 }, removal), false)
})

test('SiteCertStore isolates sessions, normalizes hostnames and trailing dots, and forgets sessions', () => {
  const store = new SiteCertStore()
  const sessionA = { id: 'a' }
  const sessionB = { id: 'b' }
  const makeCert = (subject: string) => ({
    subject,
    issuer: 'Trusted CA',
    validFrom: 1_700_000_000_000,
    validTo: 1_800_000_000_000,
    fingerprint: `sha256/${subject}`,
    serialNumber: '01',
  })

  // Case-insensitive and single trailing-dot lookup, isolated per session.
  store.record(sessionA, 'Example.COM', makeCert('example.com'))
  assert.deepEqual(store.get(sessionA, 'example.com'), makeCert('example.com'))
  assert.deepEqual(store.get(sessionA, 'EXAMPLE.COM'), makeCert('example.com'))
  assert.deepEqual(store.get(sessionA, 'example.com.'), makeCert('example.com'))
  assert.equal(store.get(sessionB, 'example.com'), null)
  assert.equal(store.get(sessionB, 'example.com.'), null)

  store.record(sessionA, 'trailing.test.', makeCert('trailing.test'))
  assert.deepEqual(store.get(sessionA, 'trailing.test'), makeCert('trailing.test'))
  assert.deepEqual(store.get(sessionA, 'trailing.test.'), makeCert('trailing.test'))

  // Bracketed IPv6 hostnames normalize consistently with unbracketed ones.
  store.record(sessionA, '::1', makeCert('::1'))
  assert.deepEqual(store.get(sessionA, '[::1]'), makeCert('::1'))

  // forgetSession clears only that session.
  store.record(sessionB, 'keep.test', makeCert('keep.test'))
  store.forgetSession(sessionA)
  assert.equal(store.get(sessionA, 'example.com'), null)
  assert.deepEqual(store.get(sessionB, 'keep.test'), makeCert('keep.test'))
})

test('wss URLs normalize to their https origin for certificate allowlist lookups', () => {
  const allowlist = new CertificateAllowlist()
  const own = { id: 'persist:default' }
  const httpsOrigin = certOriginOf('https://badcert.test:8443/page')
  assert.equal(httpsOrigin, 'https://badcert.test:8443')
  assert.equal(certOriginOf('wss://badcert.test:8443/ws'), httpsOrigin)
  assert.equal(certOriginOf('wss://BADCERT.TEST:443/ws'), 'https://badcert.test')
  assert.equal(certOriginOf('wss://[::1]:8443/ws'), 'https://[::1]:8443')
  assert.equal(certOriginOf('about:blank'), '')
  assert.equal(certOriginOf(''), '')

  assert.equal(allowlist.allow(own, httpsOrigin, 'sha256/AAAA', false), true)
  assert.equal(allowlist.hasOrigin(own, certOriginOf('wss://badcert.test:8443/ws')), true)
  assert.equal(allowlist.hasOrigin(own, certOriginOf('ws://badcert.test:8443/ws')), false)
  assert.equal(allowlist.hasOrigin(own, certOriginOf('http://badcert.test:8443/page')), false)
})

test('extracts meaningful brand names and monogram initials without over-stripping short domains', () => {
  const cases: [string, string, string][] = [
    ['accounts.google.com', 'google.com', 'G'],
    ['www.amazon.ae', 'amazon.ae', 'A'],
    ['idmsa.apple.com', 'apple.com', 'A'],
    ['codemagic.io', 'codemagic.io', 'C'],
    ['www.auth.github.com', 'github.com', 'G'],
    ['login.microsoftonline.com', 'microsoftonline.com', 'M'],
    ['signin.aws.amazon.com', 'aws.amazon.com', 'A'],
    ['sso.acme.co.uk', 'acme.co.uk', 'A'],
    ['portal.itau.com.br', 'itau.com.br', 'I'],
    ['secure.chase.com', 'chase.com', 'C'],
    ['account.adobe.com', 'adobe.com', 'A'],
    ['id.atlassian.com', 'atlassian.com', 'A'],
    ['my.1password.com', '1password.com', '1'],
    ['m.facebook.com', 'facebook.com', 'F'],
    ['mail.proton.me', 'proton.me', 'P'],
    ['app.linear.app', 'linear.app', 'L'],
    // Short 2-label domains and 2-level ccTLDs keep their meaningful brand segment.
    ['app.io', 'app.io', 'A'],
    ['id.me', 'id.me', 'I'],
    ['mail.com.br', 'mail.com.br', 'M'],
    ['www.app.io', 'app.io', 'A'],
    // Local hosts, ports, IPs, and non-host labels (e.g. agent names).
    ['localhost:3000', 'localhost', 'L'],
    ['127.0.0.1:8080', '127.0.0.1', '1'],
    ['[::1]:5173', '::1', '1'],
    ['::1', '::1', '1'],
    ['2001:db8::1', '2001:db8::1', '2'],
    ['Claude', 'Claude', 'C'],
    ['', '', ''],
  ]
  for (const [host, expectedBrand, expectedInitial] of cases) {
    assert.equal(brandNameOf(host), expectedBrand, host)
    assert.equal(brandInitialOf(host), expectedInitial, host)
  }
})

test('avoids duplicate host labels in accounts and filters across site and account fields', () => {
  assert.equal(isRedundantAccountName('accounts.google.com', 'accounts.google.com'), true)
  assert.equal(isRedundantAccountName('accounts.google.com 2', 'accounts.google.com'), true)
  assert.equal(isRedundantAccountName('google.com', 'accounts.google.com'), true)
  assert.equal(isRedundantAccountName('www.amazon.ae', 'amazon.ae'), true)
  assert.equal(isRedundantAccountName('', 'example.com'), true)
  assert.equal(isRedundantAccountName('admin', 'localhost:9451'), false)
  assert.equal(isRedundantAccountName('admin 2', 'shop.test'), false)

  assert.deepEqual(
    accountDisplayOf(
      { name: 'accounts.google.com', username: 'user@gmail.com' },
      'accounts.google.com',
    ),
    { primary: 'user@gmail.com', secondary: null },
  )
  assert.deepEqual(
    accountDisplayOf({ name: 'user@gmail.com', username: 'user@gmail.com' }, 'accounts.google.com'),
    { primary: 'user@gmail.com', secondary: null },
  )
  assert.deepEqual(
    accountDisplayOf({ name: 'Work', username: 'work@company.com' }, 'accounts.google.com'),
    { primary: 'Work', secondary: 'work@company.com' },
  )
  assert.deepEqual(accountDisplayOf({ name: 'router', username: '' }, 'localhost:9451'), {
    primary: 'router',
    secondary: '',
  })
  assert.deepEqual(
    accountDisplayOf({ name: 'accounts.google.com', username: '' }, 'accounts.google.com'),
    { primary: '', secondary: null },
  )

  const site: SiteInfo = {
    origin: 'https://accounts.google.com',
    group: 'Personal',
    env: 'Production',
    domains: ['https://mail.google.com'],
  }
  const makeLogin = (id: string, name: string, username: string): LoginInfo => ({
    id,
    origin: site.origin,
    name,
    username,
    kind: 'password',
    hasCode: false,
    byAgent: false,
    isChanging: false,
    isRefused: false,
  })
  const list = [
    makeLogin('1', 'Work', 'alice@work.test'),
    makeLogin('2', 'accounts.google.com', 'bob@gmail.com'),
  ]
  // Site/group/domain match keeps all accounts on that site; account match narrows to matching rows.
  assert.equal(filterSiteAccounts(site, list, 'personal').length, 2)
  assert.equal(filterSiteAccounts(site, list, 'mail.google').length, 2)
  assert.deepEqual(
    filterSiteAccounts(site, list, 'bob@').map((item) => item.id),
    ['2'],
  )
  assert.deepEqual(
    filterSiteAccounts(site, list, 'work').map((item) => item.id),
    ['1'],
  )
  assert.equal(filterSiteAccounts(site, list, 'nomatch').length, 0)
})
