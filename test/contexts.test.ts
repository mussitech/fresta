import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { AgentList } from '../src/main/agents/agents.ts'
import {
  AppContext,
  DEFAULT_PROFILE_ID,
  type AgentSocketHandlers,
  type ManagedProfile,
  type UpdatesLike,
} from '../src/main/app-context.ts'
import type { RoutingHost } from '../src/main/routing-host.ts'
import type { AgentSession } from '../src/main/agents/server.ts'
import { answerRoute } from '../src/main/route-query.ts'
import { Downloads, type DownloadSession, type LiveDownload } from '../src/main/downloads.ts'
import { History } from '../src/main/history.ts'
import { language, texts } from '../src/main/language.ts'
import { LegacyCopies } from '../src/main/legacy-copies.ts'
import type { PermissionPageLike, PermissionSessionLike } from '../src/main/permissions.ts'
import { ProfileContext } from '../src/main/profile-context.ts'
import type { Cipher } from '../src/main/vault/vault.ts'
import type { Permission } from '../src/shared/permissions.ts'

const cipher: Cipher = {
  problem: () => Promise.resolve(null),
  encrypt: (text) => Promise.resolve(Buffer.from(Buffer.from(text).map((byte) => byte ^ 0x5a))),
  decrypt: (data) => Promise.resolve(Buffer.from(data.map((byte) => byte ^ 0x5a)).toString()),
}

/** Routing with no project rule saved: every agent goes to Default. */
const noRules = <P extends ManagedProfile>(appCtx: AppContext<P>): RoutingHost<P> => ({
  rules: () => ({ state: 'off' }),
  rulesVersion: () => 0,
  profileOf: () => null,
  downloadFolders: () => [],
  route: (query) => Promise.resolve(answerRoute(query)),
  open: (id) => appCtx.getProfile(id) ?? null,
  remember: () => ({ ok: false, error: 'not-saved', folder: null }),
  needsPerson: () => undefined,
  canAsk: false,
  onChange: () => undefined,
})

interface FakeSession extends PermissionSessionLike<FakePage>, DownloadSession {
  clearData: () => Promise<void>
  checkHandler: Parameters<PermissionSessionLike<FakePage>['setPermissionCheckHandler']>[0]
  requestHandler: Parameters<PermissionSessionLike<FakePage>['setPermissionRequestHandler']>[0]
}

interface FakePage extends PermissionPageLike {
  readonly session: FakeSession
  readonly sent: string[]
  emit(event: 'did-navigate' | 'destroyed'): void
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
    clearData: () => Promise.resolve(),
  }
  return session
}

function makePage(session: FakeSession): FakePage {
  const sent: string[] = []
  const listeners: Record<'did-navigate' | 'destroyed' | 'render-process-gone', Set<() => void>> = {
    'did-navigate': new Set(),
    destroyed: new Set(),
    'render-process-gone': new Set(),
  }
  return {
    session,
    sent,
    isDestroyed: () => false,
    send: (channel) => {
      sent.push(channel)
    },
    once: (event, listener) => {
      listeners[event].add(listener)
    },
    // No page of these tests fails to load.
    on: () => undefined,
    off: (event: string, listener: unknown) => {
      for (const [name, set] of Object.entries(listeners)) {
        for (const one of set) if (name === event && one === listener) set.delete(one)
      }
    },
    emit: (event) => {
      for (const listener of [...listeners[event]]) {
        listeners[event].delete(listener)
        listener()
      }
    },
  }
}

function assertDeniesAll(session: FakeSession, page: FakePage): void {
  assert.ok(session.checkHandler !== null)
  assert.ok(session.requestHandler !== null)
  assert.equal(session.checkHandler(page, 'notifications', 'https://denied.test', {}), false)
  let granted: boolean | null = null
  session.requestHandler(
    page,
    'notifications',
    (allowed) => {
      granted = allowed
    },
    { requestingUrl: 'https://denied.test' },
  )
  assert.equal(granted, false)
}

type TestProfile = ProfileContext<string, FakePage, { dispose(): void }, FakeSession>

function makeProfile(
  id: string,
  dataDir: string,
  clipboard: { readText: () => Promise<string>; writeText: (text: string) => Promise<void> },
  isOwner: (account: string, target?: string) => Promise<boolean>,
  pages: FakePage[] = [],
  systemAllows: (permission: Permission) => Promise<boolean> = () => Promise.resolve(true),
  oldCopies?: LegacyCopies,
  agentList = new AgentList(),
): TestProfile {
  return new ProfileContext<string, FakePage, { dispose(): void }, FakeSession>({
    id,
    dataDir,
    cipher,
    clipboard,
    isOwner,
    agentList,
    ...(oldCopies && { oldCopies }),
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
  assert.deepEqual(appCtx.settings, {
    language: 'pt',
    updates: 'manual',
    agentAttention: 'alert',
    agentAlertSound: true,
  })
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
  assert.deepEqual(appCtx.settings, {
    language: 'pt',
    updates: 'manual',
    agentAttention: 'alert',
    agentAlertSound: true,
  })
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
  assert.deepEqual(restarted.settings, {
    language: 'system',
    updates: 'auto',
    agentAttention: 'alert',
    agentAlertSound: true,
  })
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
  const appCtx = new AppContext<TestProfile>({
    userDataDir: dirA,
    getLocale: () => 'en-US',
    listenAgents: () => {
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

  appCtx.startAgentSocket(
    {
      call: () => Promise.resolve({ content: [] }),
      onArrive: () => undefined,
      onLeave: () => undefined,
    },
    noRules(appCtx),
  )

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
  // still clearing Profile B while Profile A keeps hasCopied=true until retry succeeds.
  assert.equal(appCtx.hasCopiedPasswords(), true)
  failReadInA = true
  await assert.rejects(() => appCtx.clearCopiedPasswords(), /clipboard unavailable/)
  assert.equal(clipboardText, '')
  assert.equal(profileB.passwords.hasCopied, false)
  assert.equal(profileA.passwords.hasCopied, true)
  assert.equal(appCtx.hasCopiedPasswords(), true)
  failReadInA = false
  await appCtx.clearCopiedPasswords()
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

  let toolsDisposed = 0
  profileA.attachTools({
    dispose: () => {
      toolsDisposed++
    },
  })

  // Dispose tears down socket, profiles, attached runtimes, and unlock grace windows cleanly.
  allowOwnerA = false
  appCtx.dispose()
  assert.equal(socketStopped, 1)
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

void test('LoginDesk.dispose settles awaiting prompts immediately as closed and refuses post-dispose actions', async (t) => {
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
  assert.equal(await outcome, 'closed')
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
  assertDeniesAll(ephemeral, pageEphemeral)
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
  assertDeniesAll(persistent, pagePersistent)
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
  const linkParent = mkdtempSync(join(tmpdir(), 'fresta-ctx-reg-links-'))
  const rootLink = join(linkParent, 'root-link')
  const workLink = join(linkParent, 'work-link')
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  symlinkSync(root, rootLink, linkType)
  symlinkSync(workDir, workLink, linkType)
  const rogueViaLink = makeProfile('rogue-link', rootLink, clip, () => Promise.resolve(true))
  const workViaLink = makeProfile('work-link', workLink, clip, () => Promise.resolve(true))
  const workViaCase = makeProfile('work-case', workDir.toUpperCase(), clip, () =>
    Promise.resolve(true),
  )
  t.after(() => {
    defaultProfile.dispose()
    nonDefaultAtRoot.dispose()
    workA.dispose()
    workB.dispose()
    rogueViaLink.dispose()
    workViaLink.dispose()
    workViaCase.dispose()
    rmSync(linkParent, { recursive: true, force: true })
  })

  assert.throws(() => {
    appCtx.registerProfile(nonDefaultAtRoot)
  }, /default profile may use the app userDataDir/)
  assert.throws(() => {
    appCtx.registerProfile(rogueViaLink)
  }, /default profile may use the app userDataDir/)
  appCtx.registerProfile(defaultProfile)
  appCtx.registerProfile(workA)
  assert.throws(() => {
    appCtx.registerProfile(workB)
  }, /already registered/)
  assert.throws(() => {
    appCtx.registerProfile(workViaLink)
  }, /already registered/)
  if (process.platform === 'darwin' || process.platform === 'win32') {
    assert.throws(() => {
      appCtx.registerProfile(workViaCase)
    }, /already registered/)
  }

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

void test('an agent reaches only the profile that has it, and none once that one is gone', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-ctx-agents-'))
  const workDir = mkdtempSync(join(tmpdir(), 'fresta-ctx-agents-work-'))
  let hello: ((client: string, folder: string) => AgentSession | null) | undefined
  const appCtx = new AppContext<TestProfile>({
    userDataDir: root,
    getLocale: () => 'en-US',
    listenAgents: (_path, open) => {
      hello = (client, folder) => open({ client, folder }, { drop: () => undefined })
      return () => undefined
    },
  })
  const clip = { readText: () => Promise.resolve(''), writeText: () => Promise.resolve() }
  const profileOf = (id: string, dir: string): TestProfile =>
    makeProfile(
      id,
      dir,
      clip,
      () => Promise.resolve(true),
      [],
      undefined,
      undefined,
      appCtx.agentList,
    )
  const own = profileOf(DEFAULT_PROFILE_ID, root)
  const work = profileOf('work', workDir)
  t.after(() => {
    appCtx.dispose()
    rmSync(root, { recursive: true, force: true })
    rmSync(workDir, { recursive: true, force: true })
  })
  appCtx.registerProfile(own)
  appCtx.registerProfile(work)
  const reached: string[] = []
  const handlers: AgentSocketHandlers<TestProfile> = {
    call: (profile) => {
      reached.push(profile.id)
      return Promise.resolve({ content: [] })
    },
    onArrive: () => undefined,
    onLeave: () => undefined,
  }
  appCtx.startAgentSocket(handlers, noRules(appCtx))

  const mine = hello?.('claude-code', '/shop')
  assert.ok(mine)
  const [agent] = own.agents.all()
  assert.ok(agent)
  // With no rule it is in Default alone, and no other profile knows it.
  const theirs = work.agents.connect('claude-code', '/shop')
  assert.notEqual(theirs.id, agent.id)
  assert.deepEqual([own.agents.all(), work.agents.all()], [[agent], [theirs]])
  assert.equal(work.agents.get(agent.id), undefined)
  // Nor is it told of, or may send without a question, what an agent of another one downloaded.
  const file = join(workDir, 'statement.csv')
  writeFileSync(file, 'a,b')
  agent.addDownload(file, true)
  assert.equal(theirs.takeDownload(), undefined)
  assert.equal(await theirs.downloadStamp(file), undefined)
  assert.notEqual(await agent.downloadStamp(file), undefined)
  await mine.call('list_tabs', {})
  assert.deepEqual(reached, [DEFAULT_PROFILE_ID])

  // A closed profile takes its agents with it, and what they still ask goes nowhere.
  work.dispose()
  assert.deepEqual([...appCtx.agentList.byId.keys()], [agent.id])
  own.dispose()
  assert.deepEqual(await mine.call('list_tabs', {}), {
    content: [{ type: 'text', text: 'Browser profile is closed.' }],
    isError: true,
  })
  assert.deepEqual(reached, [DEFAULT_PROFILE_ID])
  assert.equal(hello?.('codex', '/shop'), null)
})

void test('PasswordViewer retains secrets on failed clear/abort-wipe and serializes concurrent copy()', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'fresta-ctx-pw-retry-'))
  const clip = { text: '' }
  let failRead = false
  let writeGate: PromiseWithResolvers<undefined> | null = null
  let writeStarted: PromiseWithResolvers<undefined> | null = null
  const writeStarts: string[] = []
  const writes: string[] = []
  const clipboard = {
    readText: () =>
      failRead ? Promise.reject(new Error('clip fail')) : Promise.resolve(clip.text),
    writeText: async (text: string) => {
      writeStarts.push(text)
      if (writeGate) {
        const current = writeGate
        writeGate = null
        writeStarted?.resolve(undefined)
        writeStarted = null
        await current.promise
      }
      clip.text = text
      writes.push(text)
    },
  }
  const profile = makeProfile(DEFAULT_PROFILE_ID, dir, clipboard, () => Promise.resolve(true))
  t.after(() => {
    failRead = false
    profile.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  const login1 = await profile.vault.save({
    origin: 'https://one.test',
    name: 'one',
    username: 'one@test',
    kind: 'password',
    password: 'pw-one-secret',
    code: '',
  })
  const login2 = await profile.vault.save({
    origin: 'https://two.test',
    name: 'two',
    username: 'two@test',
    kind: 'password',
    password: 'pw-two-secret',
    code: '',
  })

  // Failed clear() keeps hasCopied true and wipes on retry.
  assert.equal(await profile.passwords.copy(login1.id, 'win'), true)
  failRead = true
  await assert.rejects(() => profile.passwords.clear(), /clip fail/)
  assert.equal(profile.passwords.hasCopied, true)
  assert.equal(clip.text, 'pw-one-secret')
  failRead = false
  await profile.passwords.clear()
  assert.equal(clip.text, '')
  assert.equal(profile.passwords.hasCopied, false)

  // Failed race-abort wipe in copy() retains secret so clear() and subsequent retries wipe it.
  const abortGate = Promise.withResolvers<undefined>()
  const abortStarted = Promise.withResolvers<undefined>()
  writeGate = abortGate
  writeStarted = abortStarted
  const racedCopy = profile.passwords.copy(login1.id, 'win')
  await abortStarted.promise
  failRead = true
  const racedClear = profile.passwords.clear()
  abortGate.resolve(undefined)
  assert.equal(await racedCopy, false)
  await assert.rejects(() => racedClear, /clip fail/)
  assert.equal(clip.text, 'pw-one-secret')
  assert.equal(profile.passwords.hasCopied, true)
  failRead = false
  await profile.passwords.clear()
  assert.equal(clip.text, '')
  assert.equal(profile.passwords.hasCopied, false)

  // Concurrent copy() calls serialize writes in order without reordering.
  writeStarts.length = 0
  writes.length = 0
  const seqGate = Promise.withResolvers<undefined>()
  const seqStarted = Promise.withResolvers<undefined>()
  writeGate = seqGate
  writeStarted = seqStarted
  const copy1 = profile.passwords.copy(login1.id, 'win')
  const copy2 = profile.passwords.copy(login2.id, 'win')
  await seqStarted.promise
  await Promise.resolve()
  await Promise.resolve()
  assert.deepEqual(writeStarts, ['pw-one-secret'])
  seqGate.resolve(undefined)
  assert.deepEqual(await Promise.all([copy1, copy2]), [true, true])
  assert.deepEqual(writeStarts, ['pw-one-secret', 'pw-two-secret'])
  assert.deepEqual(writes, ['pw-one-secret', 'pw-two-secret'])
  assert.equal(clip.text, 'pw-two-secret')
  await profile.passwords.clear()
  assert.equal(clip.text, '')
  assert.equal(profile.passwords.hasCopied, false)
})

void test('ProfileContext.dispose runs savedTabs.finish while tools.holdsGiven is still intact', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'fresta-ctx-dispose-order-'))
  const clip = { readText: () => Promise.resolve(''), writeText: () => Promise.resolve() }
  const profile = makeProfile(DEFAULT_PROFILE_ID, dir, clip, () => Promise.resolve(true))
  t.after(() => {
    profile.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  profile.savePreferences({ startWith: 'tabs' })
  const given = new Set(['top-secret-pw'])
  let toolsDisposed = false
  const tools = {
    holdsGiven: (text: string) => [...given].some((secret) => text.includes(secret)),
    dispose: () => {
      toolsDisposed = true
      given.clear()
    },
  }
  profile.attachTools(tools)
  const openTabs = [
    {
      url: 'https://safe.test/',
      title: 'Safe',
      icon: '',
      accountId: null,
      back: [],
      forward: [],
    },
    {
      url: 'https://leak.test/?pw=top-secret-pw',
      title: 'Leak',
      icon: '',
      accountId: null,
      back: [],
      forward: [],
    },
  ]
  profile.bindHost({
    getSavedSession: () => ({
      tabs: openTabs.filter((tab) => !tools.holdsGiven(`${tab.url} ${tab.title}`)),
      active: 0,
    }),
  })

  profile.dispose()
  assert.equal(toolsDisposed, true)
  assert.deepEqual(
    profile.savedTabs.read().tabs.map((tab) => tab.url),
    ['https://safe.test/'],
  )
})

void test('ProfileContext.flush preserves tabs.json when no live window exists and accepts an explicit snapshot', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'fresta-ctx-saved-tabs-preserve-'))
  const clip = { readText: () => Promise.resolve(''), writeText: () => Promise.resolve() }
  const profileA = makeProfile(DEFAULT_PROFILE_ID, dir, clip, () => Promise.resolve(true))
  t.after(() => {
    profileA.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  // Closing the last window normally saves its explicit live snapshot even if focusedOrLast is null.
  profileA.bindHost({ getSavedSession: () => null })
  profileA.flush({
    savedSession: {
      tabs: [
        {
          url: 'https://keep.test/',
          title: 'Keep',
          icon: '',
          accountId: null,
          back: [],
          forward: [],
        },
      ],
      active: 0,
    },
  })
  assert.deepEqual(
    profileA.savedTabs.read().tabs.map((tab) => tab.url),
    ['https://keep.test/'],
  )

  // Abnormal window.destroy() skipping onWillClose must not overwrite existing tabs.json with empty.
  const profileB = makeProfile(DEFAULT_PROFILE_ID, dir, clip, () => Promise.resolve(true))
  t.after(() => {
    profileB.dispose()
  })
  profileB.bindHost({ getSavedSession: () => null })
  profileB.history.add('https://keep.test/', 'Keep', null)
  profileB.flush({ saveTabs: false })
  profileB.dispose()
  assert.deepEqual(
    profileB.savedTabs.read().tabs.map((tab) => tab.url),
    ['https://keep.test/'],
  )
  assert.equal(profileB.history.list('', 'all').length, 1)
})

void test('Permissions.answer guards cancelled persistent prompts and forgetSession ignores unwatched sessions', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'fresta-ctx-perm-cancel-'))
  const clip = { readText: () => Promise.resolve(''), writeText: () => Promise.resolve() }
  const persistent = makeSession(true)
  const page = makePage(persistent)
  const gates = [Promise.withResolvers<boolean>(), Promise.withResolvers<boolean>()]
  let callIndex = 0
  const profile = makeProfile(
    DEFAULT_PROFILE_ID,
    dir,
    clip,
    () => Promise.resolve(true),
    [page],
    () => gates[callIndex++]?.promise ?? Promise.resolve(true),
  )
  t.after(() => {
    profile.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  const currentPrompt = () => profile.permissions.prompt
  profile.permissions.watch(persistent)

  // Persistent prompt dropped via navigation during systemAllows() must NOT persist an 'always' rule.
  let droppedGranted: boolean | null = null
  persistent.requestHandler?.(
    page,
    'media',
    (allowed) => {
      droppedGranted = allowed
    },
    { requestingUrl: 'https://drop.test', mediaTypes: ['video'] },
  )
  const dropId = currentPrompt()?.id
  assert.ok(dropId !== undefined)
  const dropAnswer = profile.permissions.answer(dropId, 'always')
  page.emit('did-navigate')
  assert.equal(droppedGranted, false)
  gates[0]?.resolve(true)
  await dropAnswer
  assert.equal(profile.permissions.rules.length, 0)
  assert.equal(existsSync(join(dir, 'permissions.json')), false)

  // Persistent prompt cancelled via forgetSession() + immediate re-watch() during systemAllows() must NOT persist.
  let rewatchedGranted: boolean | null = null
  persistent.requestHandler?.(
    page,
    'media',
    (allowed) => {
      rewatchedGranted = allowed
    },
    { requestingUrl: 'https://rewatch.test', mediaTypes: ['video'] },
  )
  const rewatchId = currentPrompt()?.id
  assert.ok(rewatchId !== undefined)
  const rewatchAnswer = profile.permissions.answer(rewatchId, 'always')
  profile.permissions.forgetSession(persistent)
  assert.equal(rewatchedGranted, false)
  assertDeniesAll(persistent, page)
  profile.permissions.watch(persistent)
  gates[1]?.resolve(true)
  await rewatchAnswer
  assert.equal(profile.permissions.rules.length, 0)
  assert.equal(existsSync(join(dir, 'permissions.json')), false)

  // forgetSession() ignores unwatched/foreign sessions without touching their handlers.
  const foreign = makeSession(true)
  const foreignCheck: NonNullable<FakeSession['checkHandler']> = () => true
  const foreignRequest: NonNullable<FakeSession['requestHandler']> = (_w, _p, cb) => {
    cb(true)
  }
  foreign.setPermissionCheckHandler(foreignCheck)
  foreign.setPermissionRequestHandler(foreignRequest)
  profile.permissions.forgetSession(foreign)
  assert.equal(foreign.checkHandler, foreignCheck)
  assert.equal(foreign.requestHandler, foreignRequest)
})

void test('Downloads.dispose and History.dispose stay disposed even if flush throws', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'fresta-ctx-dispose-throw-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  // History.dispose() throws on unwritable path but still marks disposed and clears timer.
  const historyPath = join(dir, 'history.json')
  const history = new History(historyPath, () => undefined)
  history.add('https://first.test', 'First', null)
  mkdirSync(historyPath)
  assert.throws(() => {
    history.dispose()
  })
  const historyVersion = history.version
  history.add('https://after-dispose.test', 'After', null)
  assert.equal(history.version, historyVersion)
  assert.equal(history.list('', 'all').length, 1)
  history.dispose()

  // Downloads.dispose() throws on unwritable path but still marks disposed and clears timers/maps.
  const downloadsPath = join(dir, 'downloads.json')
  const downloads = new Downloads(downloadsPath, () => undefined, {
    agentFolder: () => join(dir, 'dl-agent'),
    userDownloadsFolder: () => join(dir, 'dl-user'),
    mayDownload: () => true,
    heldFolder: join(dir, 'dl-held'),
    askWhereToSave: () => true,
    openPath: () => Promise.resolve(''),
    showItemInFolder: () => undefined,
    writeClipboard: () => Promise.resolve(),
  })
  let onWillDownload:
    ((event: unknown, item: LiveDownload, page: null | undefined) => void) | undefined
  const dlSession: DownloadSession = {
    on: (_event, listener) => {
      onWillDownload = listener
    },
    isPersistent: () => true,
    downloadURL: () => undefined,
  }
  downloads.watch(dlSession, {
    ofMove: () => undefined,
    isGiven: () => false,
    now: () => ({ by: 'person' }),
  })
  const item: LiveDownload = {
    on: () => undefined,
    once: () => undefined,
    getFilename: () => 'report.pdf',
    getURL: () => 'https://files.test/report.pdf',
    getSavePath: () => join(dir, 'report.pdf'),
    setSavePath: () => undefined,
    getReceivedBytes: () => 10,
    getTotalBytes: () => 100,
    getMimeType: () => 'application/pdf',
    getInitiatorOrigin: () => 'https://files.test',
    isPaused: () => false,
    canResume: () => false,
    pause: () => undefined,
    resume: () => undefined,
    cancel: () => undefined,
  }
  onWillDownload?.({}, item, null)
  mkdirSync(downloadsPath)
  assert.throws(() => {
    downloads.dispose()
  })
  const downloadsVersion = downloads.version
  downloads.remove(1)
  downloads.clearFinished()
  assert.equal(downloads.version, downloadsVersion)
  assert.equal(downloads.list().length, 1)
  downloads.dispose()
})

void test('the old copy of the accounts goes before the upload rules of 1.1.0 rewrite the file', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fresta-ctx-old-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })
  // As an install of 1.1.0 left it: the copy it made, and a site that files may go to.
  const dataDir = join(root, 'profiles', 'default')
  mkdirSync(dataDir, { recursive: true })
  const accounts = await cipher.encrypt(JSON.stringify({ version: 1, logins: [] }))
  writeFileSync(join(root, 'accounts'), accounts)
  writeFileSync(join(dataDir, 'accounts'), accounts)
  const rule = { origin: 'https://docs.example', permission: 'files', app: '', answer: 'always' }
  writeFileSync(join(dataDir, 'permissions.json'), JSON.stringify([rule]))
  const oldCopies = new LegacyCopies(root, dataDir, { migratedNow: false })
  const profile = makeProfile(
    DEFAULT_PROFILE_ID,
    dataDir,
    { readText: () => Promise.resolve(''), writeText: () => Promise.resolve() },
    () => Promise.resolve(false),
    [],
    () => Promise.resolve(true),
    oldCopies,
  )
  t.after(() => {
    profile.dispose()
  })
  await profile.settleAccounts()
  assert.equal(existsSync(join(root, 'accounts')), false)
  assert.equal(profile.vault.isSiteAllowed(rule.origin, 'upload'), true)
})
