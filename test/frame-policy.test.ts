import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classifyFrame, isCaptchaUrl, normalizeOrigin } from '../src/main/agents/frame-policy.ts'

void test('normalizeOrigin normalizes valid http(s) origins and maps opaque or non-web origins to null', () => {
  assert.equal(normalizeOrigin('https://Example.COM:443/path'), 'https://example.com')
  assert.equal(normalizeOrigin('http://127.0.0.1:4101/widget'), 'http://127.0.0.1:4101')
  for (const opaque of [
    undefined,
    '',
    '://',
    'null',
    'file://',
    'chrome://settings',
    'data:text/html,x',
    'blob:https://a.test/1',
  ]) {
    assert.equal(normalizeOrigin(opaque), 'null', `expected opaque for ${String(opaque)}`)
  }
})

void test('isCaptchaUrl matches every CAPTCHA provider and allows non-CAPTCHA Google/Cloudflare URLs', () => {
  const blocked = [
    'https://www.google.com/recaptcha/api2/anchor?k=123',
    'https://www.google.com//recaptcha/api2/anchor?k=123',
    'https://www.google.com/%2f/recaptcha/api2/anchor?k=123',
    'https://google.com/recaptcha/enterprise/bframe',
    'https://www.recaptcha.net/recaptcha/api2/anchor',
    'https://recaptcha.net/recaptcha',
    'https://hcaptcha.com/1/api.js',
    'https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html',
    'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile',
    'https://dash.cloudflare.com/cdn-cgi/challenge-platform/orchestrate/chl_page/v1',
    'https://dash.cloudflare.com///cdn-cgi//challenge-platform/v1',
    'https://client-api.arkoselabs.com/fc/gc/',
    'https://cdn.funcaptcha.com/fc/assets/',
    'https://static.geetest.com/v4/gt4.js',
    'https://geo.captcha-delivery.com/captcha/',
    'https://abc.captcha.awswaf.com/challenge',
  ]
  for (const url of blocked) {
    assert.equal(isCaptchaUrl(url), true, `expected CAPTCHA: ${url}`)
  }

  const allowed = [
    'https://docs.google.com/document/d/123',
    'https://maps.google.com/maps?q=sao+paulo',
    'https://www.google.com/search?q=recaptcha',
    'https://www.google.com/recaptcha-docs',
    'https://evil-google.com/recaptcha/api2/anchor',
    'https://developers.cloudflare.com/turnstile/',
    'https://example.com/cdn-cgi/challenge-platform/foo',
    'about:blank',
    '',
  ]
  for (const url of allowed) {
    assert.equal(isCaptchaUrl(url), false, `expected non-CAPTCHA: ${url}`)
  }
})

void test('classifyFrame blocks non-web schemes, parent-blocked descendants, and transient CAPTCHA about:blank', () => {
  for (const url of [
    'chrome://settings',
    'chrome-untrusted://media-app',
    'devtools://devtools/bundled/inspector.html',
    'fresta://settings/accounts',
    'file:///etc/passwd',
    'chrome-extension://abcdefghijklmnop/popup.html',
    'view-source:https://example.com',
    'data:text/html,<button>Hi</button>',
    'javascript:void(0)',
    'blob:null/1234',
    'blob:file:///etc/passwd',
    'blob:chrome://settings/1',
  ]) {
    assert.deepEqual(
      classifyFrame({
        url,
        origin: 'null',
        parentOrigin: 'https://app.test',
        parentAllowed: true,
      }),
      { action: 'skip', reason: 'non-web' },
      `expected non-web skip for ${url}`,
    )
  }

  // Web blob URL is allowed when inner URL is http(s)
  assert.deepEqual(
    classifyFrame({
      url: 'blob:https://app.test/abc-123',
      origin: 'https://app.test',
      parentOrigin: 'https://app.test',
      parentAllowed: true,
    }),
    { action: 'allow', display: 'blob:https://app.test', effectiveOrigin: 'https://app.test' },
  )

  // Parent blocked/captcha forces all descendants to skip
  assert.deepEqual(
    classifyFrame({
      url: 'https://child.test/form',
      origin: 'https://child.test',
      parentOrigin: 'https://app.test',
      parentAllowed: false,
    }),
    { action: 'skip', reason: 'parent-blocked' },
  )

  // Transient about:blank before CAPTCHA commits is caught via ownerSrc
  assert.deepEqual(
    classifyFrame({
      url: 'about:blank',
      origin: 'null',
      ownerSrc: 'https://www.google.com/recaptcha/api2/anchor?k=abc',
      parentOrigin: 'https://app.test',
      parentAllowed: true,
    }),
    { action: 'captcha' },
  )

  // Transient about:blank with non-web ownerSrc is skipped
  assert.deepEqual(
    classifyFrame({
      url: 'about:blank',
      origin: 'null',
      ownerSrc: 'data:text/html,<button>Click</button>',
      parentOrigin: 'https://app.test',
      parentAllowed: true,
    }),
    { action: 'skip', reason: 'non-web' },
  )
})

void test('classifyFrame enforces srcdoc, about:blank, and sandboxed http(s) origin rules', () => {
  // Unsandboxed about:srcdoc inherits parentOrigin when CDP reports opaque origin
  assert.deepEqual(
    classifyFrame({
      url: 'about:srcdoc',
      origin: '://',
      ownerSandboxed: false,
      parentOrigin: 'https://app.test',
      parentAllowed: true,
    }),
    { action: 'allow', display: 'about:srcdoc', effectiveOrigin: 'https://app.test' },
  )

  // Sandboxed about:srcdoc without allow-same-origin is rejected
  assert.deepEqual(
    classifyFrame({
      url: 'about:srcdoc',
      origin: 'null',
      ownerSandboxed: true,
      parentOrigin: 'https://app.test',
      parentAllowed: true,
    }),
    { action: 'skip', reason: 'non-web' },
  )

  // Sandboxed about:blank / about:srcdoc is rejected even when CDP transiently reports parent's web origin
  assert.deepEqual(
    classifyFrame({
      url: 'about:blank',
      origin: 'https://app.test',
      ownerSandboxed: true,
      parentOrigin: 'https://app.test',
      parentAllowed: true,
    }),
    { action: 'skip', reason: 'non-web' },
  )
  assert.deepEqual(
    classifyFrame({
      url: 'about:srcdoc',
      origin: 'https://app.test',
      ownerSandboxed: true,
      parentOrigin: 'https://app.test',
      parentAllowed: true,
    }),
    { action: 'skip', reason: 'non-web' },
  )

  // Non-blank about:* ownerSrc and malformed non-empty ownerSrc fail closed
  assert.deepEqual(
    classifyFrame({
      url: 'about:blank',
      origin: 'null',
      ownerSrc: 'about:settings',
      parentOrigin: 'https://app.test',
      parentAllowed: true,
    }),
    { action: 'skip', reason: 'non-web' },
  )
  assert.deepEqual(
    classifyFrame({
      url: 'about:blank',
      origin: 'null',
      ownerSrc: 'not-a-valid-url',
      parentOrigin: 'https://app.test',
      parentAllowed: true,
    }),
    { action: 'skip', reason: 'non-web' },
  )

  // Unsandboxed about:blank inherits parentOrigin; top-level blank without web origin is skipped
  assert.deepEqual(
    classifyFrame({
      url: 'about:blank',
      origin: '',
      ownerSandboxed: false,
      parentOrigin: 'https://app.test',
      parentAllowed: true,
    }),
    { action: 'allow', display: 'about:blank', effectiveOrigin: 'https://app.test' },
  )
  assert.deepEqual(classifyFrame({ url: 'about:blank', origin: '://' }), {
    action: 'skip',
    reason: 'non-web',
  })

  // Sandboxed http(s) without allow-same-origin is readable/clickable with effectiveOrigin 'null'
  assert.deepEqual(
    classifyFrame({
      url: 'https://widget.example.test/embed',
      origin: 'null',
      ownerSandboxed: true,
      parentOrigin: 'https://app.test',
      parentAllowed: true,
    }),
    {
      action: 'allow',
      display: 'sandboxed https://widget.example.test',
      effectiveOrigin: 'null',
    },
  )
})

void test('classifyFrame ad filtering respects adBlockEnabled, isSameSite, isLocalHost, and allowlist', () => {
  // Third-party ad iframe on a remote site is skipped when adBlock is enabled
  assert.deepEqual(
    classifyFrame({
      url: 'https://googleads.g.doubleclick.net/pagead/ads',
      origin: 'https://googleads.g.doubleclick.net',
      parentOrigin: 'https://news.example.com',
      parentAllowed: true,
      adBlockEnabled: true,
    }),
    { action: 'skip', reason: 'ad' },
  )

  // Disabled ad blocker allows it
  assert.equal(
    classifyFrame({
      url: 'https://googleads.g.doubleclick.net/pagead/ads',
      origin: 'https://googleads.g.doubleclick.net',
      parentOrigin: 'https://news.example.com',
      parentAllowed: true,
      adBlockEnabled: false,
    }).action,
    'allow',
  )

  // Allowlisted parent site allows it
  assert.equal(
    classifyFrame({
      url: 'https://googleads.g.doubleclick.net/pagead/ads',
      origin: 'https://googleads.g.doubleclick.net',
      parentOrigin: 'https://news.example.com',
      parentAllowed: true,
      adBlockEnabled: true,
      isHostAllowed: (host) => host === 'news.example.com',
    }).action,
    'allow',
  )

  // Same-site first-party embed is never misclassified as an ad
  assert.equal(
    classifyFrame({
      url: 'https://static.doubleclick.net/frame',
      origin: 'https://static.doubleclick.net',
      parentOrigin: 'https://portal.doubleclick.net',
      parentAllowed: true,
      adBlockEnabled: true,
    }).action,
    'allow',
  )

  // Localhost parent never drops embedded iframes as ads
  assert.equal(
    classifyFrame({
      url: 'https://googleads.g.doubleclick.net/pagead/ads',
      origin: 'https://googleads.g.doubleclick.net',
      parentOrigin: 'http://127.0.0.1:4100',
      parentAllowed: true,
      adBlockEnabled: true,
    }).action,
    'allow',
  )
})
