import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CertificateAllowlist } from '../src/main/certificates.ts'
import type { AgentPermission } from '../src/shared/logins.ts'
import { siteDecisions } from '../src/shared/site-decisions.ts'

const SITE = 'https://meet.example.com'

const permission = (origin: string, action: AgentPermission['action']): AgentPermission => ({
  id: `${origin} ${action}`,
  origin,
  action,
  agent: null,
  account: null,
  at: null,
})

test('everything decided about a site is one group, agents once', () => {
  const decisions = siteDecisions({
    rules: [{ origin: SITE, permission: 'camera', app: '', answer: 'always' }],
    adBlockAllow: ['meet.example.com', 'news.example.com'],
    certificates: [SITE],
    agentPermissions: [permission(SITE, 'sign-in'), permission(SITE, 'upload')],
  })
  assert.deepEqual(
    decisions.map(({ kind, origin }) => [origin, kind]),
    [
      [SITE, 'permission'],
      [SITE, 'ads'],
      [SITE, 'certificate'],
      [SITE, 'agents'],
      ['https://news.example.com', 'ads'],
    ],
  )
  assert.equal(new Set(decisions.map(({ id }) => id)).size, decisions.length)
})

test('certificate exceptions are listed without private sessions and taken back by origin', () => {
  let changes = 0
  const allowlist = new CertificateAllowlist(() => changes++)
  const own = { id: 'persist:default' }
  const account = { id: 'persist:account-1' }
  const secret = { id: 'private-1' }
  const other = 'https://other.test'
  const allow = (session: object, origin: string, isPrivate: boolean): void => {
    allowlist.allow(session, origin, 'sha256/AAAA', false, { error: 'e', isPrivate })
  }
  allow(own, SITE, false)
  allow(account, SITE, false)
  allow(own, other, false)
  allow(secret, SITE, true)
  allow(secret, 'https://only-private.test', true)
  assert.deepEqual(allowlist.listed(), [SITE, other])

  // What the profile does not list is not taken back, whatever the screen sends.
  assert.deepEqual(allowlist.revokeListed('https://only-private.test'), [])
  assert.equal(allowlist.hasOrigin(secret, 'https://only-private.test'), true)

  const before = changes
  assert.deepEqual(allowlist.revokeListed(SITE), [own, account])
  assert.ok(changes > before)
  assert.equal(allowlist.isAllowed(own, SITE, 'sha256/AAAA', false), false)
  assert.equal(allowlist.isAllowed(account, SITE, 'sha256/AAAA', false), false)
  assert.equal(allowlist.isAllowed(own, other, 'sha256/AAAA', false), true)
  assert.equal(allowlist.isAllowed(secret, SITE, 'sha256/AAAA', false), true)
  assert.deepEqual(allowlist.listed(), [other])

  allowlist.forgetSession(own)
  assert.deepEqual(allowlist.listed(), [])
  // Another profile has a list of its own.
  assert.deepEqual(new CertificateAllowlist().listed(), [])
})
