import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { AppContext, DEFAULT_PROFILE_ID, type UpdatesLike } from '../src/main/app-context.ts'
import type { DownloadSession } from '../src/main/downloads.ts'
import { language, texts } from '../src/main/language.ts'
import type { PermissionPageLike, PermissionSessionLike } from '../src/main/permissions.ts'
import { ProfileContext } from '../src/main/profile-context.ts'
import type { Cipher } from '../src/main/vault/vault.ts'
import type { Permission } from '../src/shared/permissions.ts'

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
  systemAllows: (permission: Permission) => Promise<boolean> = () => Promise.resolve(true),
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
      systemAllows,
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
  t.after(() => {
    appCtx.dispose()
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
  t.after(() => {
    restarted.dispose()
  })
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
  t.after(() => {
    appCtx.dispose()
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

void test('PasswordViewer and AppContext close clipboard copy/clear/dispose races', async (t) => {
  const dirA = mkdtempSync(join(tmpdir(), 'fresta-ctx-pw-a-'))
  const dirB = mkdtempSync(join(tmpdir(), 'fresta-ctx-pw-b-'))
  const appCtx = new AppContext<TestProfile>({ userDataDir: dirA, getLocale: () => 'en-US' })
  t.after(() => {
    appCtx.dispose()
    rmSync(dirA, { recursive: true, force: true })
    rmSync(dirB, { recursive: true, force: true })
  })

  const clipState = { text: '' }
  const currentClip = (): string => clipState.text
  let writeGate: PromiseWithResolvers<undefined> | null = null
  let writeStarted: PromiseWithResolvers<undefined> | null = null
  let readGate: PromiseWithResolvers<string> | null = null
  const clipboard = {
    readText: async () => {
      if (readGate) {
        const current = readGate
        readGate = null
        return current.promise
      }
      return clipState.text
    },
    writeText: async (text: string) => {
      if (writeGate) {
        const current = writeGate
        writeGate = null
        writeStarted?.resolve(undefined)
        writeStarted = null
        await current.promise
      }
      clipState.text = text
    },
  }

  let ownerChecks = 0
  const profileA = makeProfile(DEFAULT_PROFILE_ID, dirA, clipboard, () => {
    ownerChecks++
    return Promise.resolve(true)
  })
  appCtx.registerProfile(profileA)
  const loginA = await profileA.vault.save({
    origin: 'https://vault.test',
    name: 'main',
    username: 'u@vault.test',
    kind: 'password',
    password: 'pw-race-secret',
    code: '',
  })

  // Nonexistent ID rejects without prompting isOwner or setting a grace window.
  await assert.rejects(() => profileA.passwords.see('missing-id', 'win'))
  assert.equal(ownerChecks, 0)

  // In-flight copy keeps hasCopied true; racing clear() awaits and wipes the clipboard immediately.
  const copyGate = Promise.withResolvers<undefined>()
  const copyStarted = Promise.withResolvers<undefined>()
  writeGate = copyGate
  writeStarted = copyStarted
  const copyPromise = profileA.passwords.copy(loginA.id, 'win')
  await copyStarted.promise
  assert.equal(profileA.passwords.hasCopied, true)
  assert.equal(appCtx.hasCopiedPasswords(), true)
  const clearPromise = profileA.passwords.clear()
  assert.equal(profileA.passwords.hasCopied, true)
  copyGate.resolve(undefined)
  assert.equal(await copyPromise, false)
  await clearPromise
  assert.equal(currentClip(), '')
  assert.equal(profileA.passwords.hasCopied, false)

  // In-flight clear() keeps hasCopied true until readText/writeText finishes.
  assert.equal(await profileA.passwords.copy(loginA.id, 'win'), true)
  assert.equal(currentClip(), 'pw-race-secret')
  const clearReadGate = Promise.withResolvers<string>()
  readGate = clearReadGate
  const slowClear = profileA.passwords.clear()
  assert.equal(profileA.passwords.hasCopied, true)
  clearReadGate.resolve(currentClip())
  await slowClear
  assert.equal(currentClip(), '')
  assert.equal(profileA.passwords.hasCopied, false)

  // Disposing/unregistering a profile with a racing copy keeps AppContext tracking its pending clear.
  const profileB = makeProfile('work', dirB, clipboard, () => Promise.resolve(true))
  appCtx.registerProfile(profileB)
  const loginB = await profileB.vault.save({
    origin: 'https://work.test',
    name: 'work',
    username: 'w@work.test',
    kind: 'password',
    password: 'work-race-secret',
    code: '',
  })
  const copyBGate = Promise.withResolvers<undefined>()
  const copyBStarted = Promise.withResolvers<undefined>()
  writeGate = copyBGate
  writeStarted = copyBStarted
  const copyB = profileB.passwords.copy(loginB.id, 'win-b')
  await copyBStarted.promise
  assert.equal(profileB.passwords.hasCopied, true)
  profileB.dispose()
  appCtx.unregisterProfile('work')
  assert.equal(appCtx.hasCopiedPasswords(), true)
  let appClearDone = false
  const appClear = appCtx.clearCopiedPasswords().then(() => {
    appClearDone = true
  })
  await Promise.resolve()
  assert.equal(appClearDone, false)
  copyBGate.resolve(undefined)
  assert.equal(await copyB, false)
  await appClear
  assert.equal(currentClip(), '')
  assert.equal(appCtx.hasCopiedPasswords(), false)

  // Multiple failing clears reject with an AggregateError containing every failure.
  const dirC = mkdtempSync(join(tmpdir(), 'fresta-ctx-pw-c-'))
  const dirD = mkdtempSync(join(tmpdir(), 'fresta-ctx-pw-d-'))
  t.after(() => {
    rmSync(dirC, { recursive: true, force: true })
    rmSync(dirD, { recursive: true, force: true })
  })
  const failingClip = (msg: string) => {
    let text = ''
    return {
      readText: () => Promise.reject(new Error(msg)),
      writeText: (next: string) => {
        text = next
        return Promise.resolve()
      },
      get text() {
        return text
      },
    }
  }
  const profileC = makeProfile('fail-c', dirC, failingClip('clip-c'), () => Promise.resolve(true))
  const profileD = makeProfile('fail-d', dirD, failingClip('clip-d'), () => Promise.resolve(true))
  appCtx.registerProfile(profileC)
  appCtx.registerProfile(profileD)
  const loginC = await profileC.vault.save({
    origin: 'https://c.test',
    name: 'c',
    username: 'c@c.test',
    kind: 'password',
    password: 'secret-c-password',
    code: '',
  })
  const loginD = await profileD.vault.save({
    origin: 'https://d.test',
    name: 'd',
    username: 'd@d.test',
    kind: 'password',
    password: 'secret-d-password',
    code: '',
  })
  await profileC.passwords.copy(loginC.id, 'win-c')
  await profileD.passwords.copy(loginD.id, 'win-d')
  await assert.rejects(
    () => appCtx.clearCopiedPasswords(),
    (error: unknown) =>
      error instanceof AggregateError &&
      error.errors.length === 2 &&
      error.errors.every((item) => item instanceof Error),
  )
})

void test('LoginDesk.dispose settles awaiting prompts immediately as no and closes post-dispose actions', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'fresta-ctx-desk-'))
  const clip = { readText: () => Promise.resolve(''), writeText: () => Promise.resolve() }
  const profile = makeProfile(DEFAULT_PROFILE_ID, dir, clip, () => Promise.resolve(true))
  t.after(() => {
    profile.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  const login = await profile.vault.save({
    origin: 'https://desk.test',
    name: 'desk',
    username: 'a@desk.test',
    kind: 'password',
    password: 'desk-secret-password',
    code: '',
  })
  const agent = {
    id: 'agent-1',
    client: 'claude',
    folder: '/tmp/proj',
    name: 'Claude',
    title: 'Claude',
  }

  const outcome = profile.desk.allow(agent, login, 45_000)
  assert.ok(profile.desk.prompt !== null)
  profile.desk.dispose()
  assert.equal(await outcome, 'no')
  assert.equal(profile.desk.prompt, null)
  assert.equal(await profile.desk.allow(agent, login, 45_000), 'no')
  profile.desk.offer({
    origin: 'https://desk.test',
    username: 'new@desk.test',
    password: 'new-password-123',
  })
  assert.equal(profile.desk.prompt, null)
})

void test('Permissions forgetSession and dispose settle pending prompts, detach handlers, and guard systemAllows', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'fresta-ctx-perm-'))
  const clip = { readText: () => Promise.resolve(''), writeText: () => Promise.resolve() }
  const persistent = makeSession(true)
  const ephemeral = makeSession(false)
  const pagePersistent = makePage(persistent)
  const pageEphemeral = makePage(ephemeral)
  const systemGate1 = Promise.withResolvers<boolean>()
  const systemGate2 = Promise.withResolvers<boolean>()
  let systemCalls = 0
  const profile = makeProfile(
    DEFAULT_PROFILE_ID,
    dir,
    clip,
    () => Promise.resolve(true),
    [pagePersistent, pageEphemeral],
    () => (++systemCalls === 1 ? systemGate1.promise : systemGate2.promise),
  )
  t.after(() => {
    profile.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  // forgetSession settles pending prompt as false, detaches handlers, and aborts in-flight systemAllows().
  const currentPrompt = () => profile.permissions.prompt
  profile.permissions.watch(ephemeral)
  let ephemeralGranted: boolean | null = null
  ephemeral.requestHandler?.(
    pageEphemeral,
    'media',
    (allowed) => {
      ephemeralGranted = allowed
    },
    { requestingUrl: 'https://ephemeral.test', mediaTypes: ['video'] },
  )
  const ephemeralPromptId = currentPrompt()?.id
  assert.ok(ephemeralPromptId !== undefined)
  const ephemeralAnswer = profile.permissions.answer(ephemeralPromptId, 'now')
  profile.permissions.forgetSession(ephemeral)
  assert.equal(ephemeralGranted, false)
  assert.equal(ephemeral.checkHandler, null)
  assert.equal(ephemeral.requestHandler, null)
  assert.equal(currentPrompt(), null)
  systemGate1.resolve(true)
  await ephemeralAnswer
  assert.equal(existsSync(join(dir, 'permissions.json')), false)
  assert.equal(pageEphemeral.sent.length, 0)

  // dispose() settles pending prompts, detaches handlers, and aborts in-flight systemAllows() without writing disk.
  profile.permissions.watch(persistent)
  let persistentGranted: boolean | null = null
  persistent.requestHandler?.(
    pagePersistent,
    'media',
    (allowed) => {
      persistentGranted = allowed
    },
    { requestingUrl: 'https://cam.test', mediaTypes: ['video'] },
  )
  const promptId = currentPrompt()?.id
  assert.ok(promptId !== undefined)
  const answerPromise = profile.permissions.answer(promptId, 'always')
  profile.permissions.dispose()
  assert.equal(persistentGranted, false)
  assert.equal(persistent.checkHandler, null)
  assert.equal(persistent.requestHandler, null)
  systemGate2.resolve(true)
  await answerPromise
  assert.equal(profile.permissions.rules.length, 0)
  assert.equal(existsSync(join(dir, 'permissions.json')), false)
  assert.equal(pagePersistent.sent.length, 0)

  // Post-dispose watch() denies checks and requests immediately.
  const lateSession = makeSession(true)
  const latePage = makePage(lateSession)
  profile.permissions.watch(lateSession)
  assert.equal(
    lateSession.checkHandler?.(latePage, 'notifications', 'https://late.test', {}),
    false,
  )
  let lateGranted: boolean | null = null
  lateSession.requestHandler?.(
    latePage,
    'notifications',
    (allowed) => {
      lateGranted = allowed
    },
    { requestingUrl: 'https://late.test' },
  )
  assert.equal(lateGranted, false)
})

void test('AppContext rejects duplicate/root dataDir, disconnects agents on default unregister, and ProfileContext writes before mutating', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-ctx-reg-root-'))
  const workDir = mkdtempSync(join(tmpdir(), 'fresta-ctx-reg-work-'))
  const appCtx = new AppContext<TestProfile>({ userDataDir: root, getLocale: () => 'en-US' })
  t.after(() => {
    appCtx.dispose()
    rmSync(root, { recursive: true, force: true })
    rmSync(workDir, { recursive: true, force: true })
  })

  const clip = { readText: () => Promise.resolve(''), writeText: () => Promise.resolve() }
  const defaultProfile = makeProfile(DEFAULT_PROFILE_ID, root, clip, () => Promise.resolve(true))
  const nonDefaultAtRoot = makeProfile('rogue', join(root, 'sub', '..'), clip, () =>
    Promise.resolve(true),
  )
  const workA = makeProfile('work-a', workDir, clip, () => Promise.resolve(true))
  const workB = makeProfile('work-b', join(workDir, '.'), clip, () => Promise.resolve(true))
  t.after(() => {
    defaultProfile.dispose()
    nonDefaultAtRoot.dispose()
    workA.dispose()
    workB.dispose()
  })

  assert.throws(() => {
    appCtx.registerProfile(nonDefaultAtRoot)
  }, /default profile may use the app userDataDir/)
  appCtx.registerProfile(defaultProfile)
  appCtx.registerProfile(workA)
  assert.throws(() => {
    appCtx.registerProfile(workB)
  }, /already registered/)

  // Unregistering default disconnects active agents cleanly while profile stays alive.
  const agent = defaultProfile.agents.connect('claude', '/tmp/proj')
  assert.equal(agent.connected, true)
  appCtx.unregisterProfile(DEFAULT_PROFILE_ID)
  assert.equal(agent.connected, false)

  // ProfileContext writes before mutating: failed settings.json write leaves memory unchanged.
  mkdirSync(join(workDir, 'settings.json'))
  assert.equal(workA.setBookmarksBar(true), false)
  assert.equal(workA.settings.showBookmarksBar, false)
})
