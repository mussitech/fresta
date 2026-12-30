import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  AD_DOMAINS,
  AD_PATH_PATTERNS,
  AdBlocker,
  decideBeforeRequest,
  isSameSite,
  matchesAdHost,
  SessionAllowlist,
  shouldBlockRequest,
} from '../src/main/ad-block.ts'
import {
  DEFAULT_SETTINGS,
  MAX_AD_BLOCK_ALLOW,
  normalizeAdBlockHost,
  parseAdBlockAllow,
  parseSettings,
  siteHostOf,
} from '../src/shared/settings.ts'

test('matchesAdHost matches exact and nested ad domains, guards TLDs, and excludes login/tag SDKs', () => {
  assert.ok(AD_DOMAINS.size >= 60)
  assert.equal(AD_DOMAINS.has('pagead2.googlesyndication.com'), false)
  for (const host of [
    'doubleclick.net',
    'DOUBLECLICK.NET.',
    'stats.g.doubleclick.net',
    'pagead2.googlesyndication.com',
    'tpc.googlesyndication.com',
    'adservice.google.com',
    'cdn.taboola.com',
    'static.criteo.net',
    'clarity.ms',
  ]) {
    assert.equal(matchesAdHost(host), true, host)
  }
  for (const host of [
    'notdoubleclick.net',
    'googletagmanager.com',
    'www.googletagmanager.com',
    'connect.facebook.net',
    'google.com',
    'mail.google.com',
    'example.com',
    'net',
    'com',
    'localhost',
    '',
    'doubleclick.net:443',
  ]) {
    assert.equal(matchesAdHost(host), false, host)
  }
})

test('isSameSite handles apex, subdomains, common two-part public suffixes, and IPs', () => {
  for (const [a, b] of [
    ['app.hotjar.com', 'app.hotjar.com'],
    ['static.hotjar.com', 'app.hotjar.com'],
    ['HOTJAR.COM.', 'app.hotjar.com'],
    ['cdn.taboola.com', 'www.taboola.com'],
    ['www.criteo.com', 'criteo.com'],
    ['cdn.shop.co.uk', 'www.shop.co.uk'],
    ['api.loja.com.br', 'www.loja.com.br'],
    ['assets.site.com.au', 'site.com.au'],
    ['static.site.co.jp', 'app.site.co.jp'],
    ['cdn.charity.org.uk', 'www.charity.org.uk'],
    ['media.isp.net.au', 'isp.net.au'],
    ['192.0.2.1', '192.0.2.1'],
    ['[2001:db8::1]', '[2001:db8::1]'],
  ] as const) {
    assert.equal(isSameSite(a, b), true, `${a} vs ${b}`)
  }
  for (const [a, b] of [
    ['a.co.uk', 'b.co.uk'],
    ['foo.com.br', 'bar.com.br'],
    ['a.com.au', 'b.com.au'],
    ['a.co.jp', 'b.co.jp'],
    ['a.org.uk', 'b.org.uk'],
    ['a.net.au', 'b.net.au'],
    ['co.uk', 'shop.co.uk'],
    ['com', 'example.com'],
    ['doubleclick.net', 'site.test'],
    ['192.0.2.1', '192.0.2.2'],
    ['[2001:db8::1]', '[2001:db8::2]'],
    ['', 'example.com'],
  ] as const) {
    assert.equal(isSameSite(a, b), false, `${a} vs ${b}`)
  }
  assert.equal(isSameSite(null, 'example.com'), false)
  assert.equal(isSameSite('example.com', 42), false)
})

test('shouldBlockRequest enforces first-party exemption, third-party path rules, local, protocol, and allowlist', () => {
  const empty = new Set<string>()
  const allow = new Set(['site.test'])

  // Third-party ad-domain and third-party ad-bearing pathname blocks
  assert.equal(
    shouldBlockRequest({
      url: 'https://stats.g.doubleclick.net/gampad/ads',
      resourceType: 'script',
      siteHost: 'news.test',
      enabled: true,
      allowlist: empty,
    }),
    true,
  )
  assert.ok(AD_PATH_PATTERNS.includes('/pagead/'))
  assert.equal(
    shouldBlockRequest({
      url: 'https://cdn.other.test/PAGEAD/js/banner.js',
      resourceType: 'script',
      siteHost: 'example.com',
      enabled: true,
      allowlist: empty,
    }),
    true,
  )

  // Percent-encoded and malformed percent-encoded third-party ad paths
  assert.equal(
    shouldBlockRequest({
      url: 'https://cdn.other.test/%70agead/js/banner.js',
      resourceType: 'script',
      siteHost: 'example.com',
      enabled: true,
      allowlist: empty,
    }),
    true,
  )
  assert.equal(
    shouldBlockRequest({
      url: 'https://cdn.other.test/%E0%A4%A/pagead/ad.js',
      resourceType: 'image',
      siteHost: 'example.com',
      enabled: true,
      allowlist: empty,
    }),
    true,
  )

  // First-party vendor apps on AD_DOMAINS must keep working
  for (const [url, siteHost] of [
    ['https://static.hotjar.com/app.js', 'app.hotjar.com'],
    ['https://cdn.taboola.com/portal.js', 'www.taboola.com'],
    ['https://criteo.com/assets/app.js', 'www.criteo.com'],
    ['https://example.com/pagead/js/banner.js', 'example.com'],
  ] as const) {
    assert.equal(
      shouldBlockRequest({
        url,
        resourceType: 'script',
        siteHost,
        enabled: true,
        allowlist: empty,
      }),
      false,
      `${siteHost} -> ${url}`,
    )
  }

  // AD_PATH_PATTERNS never trigger on non-ad resource types or repos/docs paths
  for (const resourceType of ['xhr', 'fetch', 'stylesheet', 'font', 'mainFrame']) {
    assert.equal(
      shouldBlockRequest({
        url: 'https://cdn.other.test/pagead/js/banner.js',
        resourceType,
        siteHost: 'example.com',
        enabled: true,
        allowlist: empty,
      }),
      false,
      resourceType,
    )
  }
  for (const [url, siteHost, resourceType] of [
    ['https://github.com/prebid/Prebid.js', 'github.com', 'xhr'],
    ['https://raw.githubusercontent.com/prebid/Prebid.js/main/logo.png', 'github.com', 'image'],
    ['https://cdn.other.test/article?next=/pagead/&ref=/doubleclick/', 'example.com', 'script'],
    ['https://cdn.other.test/downloads/report.pdf', 'example.com', 'other'],
    ['https://cdn.other.test/threads/123', 'example.com', 'script'],
  ] as const) {
    assert.equal(
      shouldBlockRequest({
        url,
        resourceType,
        siteHost,
        enabled: true,
        allowlist: empty,
      }),
      false,
      url,
    )
  }

  // mainFrame is always exempt
  assert.equal(
    shouldBlockRequest({
      url: 'https://doubleclick.net/landing',
      resourceType: 'mainFrame',
      siteHost: 'doubleclick.net',
      enabled: true,
      allowlist: empty,
    }),
    false,
  )

  // Local targets and local siteHosts are exempt
  for (const localTarget of [
    'http://localhost:3000/pagead/ad.js',
    'http://app.localhost:3000/adserver/ad.js',
    'http://127.0.0.1:8080/pagead/ad.js',
    'http://[::1]:8080/doubleclick/ad.js',
  ]) {
    assert.equal(
      shouldBlockRequest({
        url: localTarget,
        resourceType: 'script',
        siteHost: 'site.test',
        enabled: true,
        allowlist: empty,
      }),
      false,
      localTarget,
    )
  }
  for (const localSite of ['localhost', 'dev.localhost', '127.0.0.1', '::1', '[::1]']) {
    assert.equal(
      shouldBlockRequest({
        url: 'https://doubleclick.net/ad.js',
        resourceType: 'script',
        siteHost: localSite,
        enabled: true,
        allowlist: empty,
      }),
      false,
      localSite,
    )
  }

  // Non-http(s) protocols are exempt
  for (const nonHttp of [
    'wss://doubleclick.net/socket',
    'ws://doubleclick.net/socket',
    'file:///pagead/ad.js',
    'data:text/javascript,1',
    'about:blank',
    '',
  ]) {
    assert.equal(
      shouldBlockRequest({
        url: nonHttp,
        resourceType: 'other',
        siteHost: 'site.test',
        enabled: true,
        allowlist: empty,
      }),
      false,
      nonHttp,
    )
  }

  // Global disable exempts everything
  assert.equal(
    shouldBlockRequest({
      url: 'https://doubleclick.net/ad.js',
      resourceType: 'script',
      siteHost: 'site.test',
      enabled: false,
      allowlist: empty,
    }),
    false,
  )

  // Allowlist matches exact normalized host only
  assert.equal(
    shouldBlockRequest({
      url: 'https://doubleclick.net/ad.js',
      resourceType: 'script',
      siteHost: 'SITE.TEST.',
      enabled: true,
      allowlist: allow,
    }),
    false,
  )
  assert.equal(
    shouldBlockRequest({
      url: 'https://doubleclick.net/ad.js',
      resourceType: 'script',
      siteHost: 'sub.site.test',
      enabled: true,
      allowlist: allow,
    }),
    true,
  )
})

test('decideBeforeRequest enforces Item 8 bad-cert priority, skips internal probes, and guards late unload attribution', () => {
  const empty = new Set<string>()
  const allow = new Set(['site.test'])

  // Item 8 bad-cert blocking ALWAYS wins over Item 11 (even for ad domains, allowlisted sites, or adBlock off)
  assert.deepEqual(
    decideBeforeRequest({
      url: 'https://doubleclick.net/landing',
      resourceType: 'mainFrame',
      webContentsId: 7,
      topUrl: 'https://site.test/',
      pageUrl: 'https://site.test/',
      isAgentCertBlocked: () => true,
      adBlockEnabled: true,
      adBlockAllowlist: allow,
    }),
    { action: 'block-agent-cert', stageMainFrame: true },
  )
  assert.deepEqual(
    decideBeforeRequest({
      url: 'https://doubleclick.net/ad.js',
      resourceType: 'script',
      webContentsId: 7,
      topUrl: 'https://site.test/',
      pageUrl: 'https://site.test/',
      isAgentCertBlocked: () => true,
      adBlockEnabled: true,
      adBlockAllowlist: allow,
    }),
    { action: 'block-agent-cert', stageMainFrame: false },
  )
  assert.deepEqual(
    decideBeforeRequest({
      url: 'wss://doubleclick.net/socket',
      resourceType: 'webSocket',
      webContentsId: 7,
      topUrl: 'https://site.test/',
      pageUrl: 'https://site.test/',
      isAgentCertBlocked: () => true,
      adBlockEnabled: false,
      adBlockAllowlist: empty,
    }),
    { action: 'block-agent-cert', stageMainFrame: false },
  )

  // Internal session probes (e.g. server-time.ts HEAD fetch) with no tab or site are never blocked
  assert.deepEqual(
    decideBeforeRequest({
      url: 'https://doubleclick.net/',
      resourceType: 'other',
      webContentsId: undefined,
      isAgentCertBlocked: () => false,
      adBlockEnabled: true,
      adBlockAllowlist: empty,
    }),
    { action: 'allow' },
  )

  // Matching live page credits the tab counter
  assert.deepEqual(
    decideBeforeRequest({
      url: 'https://doubleclick.net/ad.js',
      resourceType: 'script',
      webContentsId: 12,
      topUrl: 'https://site.test/article',
      pageUrl: 'https://site.test/article',
      isAgentCertBlocked: () => false,
      adBlockEnabled: true,
      adBlockAllowlist: empty,
    }),
    { action: 'block-ad', creditTabId: 12 },
  )

  // Late unload sendBeacon from old.test after new.test commits is still blocked, not miscounted on new.test
  assert.deepEqual(
    decideBeforeRequest({
      url: 'https://doubleclick.net/beacon',
      resourceType: 'ping',
      webContentsId: 12,
      topUrl: undefined,
      pageUrl: 'https://new.test/',
      initiatorOrigin: 'https://old.test',
      isAgentCertBlocked: () => false,
      adBlockEnabled: true,
      adBlockAllowlist: empty,
    }),
    { action: 'block-ad', creditTabId: null },
  )
})

test('SessionAllowlist isolates private sessions, rejects local/invalid hosts, enforces FIFO cap, and cleans up', () => {
  const sessionA = {}
  const sessionB = {}
  const store = new SessionAllowlist(2)

  assert.equal(store.toggle(sessionA, 'localhost'), null)
  assert.equal(store.toggle(sessionA, '127.0.0.1'), null)
  assert.equal(store.toggle(sessionA, 123), null)

  assert.equal(store.toggle(sessionA, 'Site.Test.'), true)
  assert.equal(store.has(sessionA, 'site.test'), true)
  assert.equal(store.has(sessionB, 'site.test'), false)
  assert.equal(store.allowlistOf(sessionA).has('site.test'), true)
  assert.equal(store.allowlistOf(sessionB).has('site.test'), false)

  // FIFO cap evicts oldest entry in sessionA only
  assert.equal(store.toggle(sessionA, 'two.test'), true)
  assert.equal(store.toggle(sessionA, 'three.test'), true)
  assert.equal(store.has(sessionA, 'site.test'), false)
  assert.equal(store.has(sessionA, 'two.test'), true)
  assert.equal(store.has(sessionA, 'three.test'), true)

  // Toggling existing host removes it
  assert.equal(store.toggle(sessionA, 'two.test'), false)
  assert.equal(store.has(sessionA, 'two.test'), false)

  // End of private session forgets all exceptions
  store.forgetSession(sessionA)
  assert.equal(store.has(sessionA, 'three.test'), false)
  assert.equal(store.allowlistOf(sessionA).size, 0)
})

test('AdBlocker tracks counts per tab, throttles notifications, resets, forgets, and ignores record after dispose', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let notifications = 0
  const blocker = new AdBlocker(() => {
    notifications += 1
  })

  assert.equal(blocker.countOf(1), 0)
  assert.equal(blocker.record(1), 1)
  assert.equal(blocker.record(1), 2)
  assert.equal(blocker.record(2), 1)
  assert.equal(blocker.countOf(1), 2)
  assert.equal(blocker.countOf(2), 1)

  // Rapid bursts coalesce into a single notification after 250ms
  t.mock.timers.tick(249)
  assert.equal(notifications, 0)
  t.mock.timers.tick(1)
  assert.equal(notifications, 1)

  // Reset notifies only when clearing a non-zero count
  blocker.reset(99)
  t.mock.timers.tick(250)
  assert.equal(notifications, 1)

  blocker.reset(1)
  assert.equal(blocker.countOf(1), 0)
  assert.equal(blocker.countOf(2), 1)
  t.mock.timers.tick(250)
  assert.equal(notifications, 2)

  // Forget removes tab entry cleanly
  blocker.forget(2)
  assert.equal(blocker.countOf(2), 0)

  // Dispose cancels pending timer, clears counts, and turns later records into no-ops
  blocker.record(3)
  blocker.dispose()
  assert.equal(blocker.record(4), 0)
  assert.equal(blocker.countOf(4), 0)
  t.mock.timers.tick(1000)
  assert.equal(notifications, 2)
})

test('ad-block settings validate runtime types, post-IDNA length, local hosts, FIFO cap, and siteHostOf', () => {
  assert.equal(DEFAULT_SETTINGS.adBlock, true)
  assert.deepEqual(DEFAULT_SETTINGS.adBlockAllow, [])

  assert.equal(normalizeAdBlockHost('  Example.COM. '), 'example.com')
  assert.equal(normalizeAdBlockHost('[::1]'), '[::1]')

  // Post-IDNA expansion exceeding 253 ASCII chars must be rejected even when input <= 253 chars
  const idnLabel = 'あaいbうcえdおeかfきgくhけi'
  const longIdn = `${Array.from({ length: 8 }, () => idnLabel).join('.')}.com`
  assert.ok(longIdn.length <= 253)
  assert.ok(new URL(`https://${longIdn}`).hostname.length > 253)
  assert.equal(normalizeAdBlockHost(longIdn), '')

  for (const invalid of [
    '',
    'example.com:8080',
    'https://example.com',
    'example.com/path',
    'bad host.com',
    '.example.com',
    'example.com..',
    'a..b.com',
    null,
    undefined,
    42,
    {},
  ]) {
    assert.equal(normalizeAdBlockHost(invalid), '', JSON.stringify(invalid))
  }

  assert.deepEqual(
    parseAdBlockAllow([
      'Site.Test',
      'site.test.',
      'localhost',
      'dev.localhost',
      '127.0.0.1',
      '[::1]',
      '',
      42,
      null,
      'other.test',
      'bad:80',
    ]),
    ['site.test', 'other.test'],
  )
  assert.deepEqual(parseAdBlockAllow('not-an-array'), [])

  // FIFO eviction keeps the most recent MAX_AD_BLOCK_ALLOW unique hosts
  const oversized = Array.from({ length: MAX_AD_BLOCK_ALLOW + 50 }, (_, i) => `s${i}.test`)
  const capped = parseAdBlockAllow(oversized)
  assert.equal(capped.length, MAX_AD_BLOCK_ALLOW)
  assert.equal(capped[0], 's50.test')
  assert.equal(capped.at(-1), `s${MAX_AD_BLOCK_ALLOW + 49}.test`)

  const fallback = parseSettings({ adBlock: false, adBlockAllow: ['keep.test'] })
  assert.equal(fallback.adBlock, false)
  assert.deepEqual(fallback.adBlockAllow, ['keep.test'])
  assert.deepEqual(parseSettings({ adBlock: 'yes', adBlockAllow: 123 }, fallback), fallback)

  assert.equal(siteHostOf('https://News.Example.COM:8443/a?b=1'), 'news.example.com')
  assert.equal(siteHostOf('http://127.0.0.1:8080/'), '127.0.0.1')
  assert.equal(siteHostOf('http://[::1]:3000/'), '[::1]')
  for (const nonWeb of [
    '',
    'about:blank',
    'fresta://settings/privacy',
    'file:///a',
    'ws://a.test',
  ]) {
    assert.equal(siteHostOf(nonWeb), null, nonWeb)
  }
})
