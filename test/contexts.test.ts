import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { AppContext, DEFAULT_PROFILE_ID, type UpdatesLike } from '../src/main/app-context.ts'
import type { DownloadSession } from '../src/main/downloads.ts'
import { language, texts } from '../src/main/language.ts'
import type { PermissionPageLike, PermissionSessionLike } from '../src/main/permissions.ts'
import { ProfileContext } from '../src/main/profile-context.ts'
import type { Cipher } from '../src/main/vault/vault.ts'

const cipher: Cipher = {
  problem: () => Promise.resolve(null),
  encrypt: (text) => Promise.resolve(Buffer.from(Buffer.from(text).map((byte) => byte ^ 0x5a))),
  decrypt: (data) => Promise.resolve(Buffer.from(data.map((byte) => byte ^ 0x5a)).toString()),
}

interface FakeSession extends PermissionSessionLike<FakePage>, DownloadSession {
  checkHandler: Parameters<PermissionSessionLike<FakePage>['setPermissionCheckHandler']>[0]
  requestHandler: Parameters<PermissionSessionLike<FakePage>['setPermissionRequestHandler']>[0]
}

interface FakePage extends PermissionPageLike {
  readonly session: FakeSession
  readonly sent: string[]
}

function makeSession(persistent = true): FakeSession {
  const session: FakeSession = {
    checkHandler: null,
    requestHandler: null,
    isPersistent: () => persistent,
    setPermissionCheckHandler: (handler) => {
      session.checkHandler = handler
    },
    setPermissionRequestHandler: (handler) => {
      session.requestHandler = handler
    },
    on: () => undefined,
    downloadURL: () => undefined,
  }
  return session
}

function makePage(session: FakeSession): FakePage {
  const sent: string[] = []
  return {
    session,
    sent,
    isDestroyed: () => false,
    send: (channel) => {
      sent.push(channel)
    },
    once: () => undefined,
    off: () => undefined,
  }
}

type TestProfile = ProfileContext<string, FakePage, { dispose(): void }, { dispose(): void }>

function makeProfile(
  id: string,
  dataDir: string,
  clipboard: { readText: () => Promise<string>; writeText: (text: string) => Promise<void> },
  isOwner: (account: string, target?: string) => Promise<boolean>,
  pages: FakePage[] = [],
): TestProfile {
  return new ProfileContext<string, FakePage, { dispose(): void }, { dispose(): void }>({
    id,
    dataDir,
    cipher,
    clipboard,
    isOwner,
    downloadDeps: {
      agentFolder: () => join(dataDir, 'downloads-agent'),
      userDownloadsFolder: () => join(dataDir, 'downloads'),
      openPath: () => Promise.resolve(''),
      showItemInFolder: () => undefined,
      writeClipboard: () => Promise.resolve(),
    },
    permissionsRuntime: {
      getAllPages: () => pages,
      systemAllows: () => Promise.resolve(true),
    },
  })
}

void test('app.json migrates legacy settings.json once, syncs global language, and resists profile leakage', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-ctx-settings-'))
  const workDir = mkdtempSync(join(tmpdir(), 'fresta-ctx-work-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(workDir, { recursive: true, force: true })
  })

  // Legacy v1.0.3 settings.json without app.json: first run preserves language & updates.
  writeFileSync(
    join(root, 'settings.json'),
    JSON.stringify({ language: 'pt', updates: 'manual', searchEngine: 'brave' }),
  )
  let locale = 'en-US'
  const watcher: { wanted: (() => boolean) | null } = { wanted: null }
  let updatesDisposed = 0
  const updates: UpdatesLike = {
    state: { step: 'idle' },
    watch: (isWanted) => {
      watcher.wanted = isWanted
    },
    check: () => Promise.resolve(),
    putAway: () => undefined,
    install: () => undefined,
    dispose: () => {
      updatesDisposed++
    },
  }
  const appCtx = new AppContext<TestProfile>({
    userDataDir: root,
    getLocale: () => locale,
    updates,
    autoWatchUpdates: true,
  })
  assert.deepEqual(appCtx.settings, { language: 'pt', updates: 'manual' })
  assert.equal(appCtx.language, 'pt')
  assert.equal(language(), 'pt')
  assert.equal(texts().common.settings, 'Configurações')
  assert.ok(watcher.wanted !== null)
  assert.equal(watcher.wanted(), false)
  assert.equal(existsSync(join(root, 'app.json')), true)

  const clip = { readText: () => Promise.resolve(''), writeText: () => Promise.resolve() }
  const defaultProfile = makeProfile(DEFAULT_PROFILE_ID, root, clip, () => Promise.resolve(true))
  const workProfile = makeProfile('work', workDir, clip, () => Promise.resolve(true))
  appCtx.registerProfile(defaultProfile)
  appCtx.registerProfile(workProfile)

  // Saving profile settings strips language/updates so a profile can never overwrite global app.json.
  assert.equal(defaultProfile.settings.searchEngine, 'brave')
  defaultProfile.setBookmarksBar(true)
  const rawDefaultSettings: unknown = JSON.parse(readFileSync(join(root, 'settings.json'), 'utf8'))
  assert.ok(typeof rawDefaultSettings === 'object' && rawDefaultSettings !== null)
  assert.equal('language' in rawDefaultSettings, false)
  assert.equal('updates' in rawDefaultSettings, false)

  workProfile.savePreferences({ language: 'es', updates: 'auto', searchEngine: 'google' })
  assert.deepEqual(appCtx.settings, { language: 'pt', updates: 'manual' })
  assert.equal(language(), 'pt')
  assert.equal(defaultProfile.settingsWith(appCtx.settings).searchEngine, 'brave')
  assert.equal(defaultProfile.settingsWith(appCtx.settings).language, 'pt')
  assert.equal(workProfile.settingsWith(appCtx.settings).searchEngine, 'google')
  assert.equal(workProfile.settingsWith(appCtx.settings).language, 'pt')
  const rawWorkSettings: unknown = JSON.parse(readFileSync(join(workDir, 'settings.json'), 'utf8'))
  assert.ok(typeof rawWorkSettings === 'object' && rawWorkSettings !== null)
  assert.equal('language' in rawWorkSettings, false)
  assert.equal('updates' in rawWorkSettings, false)

  // Updating global app.json switches language and updates for all profiles and survives restart.
  const saved = appCtx.saveSettings({ language: 'system', updates: 'auto' })
  assert.equal(saved.changed, true)
  assert.equal(saved.languageChanged, true)
  locale = 'es-ES'
  assert.equal(language(), 'es')
  assert.equal(watcher.wanted(), true)

  // Stale language/updates in legacy settings.json cannot override an existing app.json.
  writeFileSync(
    join(root, 'settings.json'),
    JSON.stringify({ language: 'en', updates: 'manual', searchEngine: 'bing' }),
  )
  appCtx.dispose()
  assert.equal(updatesDisposed, 1)
  assert.equal(language(), 'en')

  const restarted = new AppContext<TestProfile>({ userDataDir: root, getLocale: () => 'es-ES' })
  assert.deepEqual(restarted.settings, { language: 'system', updates: 'auto' })
  assert.equal(language(), 'es')
  restarted.dispose()
  assert.equal(language(), 'en')
})

void test('ProfileContext isolates vault, unlock grace window, permissions, allowlists, closed tabs, and agent socket', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const dirA = mkdtempSync(join(tmpdir(), 'fresta-ctx-a-'))
  const dirB = mkdtempSync(join(tmpdir(), 'fresta-ctx-b-'))
  t.after(() => {
    rmSync(dirA, { recursive: true, force: true })
    rmSync(dirB, { recursive: true, force: true })
  })

  let clipboardText = ''
  let failReadInA = false
  const sharedClipboard = (isA: boolean) => ({
    readText: () =>
      isA && failReadInA
        ? Promise.reject(new Error('clipboard unavailable'))
        : Promise.resolve(clipboardText),
    writeText: (text: string) => {
      clipboardText = text
      return Promise.resolve()
    },
  })

  let allowOwnerA = true
  let allowOwnerB = false
  let ownerPromptsA = 0
  let ownerPromptsB = 0
  const sessionA = makeSession(true)
  const sessionB = makeSession(true)
  const pageA = makePage(sessionA)
  const pageB = makePage(sessionB)

  const profileA = makeProfile(
    DEFAULT_PROFILE_ID,
    dirA,
    sharedClipboard(true),
    () => {
      ownerPromptsA++
      return Promise.resolve(allowOwnerA)
    },
    [pageA, pageB],
  )
  const profileB = makeProfile(
    'work',
    dirB,
    sharedClipboard(false),
    () => {
      ownerPromptsB++
      return Promise.resolve(allowOwnerB)
    },
    [pageA, pageB],
  )

  let socketStopped = 0
  let boundAgents: unknown = null
  const appCtx = new AppContext<TestProfile>({
    userDataDir: dirA,
    getLocale: () => 'en-US',
    listenAgents: (_path, agents) => {
      boundAgents = agents
      return () => {
        socketStopped++
      }
    },
  })
  appCtx.registerProfile(profileA)
  appCtx.registerProfile(profileB)

  // MCP agent socket may ONLY bind to the default profile.
  const socketHandlers = {
    call: () => Promise.resolve({ content: [] }),
    onArrive: () => undefined,
    onLeave: () => undefined,
  }
  assert.throws(
    () => appCtx.bindAgentSocket(profileB, socketHandlers),
    /only be bound to the default profile/,
  )
  appCtx.bindAgentSocket(profileA, socketHandlers)
  assert.equal(boundAgents, profileA.agents)

  // Vault and PasswordViewer 30s grace window are strictly isolated per profile.
  const loginA = await profileA.vault.save({
    origin: 'https://bank.test',
    name: 'personal',
    username: 'me@bank.test',
    kind: 'password',
    password: 'secret-a-password',
    code: '',
  })
  const loginB = await profileB.vault.save({
    origin: 'https://bank.test',
    name: 'work',
    username: 'work@bank.test',
    kind: 'password',
    password: 'secret-b-password',
    code: '',
  })
  assert.equal(profileA.vault.list().length, 1)
  assert.equal(profileB.vault.list().length, 1)
  assert.equal(profileA.vault.list()[0]?.id, loginA.id)
  assert.equal(profileB.vault.list()[0]?.id, loginB.id)

  // Unlocking loginA in Profile A grants grace inside Profile A, never in Profile B.
  assert.equal((await profileA.passwords.see(loginA.id, 'win-a'))?.password, 'secret-a-password')
  assert.equal(await profileA.passwords.copy(loginA.id, 'win-a'), true)
  assert.equal(ownerPromptsA, 1)
  assert.equal(await profileB.passwords.see(loginB.id, 'win-b'), null)
  assert.equal(ownerPromptsB, 1)
  allowOwnerB = true
  assert.equal(await profileB.passwords.copy(loginB.id, 'win-b'), true)
  assert.equal(ownerPromptsB, 2)
  assert.equal(clipboardText, 'secret-b-password')

  // AppContext aggregates hasCopiedPasswords / clearCopiedPasswords across all profiles,
  // still clearing Profile B even if Profile A rejects.
  assert.equal(appCtx.hasCopiedPasswords(), true)
  failReadInA = true
  await assert.rejects(() => appCtx.clearCopiedPasswords(), /clipboard unavailable/)
  assert.equal(clipboardText, '')
  assert.equal(appCtx.hasCopiedPasswords(), false)

  // Permissions, closed tabs, certificates, site certs, private allowlist, and ad-block allowlist stay isolated.
  profileA.permissions.watch(sessionA)
  profileB.permissions.watch(sessionB)
  let grantedA: boolean | null = null
  sessionA.requestHandler?.(
    pageA,
    'notifications',
    (allowed) => {
      grantedA = allowed
    },
    { requestingUrl: 'https://chat.test/inbox' },
  )
  assert.ok(profileA.permissions.prompt !== null)
  assert.equal(profileB.permissions.prompt, null)
  await profileA.permissions.answer(profileA.permissions.prompt.id, 'always')
  assert.equal(grantedA, true)
  assert.equal(
    profileA.permissions.handlePagePermission(pageA, 'https://chat.test', 'notifications'),
    'granted',
  )
  assert.equal(
    profileB.permissions.handlePagePermission(pageB, 'https://chat.test', 'notifications'),
    'prompt',
  )
  assert.equal(pageA.sent.length, 1)
  assert.equal(pageB.sent.length, 0)

  profileA.closedHistory.push({ url: 'https://a.test', account: undefined })
  assert.equal(profileA.closedHistory.size, 1)
  assert.equal(profileB.closedHistory.size, 0)

  profileA.certificates.allow(sessionA, 'https://bad.test', 'sha256/AAA', false)
  assert.equal(
    profileA.certificates.isAllowed(sessionA, 'https://bad.test', 'sha256/AAA', false),
    true,
  )
  assert.equal(
    profileB.certificates.isAllowed(sessionA, 'https://bad.test', 'sha256/AAA', false),
    false,
  )

  profileA.siteCerts.record(sessionA, 'ok.test', {
    subject: 'CN=ok.test',
    issuer: 'CN=CA',
    validFrom: 1,
    validTo: 2,
    fingerprint: 'sha256/OK',
    serialNumber: '01',
  })
  assert.ok(profileA.siteCerts.get(sessionA, 'ok.test') !== null)
  assert.equal(profileB.siteCerts.get(sessionA, 'ok.test'), null)

  profileA.privateAdBlock.toggle(sessionA, 'news.test')
  assert.equal(profileA.privateAdBlock.has(sessionA, 'news.test'), true)
  assert.equal(profileB.privateAdBlock.has(sessionA, 'news.test'), false)

  profileA.toggleAdBlockHost('ads.test')
  assert.equal(profileA.isAdBlockAllowlisted('ads.test'), true)
  assert.equal(profileB.isAdBlockAllowlisted('ads.test'), false)

  let fillerDisposed = 0
  let toolsDisposed = 0
  profileA.attachFiller({
    dispose: () => {
      fillerDisposed++
    },
  })
  profileA.attachTools({
    dispose: () => {
      toolsDisposed++
    },
  })

  // Dispose tears down socket, profiles, attached runtimes, and unlock grace windows cleanly.
  allowOwnerA = false
  appCtx.dispose()
  assert.equal(socketStopped, 1)
  assert.equal(fillerDisposed, 1)
  assert.equal(toolsDisposed, 1)
  assert.equal(profileA.disposed, true)
  assert.equal(profileB.disposed, true)
  assert.equal(await profileA.passwords.see(loginA.id, 'win-a'), null)
  assert.equal(appCtx.profiles.length, 0)
})
