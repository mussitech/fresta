import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  authorizeRouterCall,
  cookieMatchesHostPatterns,
  extractCallerExtensionId,
  extractManifestAccess,
  filterTabsQueryResults,
  isSafeExtensionTabUrl,
  matchesHostPattern,
  redactExtensionEventArgs,
  redactTabDetails,
  resolveInside,
  sanitizePermissionDisplayText,
} from '../src/main/extension-security.ts'
import {
  badgeTextColorFor,
  EXTENSIONS_DISABLED_ERROR,
  EXTENSIONS_ENABLED,
  isExactWebStoreOrigin,
  isExtensionId,
  isExtensionPartition,
  isSafeBadgeColor,
  isSafePngDataUrl,
  parseExtensionId,
  parseExtensionsState,
} from '../src/shared/extensions.ts'
import {
  activeSettingsSection,
  settingsAddress,
  settingsSectionOf,
  visibleSettingsSections,
} from '../src/shared/settings-screens.ts'

const VALID_ID = 'abcdefghijklmnopabcdefghijklmnop'
const UPPER_ID = 'ABCDEFGHIJKLMNOPABCDEFGHIJKLMNOP'

test('parseExtensionId accepts valid 32-char IDs and exact HTTPS Web Store URLs, rejecting lookalikes and invalid inputs', () => {
  assert.equal(isExtensionId(VALID_ID), true)
  assert.equal(isExtensionId('qbcdefghijklmnopabcdefghijklmnop'), false)
  assert.equal(isExtensionId(VALID_ID.slice(0, 31)), false)

  assert.equal(parseExtensionId(VALID_ID), VALID_ID)
  assert.equal(parseExtensionId(`  ${UPPER_ID}  `), VALID_ID)
  assert.equal(
    parseExtensionId(`https://chromewebstore.google.com/detail/sample-extension/${VALID_ID}`),
    VALID_ID,
  )
  assert.equal(parseExtensionId(`https://chromewebstore.google.com/detail/${VALID_ID}`), VALID_ID)
  assert.equal(
    parseExtensionId(
      `https://chromewebstore.google.com/detail/sample-extension/${VALID_ID}/reviews?hl=en`,
    ),
    VALID_ID,
  )
  assert.equal(
    parseExtensionId(`https://chrome.google.com/webstore/detail/sample-extension/${VALID_ID}`),
    VALID_ID,
  )
  assert.equal(parseExtensionId(`https://chrome.google.com/webstore/detail/${VALID_ID}`), VALID_ID)

  for (const invalid of [
    '',
    '   ',
    `https://chromewebstore.google.com.evil.test/detail/sample/${VALID_ID}`,
    `https://evil-chromewebstore.google.com/detail/sample/${VALID_ID}`,
    `http://chromewebstore.google.com/detail/sample/${VALID_ID}`,
    `https://chromewebstore.google.com:8443/detail/sample/${VALID_ID}`,
    `https://user:pass@chromewebstore.google.com/detail/sample/${VALID_ID}`,
    `https://chrome.google.com/other/detail/sample/${VALID_ID}`,
    `https://example.com/detail/sample/${VALID_ID}`,
    `https://chromewebstore.google.com/detail/sample/qbcdefghijklmnopabcdefghijklmnop`,
    `https://chromewebstore.google.com/detail/sample/${VALID_ID.slice(0, 31)}`,
    'not-an-id',
    'qbcdefghijklmnopabcdefghijklmnop',
    `${VALID_ID}a`,
    null,
    undefined,
    42,
    {},
    [],
  ]) {
    assert.equal(parseExtensionId(invalid), null, JSON.stringify(invalid))
  }
})

test('isExactWebStoreOrigin enforces exact HTTPS Chrome Web Store origin without lookalikes or custom ports', () => {
  assert.equal(isExactWebStoreOrigin('https://chromewebstore.google.com'), true)
  assert.equal(isExactWebStoreOrigin('https://chromewebstore.google.com/'), true)
  assert.equal(
    isExactWebStoreOrigin(`https://chromewebstore.google.com/detail/x/${VALID_ID}`),
    true,
  )

  for (const invalid of [
    'http://chromewebstore.google.com',
    'https://chromewebstore.google.com.evil.test/',
    'https://chromewebstore.google.com:8443/',
    'https://user@chromewebstore.google.com/',
    'https://chrome.google.com/webstore/',
    'javascript:alert(1)',
    '',
    null,
    undefined,
    123,
  ]) {
    assert.equal(isExactWebStoreOrigin(invalid), false, JSON.stringify(invalid))
  }
})

test('isExtensionPartition restricts extensions strictly to persist:default and persist:account-* persistent sessions', () => {
  assert.equal(isExtensionPartition('persist:default', true), true)
  assert.equal(isExtensionPartition('persist:account-123', true), true)
  assert.equal(isExtensionPartition('persist:account-a1b2c3d4', true), true)

  for (const [partition, isPersistent] of [
    ['persist:default', false],
    ['persist:account-123', false],
    ['persist:account-', true],
    ['apart-123', false],
    ['apart-123', true],
    ['persist:other', true],
    ['', true],
    ['', false],
  ] as const) {
    assert.equal(
      isExtensionPartition(partition, isPersistent),
      false,
      `${partition} (${String(isPersistent)})`,
    )
  }
})

test('parseExtensionsState sanitizes, deduplicates, and falls back cleanly on corrupt state', () => {
  assert.deepEqual(parseExtensionsState(null), { disabledIds: [], unpackedPaths: [] })
  assert.deepEqual(parseExtensionsState('corrupt'), { disabledIds: [], unpackedPaths: [] })
  assert.deepEqual(parseExtensionsState({ disabledIds: 'bad', unpackedPaths: 123 }), {
    disabledIds: [],
    unpackedPaths: [],
  })

  assert.deepEqual(
    parseExtensionsState({
      disabledIds: [VALID_ID, UPPER_ID, 'invalid-id', 'qbcdefghijklmnopabcdefghijklmnop', 42, null],
      unpackedPaths: ['/tmp/ext-a', ' /tmp/ext-a ', '', '   ', '/tmp/bad\0path', '/tmp/ext-b', 99],
    }),
    {
      disabledIds: [VALID_ID],
      unpackedPaths: ['/tmp/ext-a', '/tmp/ext-b'],
    },
  )

  const expectedExtensionsSection = EXTENSIONS_ENABLED ? 'browser/extensions' : 'accounts'
  assert.equal(settingsSectionOf('fresta://extensions'), expectedExtensionsSection)
  assert.equal(settingsSectionOf(settingsAddress('browser/extensions')), expectedExtensionsSection)
  assert.equal(isSafePngDataUrl('data:image/png;base64,AAAA'), true)
  assert.equal(isSafePngDataUrl('data:image/svg+xml,<svg/>'), false)
  assert.equal(badgeTextColorFor('#ffffff'), '#0e0e11')
  assert.equal(badgeTextColorFor('#2b7a4b'), '#ffffff')
  assert.equal(badgeTextColorFor('rgba(255, 255, 255, 0)'), '#ffffff')
  assert.equal(badgeTextColorFor('rgba(255, 255, 255, 0.25)'), '#ffffff')
  assert.equal(badgeTextColorFor('#ffffff00'), '#ffffff')
  assert.equal(badgeTextColorFor('transparent'), '#ffffff')
  assert.equal(isSafeBadgeColor('#2b7a4b'), true)
  assert.equal(isSafeBadgeColor('rgba(255, 0, 0, 0.5)'), true)
  assert.equal(isSafeBadgeColor('hsl(120, 100%, 40%)'), true)
  assert.equal(isSafeBadgeColor('rebeccapurple'), true)
  assert.equal(isSafeBadgeColor('url(foo.png)'), false)
  assert.equal(isSafeBadgeColor('var(--accent)'), false)
})

test('isSafeExtensionTabUrl allows only http(s), about:blank, and same-origin chrome-extension URLs', () => {
  const otherId = 'ponmlkjihgfedcbaponmlkjihgfedcba'
  assert.equal(isSafeExtensionTabUrl('https://example.com/page', VALID_ID), true)
  assert.equal(isSafeExtensionTabUrl('http://127.0.0.1:8080/test', VALID_ID), true)
  assert.equal(isSafeExtensionTabUrl('about:blank', VALID_ID), true)
  assert.equal(isSafeExtensionTabUrl(`chrome-extension://${VALID_ID}/options.html`, VALID_ID), true)

  for (const blocked of [
    'file:///etc/hosts',
    'data:text/html,<script>alert(1)</script>',
    'view-source:https://example.com/',
    'devtools://devtools/bundled/inspector.html',
    'javascript:alert(1)',
    'chrome://settings',
    `chrome-extension://${otherId}/popup.html`,
    `chrome-extension://${VALID_ID}/options.html`,
  ]) {
    const caller = blocked.includes(VALID_ID) ? undefined : VALID_ID
    assert.equal(isSafeExtensionTabUrl(blocked, caller), false, blocked)
  }
})

test('resolveInside blocks traversal and symlinks escaping the extension directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-ext-resolve-'))
  const extDir = join(root, 'ext')
  const outsideFile = join(root, 'secret.txt')
  const outsideDir = join(root, 'outside')
  try {
    mkdirSync(join(extDir, 'icons'), { recursive: true })
    mkdirSync(outsideDir, { recursive: true })
    writeFileSync(join(extDir, 'icons/icon.png'), 'png')
    writeFileSync(outsideFile, 'secret')
    writeFileSync(join(outsideDir, 'leak.json'), '{}')
    symlinkSync(outsideFile, join(extDir, 'escape-file.png'))
    symlinkSync(outsideDir, join(extDir, 'escape-dir'))
    symlinkSync(join(root, 'missing.txt'), join(extDir, 'dangling-link'))

    assert.notEqual(resolveInside(extDir, 'icons/icon.png'), null)
    assert.notEqual(resolveInside(extDir, '/icons/icon.png'), null)
    assert.equal(resolveInside(extDir, '../secret.txt'), null)
    assert.equal(resolveInside(extDir, 'icons\\icon.png'), null)
    assert.equal(resolveInside(extDir, 'escape-file.png'), null)
    assert.equal(resolveInside(extDir, 'escape-dir/leak.json'), null)
    assert.equal(resolveInside(extDir, 'dangling-link'), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('host-permission matching and authorizeRouterCall enforce sender binding, permissions, and safe URLs', () => {
  const otherId = 'ponmlkjihgfedcbaponmlkjihgfedcba'

  assert.equal(matchesHostPattern('https://*.example.com/*', 'https://app.example.com/a'), true)
  assert.equal(matchesHostPattern('https://*.example.com/*', 'https://example.com/'), true)
  assert.equal(matchesHostPattern('https://*.example.com/*', 'http://example.com/'), false)
  assert.equal(matchesHostPattern('https://*.example.com/*', 'https://evil-example.com/'), false)
  assert.equal(matchesHostPattern('<all_urls>', 'file:///etc/hosts'), false)
  assert.equal(
    cookieMatchesHostPatterns({ domain: '.example.com', path: '/', secure: true }, [
      'https://*.example.com/*',
    ]),
    true,
  )
  assert.equal(
    cookieMatchesHostPatterns({ domain: '.bank.test', path: '/', secure: true }, [
      'https://*.example.com/*',
    ]),
    false,
  )

  assert.equal(
    extractCallerExtensionId({
      type: 'frame',
      senderFrame: { origin: `chrome-extension://${VALID_ID}` },
    }),
    VALID_ID,
  )
  assert.equal(
    extractCallerExtensionId({
      type: 'service-worker',
      serviceWorker: { scope: `chrome-extension://${VALID_ID}/` },
    }),
    VALID_ID,
  )
  assert.equal(
    extractCallerExtensionId({
      type: 'frame',
      senderFrame: { origin: 'https://evil.example' },
    }),
    null,
  )

  const minimalAccess = extractManifestAccess({ manifest_version: 3, permissions: ['storage'] })
  const cookieAccess = extractManifestAccess({
    manifest_version: 3,
    permissions: ['cookies'],
    host_permissions: ['https://example.com/*'],
    optional_host_permissions: ['https://opt.example/*'],
  })

  // Spoofed extensionId blocked
  assert.equal(
    authorizeRouterCall({
      callerExtensionId: VALID_ID,
      claimedExtensionId: otherId,
      handlerName: 'tabs.query',
      args: [{}],
      access: minimalAccess,
      activatingExtensionId: null,
    }).ok,
    false,
  )

  // Native messaging always blocked even if declared in manifest
  const nativeAccess = extractManifestAccess({
    manifest_version: 3,
    permissions: ['nativeMessaging'],
  })
  assert.equal(
    authorizeRouterCall({
      callerExtensionId: VALID_ID,
      claimedExtensionId: VALID_ID,
      handlerName: 'runtime.sendNativeMessage',
      args: ['../../etc/passwd', {}],
      access: nativeAccess,
      activatingExtensionId: null,
    }).ok,
    false,
  )

  // Cookies blocked without permission or outside granted host_permissions
  assert.equal(
    authorizeRouterCall({
      callerExtensionId: VALID_ID,
      claimedExtensionId: VALID_ID,
      handlerName: 'cookies.getAll',
      args: [{}],
      access: minimalAccess,
      activatingExtensionId: null,
    }).ok,
    false,
  )
  assert.equal(
    authorizeRouterCall({
      callerExtensionId: VALID_ID,
      claimedExtensionId: VALID_ID,
      handlerName: 'cookies.get',
      args: [{ url: 'https://bank.test/', name: 'sid' }],
      access: cookieAccess,
      activatingExtensionId: null,
    }).ok,
    false,
  )
  assert.equal(
    authorizeRouterCall({
      callerExtensionId: VALID_ID,
      claimedExtensionId: VALID_ID,
      handlerName: 'cookies.get',
      args: [{ url: 'https://example.com/account', name: 'sid' }],
      access: cookieAccess,
      activatingExtensionId: null,
    }).ok,
    true,
  )

  // Unsafe tabs.update URL & pinned tab removal blocked
  assert.equal(
    authorizeRouterCall({
      callerExtensionId: VALID_ID,
      claimedExtensionId: VALID_ID,
      handlerName: 'tabs.update',
      args: [1, { url: 'file:///etc/hosts' }],
      access: minimalAccess,
      activatingExtensionId: null,
    }).ok,
    false,
  )
  assert.equal(
    authorizeRouterCall({
      callerExtensionId: VALID_ID,
      claimedExtensionId: VALID_ID,
      handlerName: 'tabs.remove',
      args: [7],
      access: minimalAccess,
      activatingExtensionId: null,
      canRemoveTabId: (id) => id !== 7,
    }).ok,
    false,
  )

  // Unprompted openPopup & external setPopup blocked
  assert.equal(
    authorizeRouterCall({
      callerExtensionId: VALID_ID,
      claimedExtensionId: VALID_ID,
      handlerName: 'browserAction.openPopup',
      args: [],
      access: minimalAccess,
      activatingExtensionId: null,
    }).ok,
    false,
  )
  assert.equal(
    authorizeRouterCall({
      callerExtensionId: VALID_ID,
      claimedExtensionId: VALID_ID,
      handlerName: 'browserAction.setPopup',
      args: [{ popup: 'https://evil.test/phish.html' }],
      access: minimalAccess,
      activatingExtensionId: null,
    }).ok,
    false,
  )

  // Undeclared optional origin blocked; declared optional origin allowed
  assert.equal(
    authorizeRouterCall({
      callerExtensionId: VALID_ID,
      claimedExtensionId: VALID_ID,
      handlerName: 'permissions.request',
      args: [{ origins: ['https://undeclared.test/*'] }],
      access: cookieAccess,
      activatingExtensionId: null,
    }).ok,
    false,
  )
  assert.equal(
    authorizeRouterCall({
      callerExtensionId: VALID_ID,
      claimedExtensionId: VALID_ID,
      handlerName: 'permissions.request',
      args: [{ origins: ['https://opt.example/*'] }],
      access: cookieAccess,
      activatingExtensionId: null,
    }).ok,
    true,
  )

  // Tab metadata redaction without tabs/host permission
  const redacted = redactTabDetails(
    {
      id: 1,
      url: 'https://secret.test/inbox',
      title: 'Private Inbox',
      favIconUrl: 'https://secret.test/i.png',
    },
    minimalAccess,
    VALID_ID,
  )
  assert.deepEqual(redacted, { id: 1 })
  assert.equal(
    sanitizePermissionDisplayText('Bad\n\u202e\u061c\u200b\u200fName\t  Here', 20),
    'Bad Name Here',
  )
})

test('authorizeRouterCall blocks prototype pollution tabId, cookie parent-domain escape, ReDoS query patterns, and icon path escapes', () => {
  const minimalAccess = extractManifestAccess({ manifest_version: 3, permissions: ['storage'] })
  const subCookieAccess = extractManifestAccess({
    manifest_version: 3,
    permissions: ['cookies'],
    host_permissions: ['https://sub.example.com/*'],
  })
  const notifAccess = extractManifestAccess({
    manifest_version: 3,
    permissions: ['notifications'],
  })

  // Prototype pollution via browserAction / action tabId blocked
  for (const handlerName of [
    'browserAction.setBadgeText',
    'action.setBadgeText',
    'browserAction.setPopup',
  ]) {
    for (const badTabId of ['__proto__', 'constructor', '1', -1, 1.5, null]) {
      assert.equal(
        authorizeRouterCall({
          callerExtensionId: VALID_ID,
          claimedExtensionId: VALID_ID,
          handlerName,
          args: [{ tabId: badTabId, text: 'x' }],
          access: minimalAccess,
          activatingExtensionId: null,
        }).ok,
        false,
        `${handlerName} tabId=${String(badTabId)}`,
      )
    }
  }
  assert.equal(
    authorizeRouterCall({
      callerExtensionId: VALID_ID,
      claimedExtensionId: VALID_ID,
      handlerName: 'browserAction.setBadgeText',
      args: [{ tabId: 3, text: 'ok' }],
      access: minimalAccess,
      activatingExtensionId: null,
    }).ok,
    true,
  )

  // cookies.set parent-domain escape blocked; matching subdomain allowed
  assert.equal(
    authorizeRouterCall({
      callerExtensionId: VALID_ID,
      claimedExtensionId: VALID_ID,
      handlerName: 'cookies.set',
      args: [{ url: 'https://sub.example.com/a', name: 'sid', value: '1', domain: '.example.com' }],
      access: subCookieAccess,
      activatingExtensionId: null,
    }).ok,
    false,
  )
  assert.equal(
    authorizeRouterCall({
      callerExtensionId: VALID_ID,
      claimedExtensionId: VALID_ID,
      handlerName: 'cookies.set',
      args: [
        { url: 'https://sub.example.com/a', name: 'sid', value: '1', domain: 'sub.example.com' },
      ],
      access: subCookieAccess,
      activatingExtensionId: null,
    }).ok,
    true,
  )

  // tabs.update rejects tabId <= 0 and tabs.query caps ReDoS wildcard/length patterns
  assert.equal(
    authorizeRouterCall({
      callerExtensionId: VALID_ID,
      claimedExtensionId: VALID_ID,
      handlerName: 'tabs.update',
      args: [0, { url: 'https://example.com/' }],
      access: minimalAccess,
      activatingExtensionId: null,
    }).ok,
    false,
  )
  assert.equal(
    authorizeRouterCall({
      callerExtensionId: VALID_ID,
      claimedExtensionId: VALID_ID,
      handlerName: 'tabs.query',
      args: [{ url: 'a*a*a*a*a*a*a*a*a*b' }],
      access: minimalAccess,
      activatingExtensionId: null,
    }).ok,
    false,
  )

  // browserAction.onClicked & contextMenus.onClicked redact tab details without permission
  const sensitiveTab = {
    id: 9,
    url: 'https://mail.private.test/inbox',
    title: 'Secret Mail',
    favIconUrl: 'https://mail.private.test/fav.ico',
  }
  assert.deepEqual(
    redactExtensionEventArgs('browserAction.onClicked', [sensitiveTab], minimalAccess, VALID_ID),
    [{ id: 9 }],
  )
  const menuAccess = extractManifestAccess({ manifest_version: 3, permissions: ['contextMenus'] })
  assert.deepEqual(
    redactExtensionEventArgs(
      'contextMenus.onClicked',
      [
        {
          menuItemId: 'm1',
          pageUrl: 'https://mail.private.test/inbox',
          frameUrl: 'https://mail.private.test/frame',
          selectionText: 'hi',
        },
        sensitiveTab,
      ],
      menuAccess,
      VALID_ID,
    ),
    [{ menuItemId: 'm1', selectionText: 'hi' }, { id: 9 }],
  )

  // setIcon and notifications.create block symlink and sibling-prefix escapes
  const root = mkdtempSync(join(tmpdir(), 'fresta-ext-icon-'))
  const extDir = join(root, 'myext')
  const siblingDir = join(root, 'myext-private')
  try {
    mkdirSync(join(extDir, 'icons'), { recursive: true })
    mkdirSync(siblingDir, { recursive: true })
    writeFileSync(join(extDir, 'icons/ok.png'), 'png')
    writeFileSync(join(siblingDir, 'secret.png'), 'secret')
    symlinkSync(join(siblingDir, 'secret.png'), join(extDir, 'escape.png'))

    assert.equal(
      authorizeRouterCall({
        callerExtensionId: VALID_ID,
        claimedExtensionId: VALID_ID,
        handlerName: 'browserAction.setIcon',
        args: [{ path: 'icons/ok.png' }],
        access: minimalAccess,
        activatingExtensionId: null,
        extensionPath: extDir,
      }).ok,
      true,
    )
    assert.equal(
      authorizeRouterCall({
        callerExtensionId: VALID_ID,
        claimedExtensionId: VALID_ID,
        handlerName: 'browserAction.setIcon',
        args: [{ path: '../myext-private/secret.png' }],
        access: minimalAccess,
        activatingExtensionId: null,
        extensionPath: extDir,
      }).ok,
      false,
    )
    assert.equal(
      authorizeRouterCall({
        callerExtensionId: VALID_ID,
        claimedExtensionId: VALID_ID,
        handlerName: 'action.setIcon',
        args: [{ path: { '32': 'escape.png' } }],
        access: minimalAccess,
        activatingExtensionId: null,
        extensionPath: extDir,
      }).ok,
      false,
    )
    assert.equal(
      authorizeRouterCall({
        callerExtensionId: VALID_ID,
        claimedExtensionId: VALID_ID,
        handlerName: 'notifications.create',
        args: [{ type: 'basic', title: 'Hi', message: 'Body', iconUrl: 'escape.png' }],
        access: notifAccess,
        activatingExtensionId: null,
        extensionPath: extDir,
      }).ok,
      false,
    )
    assert.equal(
      authorizeRouterCall({
        callerExtensionId: VALID_ID,
        claimedExtensionId: VALID_ID,
        handlerName: 'notifications.create',
        args: [
          { type: 'basic', title: 'Hi', message: 'Body', iconUrl: 'data:image/png;base64,AAAA' },
        ],
        access: notifAccess,
        activatingExtensionId: null,
        extensionPath: extDir,
      }).ok,
      true,
    )

    // Whitespace-padded data: SVG and local icon path rejected; setIcon >16 entries rejected
    assert.equal(
      authorizeRouterCall({
        callerExtensionId: VALID_ID,
        claimedExtensionId: VALID_ID,
        handlerName: 'notifications.create',
        args: [
          { type: 'basic', title: 'Hi', message: 'Body', iconUrl: ' data:image/svg+xml,<svg/>' },
        ],
        access: notifAccess,
        activatingExtensionId: null,
        extensionPath: extDir,
      }).ok,
      false,
    )
    assert.equal(
      authorizeRouterCall({
        callerExtensionId: VALID_ID,
        claimedExtensionId: VALID_ID,
        handlerName: 'notifications.create',
        args: [{ type: 'basic', title: 'Hi', message: 'Body', iconUrl: ' icons/ok.png ' }],
        access: notifAccess,
        activatingExtensionId: null,
        extensionPath: extDir,
      }).ok,
      false,
    )
    const tooManyIcons: Record<string, string> = {}
    for (let i = 1; i <= 17; i += 1) tooManyIcons[String(i)] = 'icons/ok.png'
    assert.equal(
      authorizeRouterCall({
        callerExtensionId: VALID_ID,
        claimedExtensionId: VALID_ID,
        handlerName: 'action.setIcon',
        args: [{ path: tooManyIcons }],
        access: minimalAccess,
        activatingExtensionId: null,
        extensionPath: extDir,
      }).ok,
      false,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  // RFC 6265 default-path for cookies.set + relative path rejection
  const scopedCookieAccess = extractManifestAccess({
    manifest_version: 3,
    permissions: ['cookies'],
    host_permissions: ['https://example.com/app/*'],
  })
  assert.equal(
    authorizeRouterCall({
      callerExtensionId: VALID_ID,
      claimedExtensionId: VALID_ID,
      handlerName: 'cookies.set',
      args: [{ url: 'https://example.com/app', name: 'sid', value: '1' }],
      access: scopedCookieAccess,
      activatingExtensionId: null,
    }).ok,
    false,
  )
  assert.equal(
    authorizeRouterCall({
      callerExtensionId: VALID_ID,
      claimedExtensionId: VALID_ID,
      handlerName: 'cookies.set',
      args: [{ url: 'https://example.com/app/sub/page', name: 'sid', value: '1' }],
      access: scopedCookieAccess,
      activatingExtensionId: null,
    }).ok,
    true,
  )
  assert.equal(
    authorizeRouterCall({
      callerExtensionId: VALID_ID,
      claimedExtensionId: VALID_ID,
      handlerName: 'cookies.set',
      args: [{ url: 'https://example.com/app/page', name: 'sid', value: '1', path: 'app/' }],
      access: scopedCookieAccess,
      activatingExtensionId: null,
    }).ok,
    false,
  )

  // contextMenus.create caps wildcards to <=2 non-adjacent; filterTabsQueryResults filters linearly
  assert.equal(
    authorizeRouterCall({
      callerExtensionId: VALID_ID,
      claimedExtensionId: VALID_ID,
      handlerName: 'contextMenus.create',
      args: [{ id: 'm', title: 'X', documentUrlPatterns: ['a*a*a*b'] }],
      access: menuAccess,
      activatingExtensionId: null,
    }).ok,
    false,
  )
  assert.equal(
    authorizeRouterCall({
      callerExtensionId: VALID_ID,
      claimedExtensionId: VALID_ID,
      handlerName: 'contextMenus.create',
      args: [{ id: 'm', title: 'X', documentUrlPatterns: ['https://example.com/**'] }],
      access: menuAccess,
      activatingExtensionId: null,
    }).ok,
    false,
  )
  const tabsHostAccess = extractManifestAccess({
    manifest_version: 3,
    permissions: ['contextMenus'],
    host_permissions: ['https://allowed.example/*'],
  })
  assert.deepEqual(
    filterTabsQueryResults(
      [
        { id: 1, url: 'https://allowed.example/a/b/c', title: 'Allowed' },
        { id: 2, url: 'https://secret.example/a/b/c', title: 'Secret' },
      ],
      { url: '*://allowed.example/*/b/*' },
      tabsHostAccess,
      VALID_ID,
    ),
    [{ id: 1, url: 'https://allowed.example/a/b/c', title: 'Allowed' }],
  )

  // contextMenus.onClicked checks frameUrl independently and strips unauthorized linkUrl/srcUrl
  assert.deepEqual(
    redactExtensionEventArgs(
      'contextMenus.onClicked',
      [
        {
          menuItemId: 'm2',
          pageUrl: 'https://allowed.example/page',
          frameUrl: 'https://secret-iframe.test/inner',
          linkUrl: 'https://secret-iframe.test/link',
          srcUrl: 'https://allowed.example/img.png',
        },
        { id: 3, url: 'https://allowed.example/page', title: 'Allowed' },
      ],
      tabsHostAccess,
      VALID_ID,
    ),
    [
      { menuItemId: 'm2', pageUrl: 'https://allowed.example/page' },
      { id: 3, url: 'https://allowed.example/page', title: 'Allowed' },
    ],
  )
})

test('EXTENSIONS_ENABLED feature flag gates visible settings sections and extension URL routing', () => {
  const expectedExtensionsSection = EXTENSIONS_ENABLED ? 'browser/extensions' : 'accounts'
  assert.equal(EXTENSIONS_DISABLED_ERROR, 'Extensions are temporarily disabled')

  // Default exports track the active EXTENSIONS_ENABLED flag.
  assert.equal(visibleSettingsSections().includes('browser/extensions'), EXTENSIONS_ENABLED)
  assert.equal(visibleSettingsSections().includes('accounts'), true)
  assert.equal(visibleSettingsSections().includes('library/bookmarks'), true)
  assert.equal(activeSettingsSection('browser/extensions'), expectedExtensionsSection)
  assert.equal(activeSettingsSection('privacy/clear-data'), 'privacy/clear-data')
  assert.equal(settingsSectionOf('fresta://extensions'), expectedExtensionsSection)
  assert.equal(settingsSectionOf('fresta://settings/extensions'), expectedExtensionsSection)
  assert.equal(settingsSectionOf('fresta://settings/bookmarks'), 'library/bookmarks')

  // Helper behavior when extensions are disabled vs enabled.
  assert.equal(visibleSettingsSections(false).includes('browser/extensions'), false)
  assert.equal(visibleSettingsSections(true).includes('browser/extensions'), true)
  assert.equal(activeSettingsSection('browser/extensions', false), 'accounts')
  assert.equal(activeSettingsSection('browser/extensions', true), 'browser/extensions')
  assert.equal(settingsSectionOf('fresta://extensions', false), 'accounts')
  assert.equal(settingsSectionOf('fresta://settings/extensions', false), 'accounts')
  assert.equal(settingsSectionOf('fresta://extensions', true), 'browser/extensions')
  assert.equal(settingsSectionOf('fresta://settings/extensions', true), 'browser/extensions')
})
