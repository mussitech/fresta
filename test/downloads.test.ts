import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import {
  readdirSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os, { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { freePath } from '../src/main/agents/downloads.ts'
import { markDownload } from '../src/main/agents/quarantine.ts'
import { AgentList } from '../src/main/agents/agents.ts'
import { AppContext } from '../src/main/app-context.ts'
import { authorOf, type Author, type PageAuthors } from '../src/main/download-starts.ts'
import { ProfileContext } from '../src/main/profile-context.ts'
import {
  Downloads,
  isViewingDownloads,
  type AskedDownload,
  type DownloadAgent,
  type DownloadDeps,
  type DownloadPage,
  type DownloadSession,
  type DownloadsViewWindow,
  type LiveDownload,
} from '../src/main/downloads.ts'
import {
  DOWNLOADS_POPOVER_EDGE,
  DOWNLOADS_POPOVER_GAP,
  DOWNLOADS_POPOVER_GUTTER,
  DOWNLOADS_POPOVER_MAX_HEIGHT,
  DOWNLOADS_POPOVER_TOP_GUTTER,
  DOWNLOADS_POPOVER_WIDTH,
  downloadsPopoverBounds,
  sanitizeDownloadUrl,
} from '../src/shared/downloads.ts'
import { MARKED, markOf, marked } from './mark.ts'
import { readSettings, writeSettings } from '../src/main/settings-file.ts'
import { formatCompactTime, formatFullDateTime } from '../src/renderer/time.ts'
import { DEFAULT_SETTINGS, parseSettings } from '../src/shared/settings.ts'
import { settingsSectionOf } from '../src/shared/settings-screens.ts'
import { TOOLBAR_HEIGHT } from '../src/shared/types.ts'

const person: Author = { by: 'person' }
/** A page no agent sent anywhere. */
const driven = (now: PageAuthors['now']): PageAuthors => ({
  ofMove: () => undefined,
  now,
  isGiven: () => false,
})
const claude = { client: 'claude-code', folder: '~/shop', name: 'claude', connected: true }

class FakeDownload implements LiveDownload {
  filename: string
  url: string
  savePath: string
  receivedBytes: number
  totalBytes: number
  mimeType: string
  initiatorOrigin: string
  userGesture: boolean
  paused: boolean
  resumable: boolean
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted' = 'progressing'
  setSavePathCalls: string[] = []
  #updated: ((event: unknown, state: 'progressing' | 'interrupted') => void)[] = []
  #done: ((event: unknown, state: 'completed' | 'cancelled' | 'interrupted') => void)[] = []

  constructor(init: {
    filename: string
    url: string
    savePath?: string
    receivedBytes?: number
    totalBytes?: number
    mimeType?: string
    initiatorOrigin?: string
    userGesture?: boolean
    paused?: boolean
    resumable?: boolean
  }) {
    this.filename = init.filename
    this.url = init.url
    this.savePath = init.savePath ?? ''
    this.receivedBytes = init.receivedBytes ?? 0
    this.totalBytes = init.totalBytes ?? 0
    this.mimeType = init.mimeType ?? 'application/octet-stream'
    this.initiatorOrigin = init.initiatorOrigin ?? ''
    this.userGesture = init.userGesture ?? false
    this.paused = init.paused ?? false
    this.resumable = init.resumable ?? true
  }

  on(
    _event: 'updated',
    listener: (event: unknown, state: 'progressing' | 'interrupted') => void,
  ): void {
    this.#updated.push(listener)
  }

  once(
    _event: 'done',
    listener: (event: unknown, state: 'completed' | 'cancelled' | 'interrupted') => void,
  ): void {
    this.#done.push(listener)
  }

  hasUserGesture(): boolean {
    return this.userGesture
  }

  getFilename(): string {
    return this.filename
  }

  getURL(): string {
    return this.url
  }

  getSavePath(): string {
    return this.savePath
  }

  setSavePath(path: string): void {
    this.setSavePathCalls.push(path)
    this.savePath = path
  }

  getReceivedBytes(): number {
    return this.receivedBytes
  }

  getTotalBytes(): number {
    return this.totalBytes
  }

  getMimeType(): string {
    return this.mimeType
  }

  getInitiatorOrigin(): string {
    return this.initiatorOrigin
  }

  isPaused(): boolean {
    return this.paused
  }

  canResume(): boolean {
    return this.resumable
  }

  pause(): void {
    this.paused = true
  }

  resume(): void {
    this.paused = false
  }

  cancel(): void {
    this.finish('cancelled')
  }

  getState(): 'progressing' | 'completed' | 'cancelled' | 'interrupted' {
    return this.state
  }

  emitUpdated(state: 'progressing' | 'interrupted' = 'progressing'): void {
    for (const listener of [...this.#updated]) listener({}, state)
  }

  finish(state: 'completed' | 'cancelled' | 'interrupted'): void {
    if (this.state !== 'progressing') return
    this.state = state
    const listeners = this.#done
    this.#done = []
    for (const listener of listeners) listener({}, state)
  }
}

class FakeSession implements DownloadSession {
  readonly #persistent: boolean
  readonly downloadedUrls: string[] = []
  #listeners: ((
    event: unknown,
    item: LiveDownload,
    page: DownloadPage | null | undefined,
  ) => void)[] = []

  constructor(persistent = true) {
    this.#persistent = persistent
  }

  on(
    _event: 'will-download',
    listener: (event: unknown, item: LiveDownload, page: DownloadPage | null | undefined) => void,
  ): void {
    this.#listeners.push(listener)
  }

  isPersistent(): boolean {
    return this.#persistent
  }

  downloadURL(url: string): void {
    this.downloadedUrls.push(url)
  }

  emit(item: LiveDownload, page: DownloadPage | null | undefined): void {
    for (const listener of this.#listeners) listener({}, item, page)
  }

  get listenerCount(): number {
    return this.#listeners.length
  }
}

function makeDeps(
  agentFolder: string,
  options?: {
    userDownloadsFolder?: string
    askWhereToSave?: boolean
    isViewingDownloads?: () => boolean
  },
): {
  deps: DownloadDeps
  opened: string[]
  shown: string[]
  copied: string[]
  humanStarted: number[]
} {
  const opened: string[] = []
  const shown: string[] = []
  const copied: string[] = []
  const humanStarted: number[] = []
  const userDownloadsFolder = options?.userDownloadsFolder ?? join(agentFolder, '..')
  const ask = options?.askWhereToSave ?? false
  return {
    opened,
    shown,
    copied,
    humanStarted,
    deps: {
      agentFolder: () => agentFolder,
      userDownloadsFolder: () => userDownloadsFolder,
      mayDownload: () => true,
      heldFolder: join(userDownloadsFolder, 'held'),
      askWhereToSave: () => ask,
      ...(options?.isViewingDownloads ? { isViewingDownloads: options.isViewingDownloads } : {}),
      onHumanDownloadStart: (pageId) => {
        humanStarted.push(pageId)
      },
      openPath: (path) => {
        opened.push(path)
        return Promise.resolve('')
      },
      showItemInFolder: (path) => {
        shown.push(path)
      },
      writeClipboard: (text) => {
        copied.push(text)
        return Promise.resolve()
      },
    },
  }
}

void test('sanitizeDownloadUrl and fresta://downloads address', () => {
  assert.equal(
    sanitizeDownloadUrl(' https://ana:secret@files.test/a.zip?ok=1 '),
    'https://files.test/a.zip?ok=1',
  )
  assert.equal(sanitizeDownloadUrl('http://files.test/doc.pdf'), 'http://files.test/doc.pdf')
  assert.equal(sanitizeDownloadUrl('blob:https://files.test/1234'), '')
  assert.equal(sanitizeDownloadUrl('data:text/plain;base64,SGk='), '')
  assert.equal(sanitizeDownloadUrl('file:///etc/passwd'), '')
  assert.equal(sanitizeDownloadUrl('not a url'), '')

  assert.equal(settingsSectionOf('fresta://downloads'), 'library/downloads')
  assert.equal(settingsSectionOf('fresta://settings/downloads'), 'library/downloads')
})

void test('freePath sanitizes filenames and avoids disk, symlink, and case-insensitive collisions', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'fresta-free-'))
  t.after(() => {
    rmSync(folder, { recursive: true, force: true })
  })
  const reserved = new Set<string>()
  const first = freePath(folder, 'report.pdf', reserved)
  assert.equal(first, join(folder, 'report.pdf'))
  reserved.add(first)
  const second = freePath(folder, 'report.pdf', reserved)
  assert.equal(second, join(folder, 'report 2.pdf'))
  writeFileSync(second, 'ok')
  reserved.delete(second)
  const third = freePath(folder, 'report.pdf', reserved)
  assert.equal(third, join(folder, 'report 3.pdf'))

  // Path traversal, control chars, hidden dotfiles, and empty names are neutralized.
  assert.equal(freePath(folder, '../../escape.txt', reserved), join(folder, 'escape.txt'))
  assert.equal(freePath(folder, '..\\..\\win-escape.txt', reserved), join(folder, 'win-escape.txt'))
  assert.equal(freePath(folder, 'a\0.pdf', reserved), join(folder, 'a.pdf'))
  assert.equal(freePath(folder, 'a\x01\x1f\x7fb.txt', reserved), join(folder, 'ab.txt'))
  assert.equal(freePath(folder, '..', reserved), join(folder, 'download'))
  assert.equal(freePath(folder, '.', reserved), join(folder, 'download'))
  assert.equal(freePath(folder, '/', reserved), join(folder, 'download'))
  assert.equal(freePath(folder, '.env', reserved), join(folder, 'env'))
  assert.equal(freePath(folder, 'notes. . . ', reserved), join(folder, 'notes'))
  assert.equal(freePath(folder, '', reserved), join(folder, 'download'))

  // Overlong (>255 byte) ASCII and multi-byte names stay <= 200 UTF-8 bytes and keep extension.
  const longAscii = freePath(folder, `${'a'.repeat(260)}.pdf`, reserved)
  assert.ok(Buffer.byteLength(basename(longAscii), 'utf8') <= 200)
  assert.ok(longAscii.endsWith('.pdf'))
  reserved.add(longAscii)
  const longAsciiSecond = freePath(folder, `${'a'.repeat(260)}.pdf`, reserved)
  assert.ok(Buffer.byteLength(basename(longAsciiSecond), 'utf8') <= 200)
  assert.ok(longAsciiSecond.endsWith(' 2.pdf'))

  const longUnicode = freePath(folder, `${'é'.repeat(150)}.pdf`, reserved)
  assert.ok(Buffer.byteLength(basename(longUnicode), 'utf8') <= 200)
  assert.ok(longUnicode.endsWith('.pdf'))

  // Case-insensitive reservation prevents APFS/NTFS races.
  const caseReserved = new Set<string>([join(folder, 'Invoice.pdf')])
  assert.equal(freePath(folder, 'invoice.pdf', caseReserved), join(folder, 'invoice 2.pdf'))

  // Dangling symlinks count as occupied so downloads never clobber or follow them.
  symlinkSync(join(folder, 'missing-target'), join(folder, 'dangling.pdf'))
  assert.equal(freePath(folder, 'dangling.pdf', new Set()), join(folder, 'dangling 2.pdf'))
})

void test('persists 0o600, marks stale active interrupted, and recovers damaged JSON', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'fresta-dl-'))
  t.after(() => {
    rmSync(folder, { recursive: true, force: true })
  })
  const storePath = join(folder, 'downloads.json')
  const { deps } = makeDeps(join(folder, 'agent'))
  const session = new FakeSession()
  const downloads = new Downloads(storePath, () => undefined, deps)
  downloads.watch(
    session,
    driven(() => person),
  )
  downloads.watch(
    session,
    driven(() => person),
  )
  assert.equal(session.listenerCount, 1)

  const active = new FakeDownload({
    filename: 'video.mp4',
    url: 'https://user:pass@cdn.test/video.mp4',
    receivedBytes: 500,
    totalBytes: 1000,
    initiatorOrigin: 'https://app.test',
  })
  const paused = new FakeDownload({
    filename: 'iso.img',
    url: 'blob:https://app.test/abc',
    receivedBytes: 200,
    totalBytes: 400,
    paused: true,
    initiatorOrigin: 'https://app.test',
  })
  session.emit(active, { id: 1, isDestroyed: () => false, getURL: () => 'https://app.test/page' })
  session.emit(paused, { id: 2, isDestroyed: () => true, getURL: () => 'https://never.test' })
  downloads.flush()

  if (process.platform !== 'win32') {
    assert.equal(statSync(storePath).mode & 0o777, 0o600)
  }
  assert.doesNotMatch(readFileSync(storePath, 'utf8'), /pass/)
  assert.doesNotMatch(readFileSync(storePath, 'utf8'), /blob:/)

  const restarted = new Downloads(storePath, () => undefined, deps)
  const items = restarted.list()
  assert.equal(items.length, 2)
  const [first, second] = items
  assert.ok(first)
  assert.ok(second)
  assert.equal(first.filename, 'iso.img')
  assert.equal(first.state, 'interrupted')
  assert.equal(first.url, '')
  assert.equal(first.origin, 'https://app.test')
  assert.equal(second.filename, 'video.mp4')
  assert.equal(second.state, 'interrupted')
  assert.equal(second.url, 'https://cdn.test/video.mp4')

  writeFileSync(storePath, '{"broken":[')
  assert.deepEqual(new Downloads(storePath, () => undefined, deps).list(), [])

  writeFileSync(
    storePath,
    JSON.stringify([
      null,
      123,
      { id: 0, filename: 'bad.bin', state: 'completed' },
      { id: 1, filename: 'ok.bin', state: 'progressing', url: 'https://a:b@ok.test/ok.bin' },
      { id: 1, filename: 'dup.bin', state: 'completed' },
      { id: 2, filename: 'bad-state.bin', state: 'unknown' },
    ]),
  )
  const cleaned = new Downloads(storePath, () => undefined, deps).list()
  assert.equal(cleaned.length, 1)
  const [kept] = cleaned
  assert.ok(kept)
  assert.equal(kept.state, 'interrupted')
  assert.equal(kept.url, 'https://ok.test/ok.bin')
})

void test('caps at 200 items, computes summary, and manages active vs finished', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'fresta-dl-ops-'))
  t.after(() => {
    rmSync(folder, { recursive: true, force: true })
  })
  const storePath = join(folder, 'downloads.json')
  const { deps, opened, shown, copied } = makeDeps(join(folder, 'agent'), {
    askWhereToSave: true,
  })
  const session = new FakeSession()
  const downloads = new Downloads(storePath, () => undefined, deps)
  downloads.watch(
    session,
    driven(() => person),
  )

  for (let i = 1; i <= 205; i++) {
    const file = new FakeDownload({
      filename: `file-${i}.txt`,
      url: `https://files.test/${i}.txt`,
      totalBytes: 100,
    })
    session.emit(file, null)
    file.receivedBytes = 100
    file.finish('completed')
  }
  assert.equal(downloads.list().length, 200)
  assert.equal(downloads.list()[0]?.filename, 'file-205.txt')
  assert.equal(downloads.list().at(-1)?.filename, 'file-6.txt')
  const completedAt = downloads.summary().latestCompletedAt
  assert.equal(typeof completedAt, 'number')
  assert.deepEqual(downloads.summary(), {
    active: 0,
    progress: null,
    count: 200,
    unseen: 200,
    latestCompletedAt: completedAt,
  })

  const dlA = new FakeDownload({
    filename: 'a.bin',
    url: 'https://files.test/a.bin',
    receivedBytes: 50,
    totalBytes: 100,
  })
  const dlB = new FakeDownload({
    filename: 'b.bin',
    url: 'https://files.test/b.bin',
    receivedBytes: 150,
    totalBytes: 300,
  })
  session.emit(dlA, null)
  session.emit(dlB, null)
  assert.deepEqual(downloads.summary(), {
    active: 2,
    progress: 0.5,
    count: 200,
    unseen: 198,
    latestCompletedAt: completedAt,
  })

  const idB = downloads.list()[0]?.id ?? -1
  const idA = downloads.list()[1]?.id ?? -1

  downloads.pause(idA)
  assert.equal(downloads.list().find((item) => item.id === idA)?.state, 'paused')
  assert.equal(dlA.isPaused(), true)
  dlA.resumable = false
  downloads.resume(idA)
  assert.equal(downloads.list().find((item) => item.id === idA)?.state, 'paused')
  dlA.resumable = true
  downloads.resume(idA)
  assert.equal(downloads.list().find((item) => item.id === idA)?.state, 'progressing')
  assert.equal(dlA.isPaused(), false)

  // Unknown-size active item makes combined progress indeterminate (null).
  const dlUnknown = new FakeDownload({
    filename: 'stream.bin',
    url: 'blob:https://files.test/stream',
    receivedBytes: 40,
    totalBytes: 0,
  })
  session.emit(dlUnknown, null)
  assert.deepEqual(downloads.summary(), {
    active: 3,
    progress: null,
    count: 200,
    unseen: 197,
    latestCompletedAt: completedAt,
  })
  const idUnknown = downloads.list()[0]?.id ?? -1

  // Retry is refused while a download is active/live; remove() cancels live item.
  assert.equal(downloads.list().find((item) => item.id === idA)?.canRetry, false)
  assert.equal(
    downloads.retry(idA, () => session),
    false,
  )
  assert.deepEqual(session.downloadedUrls, [])

  assert.equal(
    downloads.retry(idUnknown, () => session),
    false,
  )
  downloads.remove(idUnknown)
  assert.equal(dlUnknown.getState(), 'cancelled')
  assert.equal(
    downloads.list().some((item) => item.id === idUnknown),
    false,
  )

  // clearFinished() keeps active (progressing + paused) items only.
  downloads.pause(idB)
  downloads.clearFinished()
  const remaining = downloads.list()
  assert.deepEqual(
    remaining.map((item) => item.id),
    [idB, idA],
  )
  assert.deepEqual(downloads.summary(), {
    active: 2,
    progress: 0.5,
    count: 2,
    unseen: 0,
    latestCompletedAt: completedAt,
  })

  // Person download: never calls setSavePath, tracks savePath on updated and live exists on done.
  const savedFile = join(folder, 'renamed-a.bin')
  writeFileSync(savedFile, 'data')
  dlA.savePath = savedFile
  dlA.receivedBytes = 75
  dlA.emitUpdated('progressing')
  const updatedA = downloads.list().find((item) => item.id === idA)
  assert.ok(updatedA)
  assert.equal(updatedA.filename, 'renamed-a.bin')
  assert.equal(updatedA.savePath, savedFile)
  assert.equal(updatedA.receivedBytes, 75)
  dlA.receivedBytes = 100
  dlA.finish('completed')
  await marked()
  assert.deepEqual(dlA.setSavePathCalls, [])
  const completedA = downloads.list().find((item) => item.id === idA)
  assert.ok(completedA)
  assert.equal(completedA.filename, 'renamed-a.bin')
  assert.equal(completedA.exists, true)

  await downloads.open(idA)
  downloads.showInFolder(idA)
  await downloads.copyLink(idA)
  assert.deepEqual(opened, [savedFile])
  assert.deepEqual(shown, [savedFile])
  assert.deepEqual(copied, ['https://files.test/a.bin'])

  assert.equal(
    downloads.retry(idA, () => session),
    true,
  )
  assert.deepEqual(session.downloadedUrls, ['https://files.test/a.bin'])

  rmSync(savedFile)
  assert.equal(downloads.list().find((item) => item.id === idA)?.exists, false)
  await downloads.open(idA)
  assert.equal(opened.length, 1)

  downloads.cancel(idB)
  downloads.flush()
})

void test('a file of a page given to the person is not handed to the agent', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'fresta-dl-given-'))
  t.after(() => {
    rmSync(folder, { recursive: true, force: true })
  })
  const { deps } = makeDeps(join(folder, 'Fresta'))
  const added: string[] = []
  const agent: DownloadAgent = {
    id: 'agent-1',
    ...claude,
    refuseDownload: () => undefined,
    title: 'Claude',
    log: () => undefined,
    addDownload: (path) => {
      added.push(path)
    },
  }
  const session = new FakeSession()
  const downloads = new Downloads(join(folder, 'downloads.json'), () => undefined, deps)
  downloads.watch(session, {
    ...driven(() => authorOf(agent.id, () => agent)),
    isGiven: (pageId) => pageId === 7,
  })
  const [given, kept] = [7, 8].map((id) => {
    const item = new FakeDownload({ filename: `${id}.csv`, url: `https://app.test/${id}.csv` })
    session.emit(item, { id, isDestroyed: () => false, getURL: () => 'https://app.test' })
    writeFileSync(item.savePath, 'a,b')
    item.finish('completed')
    return item
  })
  await marked()

  assert.ok(given && kept)
  assert.deepEqual(added, [realpathSync(kept.savePath)])
  downloads.dispose()
})

void test('agent downloads preserve auto-save, dedup, logging, and addDownload', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'fresta-dl-agent-'))
  t.after(() => {
    rmSync(folder, { recursive: true, force: true })
  })
  const agentFolder = join(folder, 'Fresta')
  const { deps } = makeDeps(agentFolder)
  const logs: string[] = []
  const added: string[] = []
  const agent: DownloadAgent = {
    id: 'agent-1',
    ...claude,
    refuseDownload: () => undefined,
    title: 'Claude',
    log: (_kind, text) => {
      logs.push(text)
    },
    addDownload: (path) => {
      added.push(path)
    },
  }
  const session = new FakeSession()
  const downloads = new Downloads(join(folder, 'downloads.json'), () => undefined, deps)
  downloads.watch(
    session,
    driven((pageId) => authorOf(pageId === 7 ? agent.id : undefined, () => agent)),
  )

  const one = new FakeDownload({ filename: 'export.csv', url: 'https://app.test/1.csv' })
  const two = new FakeDownload({ filename: 'export.csv', url: 'https://app.test/2.csv' })
  const page: DownloadPage = { id: 7, isDestroyed: () => false, getURL: () => 'https://app.test' }
  session.emit(one, page)
  session.emit(two, page)

  assert.equal(one.savePath, join(agentFolder, 'export.csv'))
  assert.equal(two.savePath, join(agentFolder, 'export 2.csv'))

  writeFileSync(one.savePath, 'a,b\n1,2\n')
  one.finish('completed')
  two.finish('interrupted')
  await marked()

  assert.deepEqual(added, [realpathSync(one.savePath)])
  assert.equal(logs.length, 2)
  assert.match(logs[0] ?? '', /export\.csv/)
  assert.match(logs[1] ?? '', /export\.csv/)
  assert.equal(downloads.list()[0]?.agent, 'Claude')
  downloads.flush()
})

void test('session-aware retry isolates private tabs and routes account partitions', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'fresta-dl-session-'))
  t.after(() => {
    rmSync(folder, { recursive: true, force: true })
  })
  const storePath = join(folder, 'downloads.json')
  const { deps } = makeDeps(join(folder, 'agent'))
  const defaultSession = new FakeSession(true)
  const accountSession = new FakeSession(true)
  const privateSession = new FakeSession(false)
  const downloads = new Downloads(storePath, () => undefined, deps)
  downloads.watch(
    defaultSession,
    driven(() => person),
    'persist:default',
  )
  downloads.watch(
    accountSession,
    driven(() => person),
    'persist:account-work',
  )
  downloads.watch(
    privateSession,
    driven(() => person),
    'apart-private-123',
  )

  const privateItem = new FakeDownload({
    filename: 'secret.pdf',
    url: 'https://secret.test/secret.pdf',
  })
  privateSession.emit(privateItem, null)
  privateItem.finish('interrupted')
  const privateId = downloads.list()[0]?.id ?? -1

  const accountItem = new FakeDownload({
    filename: 'report.pdf',
    url: 'https://work.test/report.pdf',
  })
  accountSession.emit(accountItem, null)
  accountItem.finish('interrupted')
  const accountId = downloads.list()[0]?.id ?? -1

  // While private session is open, retry runs on that exact session (not default).
  assert.equal(downloads.list().find((item) => item.id === privateId)?.canRetry, true)
  assert.equal(
    downloads.retry(privateId, () => defaultSession),
    true,
  )
  assert.deepEqual(privateSession.downloadedUrls, ['https://secret.test/secret.pdf'])
  assert.deepEqual(defaultSession.downloadedUrls, [])

  // Account download retries on its account session, not default.
  assert.equal(
    downloads.retry(accountId, () => defaultSession),
    true,
  )
  assert.deepEqual(accountSession.downloadedUrls, ['https://work.test/report.pdf'])
  assert.deepEqual(defaultSession.downloadedUrls, [])

  // Once private session ends, retry is refused and never falls back to default.
  downloads.forgetSession(privateSession)
  assert.equal(downloads.list().find((item) => item.id === privateId)?.canRetry, false)
  assert.equal(
    downloads.retry(privateId, () => defaultSession),
    false,
  )
  assert.deepEqual(defaultSession.downloadedUrls, [])

  downloads.flush()
  const storedRaw = readFileSync(storePath, 'utf8')
  assert.doesNotMatch(storedRaw, /apart-/)
  assert.match(storedRaw, /persist:account-work/)

  // After restart, private retry stays refused; account retry resolves its own partition.
  const restarted = new Downloads(storePath, () => undefined, deps)
  assert.equal(restarted.list().find((item) => item.id === privateId)?.canRetry, false)
  assert.equal(restarted.list().find((item) => item.id === accountId)?.canRetry, true)

  const restartedDefault = new FakeSession(true)
  const restartedAccount = new FakeSession(true)
  const requestedPartitions: (string | null)[] = []
  const resolveSession = (partition: string | null): DownloadSession => {
    requestedPartitions.push(partition)
    return partition === 'persist:account-work' ? restartedAccount : restartedDefault
  }

  assert.equal(restarted.retry(privateId, resolveSession), false)
  assert.deepEqual(requestedPartitions, [])
  assert.deepEqual(restartedDefault.downloadedUrls, [])

  assert.equal(restarted.retry(accountId, resolveSession), true)
  assert.deepEqual(requestedPartitions, ['persist:account-work'])
  assert.deepEqual(restartedAccount.downloadedUrls, ['https://work.test/report.pdf'])
  assert.deepEqual(restartedDefault.downloadedUrls, [])
})

void test('resumable interrupted downloads stay in-flight on clearFinished and resume', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'fresta-dl-resume-'))
  t.after(() => {
    rmSync(folder, { recursive: true, force: true })
  })
  const { deps } = makeDeps(join(folder, 'agent'))
  const session = new FakeSession(true)
  const downloads = new Downloads(join(folder, 'downloads.json'), () => undefined, deps)
  downloads.watch(
    session,
    driven(() => person),
    'persist:default',
  )

  const finished = new FakeDownload({ filename: 'done.txt', url: 'https://files.test/done.txt' })
  session.emit(finished, null)
  finished.finish('completed')

  const transient = new FakeDownload({
    filename: 'big.iso',
    url: 'https://files.test/big.iso',
    receivedBytes: 256,
    totalBytes: 1024,
    resumable: true,
  })
  session.emit(transient, null)
  const id = downloads.list()[0]?.id ?? -1
  transient.emitUpdated('interrupted')

  const interrupted = downloads.list().find((item) => item.id === id)
  assert.ok(interrupted)
  assert.equal(interrupted.state, 'interrupted')
  assert.equal(interrupted.canResume, true)
  assert.equal(interrupted.canRetry, false)
  assert.equal(
    downloads.retry(id, () => session),
    false,
  )

  // clearFinished keeps live resumable interrupted items and does not cancel them.
  downloads.clearFinished()
  assert.deepEqual(
    downloads.list().map((item) => item.id),
    [id],
  )
  assert.equal(transient.getState(), 'progressing')

  // resume(id) resumes a transiently interrupted download.
  downloads.resume(id)
  assert.equal(downloads.list().find((item) => item.id === id)?.state, 'progressing')

  // Once done fires as interrupted, canResume becomes false and canRetry becomes true.
  transient.finish('interrupted')
  const finalItem = downloads.list().find((item) => item.id === id)
  assert.ok(finalItem)
  assert.equal(finalItem.canResume, false)
  assert.equal(finalItem.canRetry, true)
  downloads.flush()
})

void test('flush persists receivedBytes updates even after save timer already wrote', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const folder = mkdtempSync(join(tmpdir(), 'fresta-dl-flush-'))
  t.after(() => {
    rmSync(folder, { recursive: true, force: true })
  })
  const storePath = join(folder, 'downloads.json')
  const { deps } = makeDeps(join(folder, 'agent'))
  const session = new FakeSession(true)
  const downloads = new Downloads(storePath, () => undefined, deps)
  downloads.watch(
    session,
    driven(() => person),
    'persist:default',
  )

  const item = new FakeDownload({
    filename: 'archive.tar',
    url: 'https://files.test/archive.tar',
    receivedBytes: 100,
    totalBytes: 1000,
  })
  session.emit(item, null)

  // Let the debounced save timer fire once.
  t.mock.timers.tick(1000)
  assert.equal(new Downloads(storePath, () => undefined, deps).list()[0]?.receivedBytes, 100)

  // Progress update without state or path change must still be persisted on flush().
  item.receivedBytes = 650
  item.emitUpdated('progressing')
  downloads.flush()
  assert.equal(new Downloads(storePath, () => undefined, deps).list()[0]?.receivedBytes, 650)
})

void test('human downloads auto-save via freePath when askWhereToSave is false and prompt when true', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'fresta-dl-direct-'))
  t.after(() => {
    rmSync(folder, { recursive: true, force: true })
  })
  const userDir = join(folder, 'Downloads')
  const agentDir = join(userDir, 'Fresta')
  const session = new FakeSession(true)
  const humanStarted: number[] = []
  let ask = false
  const deps: DownloadDeps = {
    agentFolder: () => agentDir,
    userDownloadsFolder: () => userDir,
    mayDownload: () => true,
    heldFolder: join(userDir, 'held'),
    askWhereToSave: () => ask,
    onHumanDownloadStart: (pageId) => {
      humanStarted.push(pageId)
    },
    openPath: () => Promise.resolve(''),
    showItemInFolder: () => undefined,
    writeClipboard: () => Promise.resolve(),
  }
  const agent: DownloadAgent = {
    id: 'agent-1',
    ...claude,
    refuseDownload: () => undefined,
    title: 'Claude',
    log: () => undefined,
    addDownload: () => undefined,
  }
  const downloads = new Downloads(join(folder, 'downloads.json'), () => undefined, deps)
  downloads.watch(
    session,
    driven((pageId) => authorOf(pageId === 99 ? agent.id : undefined, () => agent)),
    'persist:default',
  )

  const humanPage: DownloadPage = {
    id: 12,
    isDestroyed: () => false,
    getURL: () => 'https://releases.test',
  }
  const destroyedPage: DownloadPage = {
    id: 13,
    isDestroyed: () => true,
    getURL: () => 'https://releases.test',
  }
  const agentPage: DownloadPage = {
    id: 99,
    isDestroyed: () => false,
    getURL: () => 'https://releases.test',
  }

  // Default (askWhereToSave: false): saves directly into userDownloadsFolder without overwriting.
  const first = new FakeDownload({ filename: 'app.dmg', url: 'https://releases.test/app.dmg' })
  const second = new FakeDownload({ filename: 'app.dmg', url: 'https://releases.test/app.dmg' })
  session.emit(first, humanPage)
  session.emit(second, destroyedPage)
  assert.deepEqual(first.setSavePathCalls, [join(userDir, 'app.dmg')])
  assert.deepEqual(second.setSavePathCalls, [join(userDir, 'app 2.dmg')])
  assert.deepEqual(humanStarted, [12])

  // Existing file on disk is never overwritten after reservation releases; cancelled slot is freed.
  writeFileSync(first.savePath, 'dmg-bytes')
  first.finish('completed')
  second.finish('cancelled')
  const third = new FakeDownload({ filename: 'app.dmg', url: 'https://releases.test/app.dmg' })
  session.emit(third, null)
  assert.deepEqual(third.setSavePathCalls, [join(userDir, 'app 2.dmg')])
  third.finish('completed')

  // askWhereToSave: true skips setSavePath and defers onHumanDownloadStart until savePath or done.
  ask = true
  const prompted = new FakeDownload({
    filename: 'manual.zip',
    url: 'https://releases.test/manual.zip',
  })
  session.emit(prompted, humanPage)
  assert.deepEqual(prompted.setSavePathCalls, [])
  assert.deepEqual(humanStarted, [12])
  prompted.emitUpdated('progressing')
  assert.deepEqual(humanStarted, [12])
  prompted.savePath = join(userDir, 'chosen.zip')
  prompted.emitUpdated('progressing')
  assert.deepEqual(humanStarted, [12, 12])
  prompted.finish('completed')
  assert.deepEqual(humanStarted, [12, 12])

  // Cancelled Save As (no savePath ever chosen) still notifies once on done.
  const cancelledPrompt = new FakeDownload({
    filename: 'aborted.zip',
    url: 'https://releases.test/aborted.zip',
  })
  session.emit(cancelledPrompt, humanPage)
  assert.deepEqual(humanStarted, [12, 12])
  cancelledPrompt.finish('cancelled')
  assert.deepEqual(humanStarted, [12, 12, 12])

  const agentDl = new FakeDownload({
    filename: 'agent.csv',
    url: 'https://releases.test/agent.csv',
  })
  session.emit(agentDl, agentPage)
  assert.deepEqual(agentDl.setSavePathCalls, [join(agentDir, 'agent.csv')])
  assert.deepEqual(humanStarted, [12, 12, 12])
  agentDl.finish('cancelled')

  // Unwritable userDownloadsFolder falls back without throwing out of will-download.
  ask = false
  const blockedFile = join(folder, 'not-a-directory')
  writeFileSync(blockedFile, 'occupied')
  const blockedSession = new FakeSession(true)
  const blockedStarted: number[] = []
  const blockedDownloads = new Downloads(join(folder, 'blocked.json'), () => undefined, {
    ...deps,
    userDownloadsFolder: () => blockedFile,
    mayDownload: () => true,
    heldFolder: join(blockedFile, 'held'),
    askWhereToSave: () => false,
    onHumanDownloadStart: (pageId) => {
      blockedStarted.push(pageId)
    },
  })
  blockedDownloads.watch(
    blockedSession,
    driven(() => person),
    'persist:default',
  )
  const fallbackItem = new FakeDownload({
    filename: 'fallback.dmg',
    url: 'https://releases.test/fallback.dmg',
  })
  blockedSession.emit(fallbackItem, humanPage)
  assert.deepEqual(fallbackItem.setSavePathCalls, [])
  assert.deepEqual(blockedStarted, [])
  fallbackItem.finish('cancelled')
  assert.deepEqual(blockedStarted, [12])
  blockedDownloads.flush()

  // Unwritable agentFolder cancels the download immediately instead of falling back to Save As.
  const blockedAgentSession = new FakeSession(true)
  const blockedAgentLogs: string[] = []
  const blockedAgentAdded: string[] = []
  const blockedAgent: DownloadAgent = {
    id: 'agent-1',
    ...claude,
    refuseDownload: () => undefined,
    title: 'Claude',
    log: (_kind, text) => {
      blockedAgentLogs.push(text)
    },
    addDownload: (path) => {
      blockedAgentAdded.push(path)
    },
  }
  const blockedAgentDownloads = new Downloads(join(folder, 'blocked-agent.json'), () => undefined, {
    ...deps,
    agentFolder: () => blockedFile,
    askWhereToSave: () => false,
  })
  blockedAgentDownloads.watch(
    blockedAgentSession,
    driven((pageId) => authorOf(pageId === 99 ? blockedAgent.id : undefined, () => blockedAgent)),
    'persist:default',
  )
  const failedAgentItem = new FakeDownload({
    filename: 'secret.csv',
    url: 'https://releases.test/secret.csv',
  })
  blockedAgentSession.emit(failedAgentItem, agentPage)
  assert.deepEqual(failedAgentItem.setSavePathCalls, [])
  assert.equal(failedAgentItem.getState(), 'cancelled')
  assert.deepEqual(blockedAgentAdded, [])
  assert.equal(blockedAgentLogs.length, 1)
  assert.match(blockedAgentLogs[0] ?? '', /secret\.csv/)
  assert.equal(blockedAgentDownloads.list()[0]?.state, 'cancelled')
  assert.deepEqual(blockedAgentDownloads.summary(), {
    active: 0,
    progress: null,
    count: 1,
    unseen: 0,
    latestCompletedAt: null,
  })
  blockedAgentDownloads.flush()

  // Synchronous cancel inside onChange releases #reserved because listeners attach first.
  const syncSession = new FakeSession(true)
  let cancelNext = true
  const syncDownloads = new Downloads(
    join(folder, 'sync.json'),
    () => {
      if (!cancelNext) return
      const latest = syncDownloads.list()[0]
      if (latest) {
        cancelNext = false
        syncDownloads.cancel(latest.id)
      }
    },
    deps,
  )
  syncDownloads.watch(
    syncSession,
    driven(() => person),
    'persist:default',
  )
  const syncFirst = new FakeDownload({
    filename: 'slot.bin',
    url: 'https://releases.test/slot.bin',
  })
  syncSession.emit(syncFirst, null)
  assert.equal(syncFirst.getState(), 'cancelled')
  const syncSecond = new FakeDownload({
    filename: 'slot.bin',
    url: 'https://releases.test/slot.bin',
  })
  syncSession.emit(syncSecond, null)
  assert.deepEqual(syncSecond.setSavePathCalls, [join(userDir, 'slot.bin')])
  syncSecond.finish('cancelled')
  syncDownloads.flush()

  downloads.flush()
  // Before the folder goes: it ends what still waits for a mark, and saves no more.
  downloads.dispose()
})

void test('parseSettings validates and persists askWhereToSave with false default', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'fresta-dl-settings-'))
  t.after(() => {
    rmSync(folder, { recursive: true, force: true })
  })
  assert.equal(DEFAULT_SETTINGS.askWhereToSave, false)
  assert.equal(parseSettings({}).askWhereToSave, false)
  assert.equal(parseSettings({ askWhereToSave: true }).askWhereToSave, true)
  const fallback = parseSettings({ askWhereToSave: true })
  assert.equal(parseSettings({ askWhereToSave: 'yes' }, fallback).askWhereToSave, true)
  assert.equal(parseSettings({ askWhereToSave: 1 }).askWhereToSave, false)

  const file = join(folder, 'settings.json')
  writeSettings(file, parseSettings({ askWhereToSave: true }))
  assert.equal(readSettings(file).askWhereToSave, true)
})

void test('downloadsPopoverBounds right-aligns directly below dock anchor and clamps cleanly inside small windows', () => {
  const overhang = DOWNLOADS_POPOVER_GUTTER - DOWNLOADS_POPOVER_EDGE
  const fallbackY = TOOLBAR_HEIGHT + DOWNLOADS_POPOVER_GAP - DOWNLOADS_POPOVER_TOP_GUTTER
  const anchoredY = 49 + 32 + DOWNLOADS_POPOVER_GAP - DOWNLOADS_POPOVER_TOP_GUTTER

  // Normal 1360x880 window anchored to dock button: visible card right aligns to anchor right and top sits 4px below dock bottom.
  const anchored = downloadsPopoverBounds({ width: 1360, height: 880 }, 260, {
    x: 1220,
    y: 49,
    width: 30,
    height: 32,
  })
  assert.deepEqual(anchored, {
    x: 1220 + 30 + DOWNLOADS_POPOVER_GUTTER - DOWNLOADS_POPOVER_WIDTH,
    y: anchoredY,
    width: DOWNLOADS_POPOVER_WIDTH,
    height: 260,
  })
  assert.equal(anchored.x + anchored.width - DOWNLOADS_POPOVER_GUTTER, 1220 + 30)
  assert.equal(anchored.y + DOWNLOADS_POPOVER_TOP_GUTTER, 49 + 32 + DOWNLOADS_POPOVER_GAP)

  // Missing or non-finite anchor defaults to right window edge below TOOLBAR_HEIGHT.
  const fallback = downloadsPopoverBounds({ width: 1360, height: 880 }, 600, {
    x: Number.NaN,
    y: Number.POSITIVE_INFINITY,
  })
  assert.deepEqual(fallback, {
    x: 1360 - DOWNLOADS_POPOVER_WIDTH + overhang,
    y: fallbackY,
    width: DOWNLOADS_POPOVER_WIDTH,
    height: DOWNLOADS_POPOVER_MAX_HEIGHT,
  })
  assert.equal(
    fallback.x + fallback.width - DOWNLOADS_POPOVER_GUTTER,
    1360 - DOWNLOADS_POPOVER_EDGE,
  )

  // Missing anchor.height falls back safely to TOOLBAR_HEIGHT + gap instead of overlapping the button.
  const missingHeight = downloadsPopoverBounds({ width: 1360, height: 880 }, 260, {
    x: 1220,
    y: 49,
    width: 30,
  })
  assert.equal(missingHeight.y, fallbackY)

  // Minimum window 640x480 clamps height to window bottom while keeping visible card inside edges.
  const small = downloadsPopoverBounds({ width: 640, height: 480 }, 500, {
    x: 560,
    y: 49,
    width: 30,
    height: 32,
  })
  assert.equal(small.x, 560 + 30 + DOWNLOADS_POPOVER_GUTTER - DOWNLOADS_POPOVER_WIDTH)
  assert.ok(small.x + DOWNLOADS_POPOVER_GUTTER >= DOWNLOADS_POPOVER_EDGE)
  assert.ok(small.x + small.width - DOWNLOADS_POPOVER_GUTTER <= 640 - DOWNLOADS_POPOVER_EDGE)
  assert.equal(small.y, anchoredY)
  assert.equal(small.height, 480 - anchoredY)
  assert.equal(small.y + small.height, 480)

  // Extreme left/right anchors keep visible card strictly within window margins (allowing shadow overhang).
  const farLeft = downloadsPopoverBounds({ width: 640, height: 480 }, 200, {
    x: 4,
    y: 49,
    width: 20,
    height: 32,
  })
  assert.equal(farLeft.x, -overhang)
  assert.equal(farLeft.x + DOWNLOADS_POPOVER_GUTTER, DOWNLOADS_POPOVER_EDGE)

  const farRight = downloadsPopoverBounds({ width: 640, height: 480 }, 200, {
    x: 900,
    y: 49,
    width: 30,
    height: 32,
  })
  assert.equal(farRight.x, 640 - DOWNLOADS_POPOVER_WIDTH + overhang)
  assert.equal(farRight.x + farRight.width - DOWNLOADS_POPOVER_GUTTER, 640 - DOWNLOADS_POPOVER_EDGE)
})

void test('tracks unseen downloads, monotonic latestCompletedAt, and respects isViewingDownloads', async (t) => {
  t.mock.timers.enable({
    apis: ['Date', 'setTimeout'],
    now: new Date(2026, 11, 31, 12, 8, 0).getTime(),
  })
  const folder = mkdtempSync(join(tmpdir(), 'fresta-dl-unseen-'))
  t.after(() => {
    rmSync(folder, { recursive: true, force: true })
  })
  const storePath = join(folder, 'downloads.json')
  let viewing = false
  let notifications = 0
  const { deps } = makeDeps(join(folder, 'agent'), {
    userDownloadsFolder: join(folder, 'Downloads'),
    isViewingDownloads: () => viewing,
  })
  const session = new FakeSession(true)
  const downloads = new Downloads(
    storePath,
    () => {
      notifications++
    },
    deps,
  )
  downloads.watch(
    session,
    driven(() => person),
    'persist:default',
  )

  assert.equal(downloads.summary().unseen, 0)
  assert.equal(downloads.summary().latestCompletedAt, null)

  // Two fast completions in the same millisecond both mark unseen and strictly advance latestCompletedAt.
  const img1 = new FakeDownload({ filename: 'photo-1.png', url: 'https://img.test/1.png' })
  const img2 = new FakeDownload({ filename: 'photo-2.png', url: 'https://img.test/2.png' })
  session.emit(img1, null)
  writeFileSync(img1.savePath, 'png-1')
  img1.finish('completed')
  await marked()
  const firstCompletedAt = downloads.summary().latestCompletedAt
  assert.equal(typeof firstCompletedAt, 'number')
  assert.equal(downloads.summary().unseen, 1)

  session.emit(img2, null)
  writeFileSync(img2.savePath, 'png-2')
  img2.finish('completed')
  await marked()
  const secondCompletedAt = downloads.summary().latestCompletedAt
  assert.ok(secondCompletedAt !== null && firstCompletedAt !== null)
  assert.ok(secondCompletedAt > firstCompletedAt)
  assert.equal(downloads.summary().unseen, 2)

  // Interrupted marks unseen without advancing latestCompletedAt; cancelled marks neither.
  const failed = new FakeDownload({ filename: 'broken.zip', url: 'https://img.test/broken.zip' })
  session.emit(failed, null)
  failed.finish('interrupted')
  assert.equal(downloads.summary().unseen, 3)
  assert.equal(downloads.summary().latestCompletedAt, secondCompletedAt)

  const cancelled = new FakeDownload({ filename: 'skip.zip', url: 'https://img.test/skip.zip' })
  session.emit(cancelled, null)
  cancelled.finish('cancelled')
  assert.equal(downloads.summary().unseen, 3)
  assert.equal(downloads.summary().latestCompletedAt, secondCompletedAt)

  // When already viewing Downloads, completions stay unseen=false while still updating latestCompletedAt.
  viewing = true
  const live = new FakeDownload({ filename: 'live.png', url: 'https://img.test/live.png' })
  session.emit(live, null)
  writeFileSync(live.savePath, 'png-live')
  live.finish('completed')
  await marked()
  const liveItem = downloads.list().find((item) => item.filename === 'live.png')
  assert.equal(liveItem?.unseen, false)
  assert.equal(downloads.summary().unseen, 3)
  const thirdCompletedAt = downloads.summary().latestCompletedAt
  assert.ok(thirdCompletedAt !== null && thirdCompletedAt > secondCompletedAt)

  // open(), showInFolder(), and successful retry() clear unseen; markAllSeen() is idempotent.
  viewing = false
  const id1 = downloads.list().find((item) => item.filename === 'photo-1.png')?.id ?? -1
  const id2 = downloads.list().find((item) => item.filename === 'photo-2.png')?.id ?? -1
  const idFailed = downloads.list().find((item) => item.filename === 'broken.zip')?.id ?? -1
  await downloads.open(id1)
  assert.equal(downloads.list().find((item) => item.id === id1)?.unseen, false)
  assert.equal(downloads.summary().unseen, 2)

  downloads.showInFolder(id2)
  assert.equal(downloads.list().find((item) => item.id === id2)?.unseen, false)
  assert.equal(downloads.summary().unseen, 1)

  // Persisted unseen survives restart; latestCompletedAt resets to null on fresh startup.
  downloads.flush()
  const restarted = new Downloads(storePath, () => undefined, deps)
  assert.equal(restarted.summary().unseen, 1)
  assert.equal(restarted.summary().latestCompletedAt, null)
  assert.equal(restarted.list().find((item) => item.id === idFailed)?.unseen, true)
  assert.equal(restarted.list().find((item) => item.id === id1)?.unseen, false)

  // A failed retry keeps unseen intact; a successful retry clears unseen and notifies once.
  assert.equal(
    restarted.retry(idFailed, () => undefined),
    false,
  )
  assert.equal(restarted.list().find((item) => item.id === idFailed)?.unseen, true)
  assert.equal(restarted.summary().unseen, 1)

  const beforeRetry = notifications
  assert.equal(
    downloads.retry(idFailed, () => session),
    true,
  )
  assert.equal(downloads.list().find((item) => item.id === idFailed)?.unseen, false)
  assert.equal(downloads.summary().unseen, 0)
  assert.equal(notifications, beforeRetry + 1)

  // Re-calling markAllSeen when nothing is unseen does not notify.
  const quietCount = notifications
  downloads.markAllSeen()
  assert.equal(notifications, quietCount)

  // markAllSeen clears multiple unseen entries and persists cleanly.
  const extraA = new FakeDownload({ filename: 'a.png', url: 'https://img.test/a.png' })
  const extraB = new FakeDownload({ filename: 'b.png', url: 'https://img.test/b.png' })
  session.emit(extraA, null)
  extraA.finish('completed')
  session.emit(extraB, null)
  extraB.finish('completed')
  assert.equal(downloads.summary().unseen, 2)
  downloads.markAllSeen()
  assert.equal(downloads.summary().unseen, 0)
  downloads.flush()
  assert.equal(new Downloads(storePath, () => undefined, deps).summary().unseen, 0)

  // parseDownloads keeps unseen only on completed/interrupted records and strips it from cancelled/active.
  writeFileSync(
    storePath,
    JSON.stringify([
      { id: 10, filename: 'legacy.pdf', state: 'completed', completedAt: 1700000000000 },
      { id: 11, filename: 'stale.bin', state: 'progressing', unseen: true },
      { id: 12, filename: 'aborted.bin', state: 'cancelled', unseen: true },
      { id: 13, filename: 'failed.bin', state: 'interrupted', unseen: true },
      { id: 14, filename: 'fresh.pdf', state: 'completed', unseen: true },
    ]),
  )
  const legacy = new Downloads(storePath, () => undefined, deps)
  assert.equal(legacy.summary().unseen, 2)
  assert.equal(legacy.list().find((item) => item.id === 10)?.unseen, false)
  assert.equal(legacy.list().find((item) => item.id === 11)?.unseen, false)
  assert.equal(legacy.list().find((item) => item.id === 12)?.unseen, false)
  assert.equal(legacy.list().find((item) => item.id === 13)?.unseen, true)
  assert.equal(legacy.list().find((item) => item.id === 14)?.unseen, true)
})

void test('isViewingDownloads requires an attended window unless running --hidden', () => {
  const makeWindow = (
    overrides: Partial<{
      destroyed: boolean
      visible: boolean
      minimized: boolean
      focused: boolean
    }> = {},
  ): DownloadsViewWindow => ({
    isDestroyed: () => overrides.destroyed ?? false,
    isVisible: () => overrides.visible ?? true,
    isMinimized: () => overrides.minimized ?? false,
    isFocused: () => overrides.focused ?? true,
  })

  // Focused, visible, unminimized window viewing either downloads popover or Settings > Downloads.
  assert.equal(
    isViewingDownloads({
      hidden: false,
      window: makeWindow(),
      downloadsOpen: true,
      settingsDownloadsActive: false,
    }),
    true,
  )
  assert.equal(
    isViewingDownloads({
      hidden: false,
      window: makeWindow(),
      downloadsOpen: false,
      settingsDownloadsActive: true,
    }),
    true,
  )
  assert.equal(
    isViewingDownloads({
      hidden: false,
      window: makeWindow(),
      downloadsOpen: false,
      settingsDownloadsActive: false,
    }),
    false,
  )

  // Unfocused, minimized, invisible, destroyed, or missing windows are never considered viewing.
  for (const win of [
    makeWindow({ focused: false }),
    makeWindow({ minimized: true }),
    makeWindow({ visible: false }),
    makeWindow({ destroyed: true }),
    null,
  ]) {
    assert.equal(
      isViewingDownloads({
        hidden: false,
        window: win,
        downloadsOpen: true,
        settingsDownloadsActive: false,
      }),
      false,
    )
    assert.equal(
      isViewingDownloads({
        hidden: false,
        window: win,
        downloadsOpen: false,
        settingsDownloadsActive: true,
      }),
      false,
    )
  }

  // Headless --hidden mode counts as attended when a downloads surface is active.
  assert.equal(
    isViewingDownloads({
      hidden: true,
      window: makeWindow({ focused: false, visible: false }),
      downloadsOpen: false,
      settingsDownloadsActive: true,
    }),
    true,
  )
  assert.equal(
    isViewingDownloads({
      hidden: true,
      window: makeWindow({ focused: false, visible: false }),
      downloadsOpen: false,
      settingsDownloadsActive: false,
    }),
    false,
  )
})

void test('formatCompactTime formats today as HH:MM and older dates with short date + time', () => {
  const now = new Date(2026, 11, 31, 14, 30, 0).getTime()
  const earlierToday = new Date(2026, 11, 31, 9, 5, 0).getTime()
  const yesterday = new Date(2026, 11, 30, 18, 40, 0).getTime()
  const lastYear = new Date(2025, 11, 30, 18, 40, 0).getTime()

  assert.equal(formatCompactTime(earlierToday, now, 'en-GB'), '09:05')
  const yesterdayText = formatCompactTime(yesterday, now, 'en-US')
  assert.match(yesterdayText, /Dec 30/)
  assert.doesNotMatch(yesterdayText, /2026/)
  const lastYearText = formatCompactTime(lastYear, now, 'en-US')
  assert.match(lastYearText, /Dec 30/)
  assert.match(lastYearText, /2025/)

  const fullToday = formatFullDateTime(earlierToday, 'en-US')
  assert.match(fullToday, /Dec 31/)
  assert.match(fullToday, /2026/)

  assert.equal(formatCompactTime(Number.NaN, now, 'en-US'), '')
  assert.equal(formatFullDateTime(Number.NaN, 'en-US'), '')
})

/** A browser where agent downloads are asked about, on a folder of its own. */
function asking(t: TestContext, page: DownloadPage | null = null) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'fresta-dl-held-')))
  const browsers: Downloads[] = []
  t.after(() => {
    // Each one writes its list later: stop that before the folder goes.
    for (const one of browsers) one.dispose()
    rmSync(folder, { recursive: true, force: true })
  })
  const agentFolder = join(folder, 'Fresta')
  const base = makeDeps(agentFolder, { userDownloadsFolder: join(folder, 'mine') })
  const asked: AskedDownload[] = []
  const verdicts: ((allowed: boolean) => void)[] = []
  const deps: DownloadDeps = {
    ...base.deps,
    mayDownload: (download) => {
      asked.push(download)
      const verdict = Promise.withResolvers<boolean>()
      verdicts.push(verdict.resolve)
      return verdict.promise
    },
  }
  const got: string[] = []
  const refused: string[] = []
  const reasons: string[] = []
  const agent: DownloadAgent = {
    id: 'agent-1',
    ...claude,
    title: 'Claude',
    log: () => undefined,
    addDownload: (path) => void got.push(path),
    refuseDownload: (name, why) => {
      refused.push(name)
      reasons.push(why)
    },
  }
  const store = join(folder, 'downloads.json')
  const open = (): Downloads => {
    const one = new Downloads(store, () => undefined, deps)
    browsers.push(one)
    return one
  }
  const downloads = open()
  const session = new FakeSession()
  downloads.watch(
    session,
    driven((id) => authorOf(id === 7 ? agent.id : undefined, () => agent)),
  )
  const start = (from: DownloadPage | null | undefined = page): FakeDownload => {
    const item = new FakeDownload({ filename: 'a.csv', url: 'https://files.test/a.csv' })
    session.emit(item, from)
    if (item.savePath !== '') writeFileSync(item.savePath, 'data')
    return item
  }
  const answer = async (allowed: boolean): Promise<void> => {
    verdicts.shift()?.(allowed)
    await marked()
  }
  return {
    ...base,
    folder,
    agentFolder,
    open,
    deps,
    downloads,
    session,
    start,
    answer,
    asked,
    got,
    refused,
    reasons,
  }
}

const silent = {
  title: 'Claude',
  log: () => undefined,
  addDownload: () => undefined,
  refuseDownload: () => undefined,
}

const agentPage: DownloadPage = { id: 7, isDestroyed: () => false, getURL: () => 'https://a.test/' }

void test('C2 C3 C8 C9: the file is out of reach until the yes, and nothing opens it', async (t) => {
  const { downloads, start, answer, got, agentFolder, opened, shown } = asking(t, agentPage)
  const item = start()
  item.finish('completed')
  await new Promise(setImmediate)
  const [waiting] = downloads.list()
  assert.deepEqual([waiting?.state, waiting?.savePath, got], ['progressing', '', []])
  assert.equal(existsSync(join(agentFolder, 'a.csv')), false)
  await downloads.open(waiting?.id ?? 0)
  downloads.showInFolder(waiting?.id ?? 0)

  await answer(true)
  assert.deepEqual(got, [join(agentFolder, 'a.csv')])
  assert.equal(readFileSync(join(agentFolder, 'a.csv'), 'utf8'), 'data')
  assert.equal(downloads.list()[0]?.state, 'completed')
  assert.equal(existsSync(item.savePath), false)
  assert.deepEqual([opened, shown], [[], []])
})

void test('C4: a no, or a closed browser, cancels it and leaves no part of it', async (t) => {
  const {
    downloads,
    start,
    answer,
    got,
    refused,
    agentFolder,
    deps,
    open: reopen,
  } = asking(t, agentPage)
  const no = start()
  await answer(false)
  assert.deepEqual([no.getState(), refused, got], ['cancelled', ['a.csv'], []])
  assert.equal(downloads.list()[0]?.state, 'cancelled')
  assert.equal(existsSync(no.savePath), false)
  assert.equal(existsSync(agentFolder), false)

  const waiting = start()
  waiting.finish('completed')
  downloads.dispose()
  assert.equal(existsSync(waiting.savePath), false)
  assert.equal(reopen().list()[0]?.state, 'cancelled')

  // Left by a browser that stopped without closing.
  mkdirSync(join(deps.heldFolder, 'left'), { recursive: true })
  writeFileSync(join(deps.heldFolder, 'left', 'a.csv'), 'data')
  reopen()
  assert.equal(existsSync(join(deps.heldFolder, 'left')), false)
})

void test('C6 C7 C10: the site that started it, never the person, and again on a retry', async (t) => {
  const { downloads, session, start, answer, asked, folder } = asking(t)
  // The person's page, which may have been an agent's: nothing is asked and it is theirs at once.
  const mine = start({ id: 8, isDestroyed: () => false, getURL: () => 'https://a.test/' })
  assert.equal(mine.savePath, join(folder, 'mine', 'a.csv'))
  assert.equal(asked.length, 0)

  for (const [url, initiatorOrigin, origin] of [
    ['https://cdn.test/redirected', 'https://a.test', 'https://a.test'],
    ['blob:https://b.test/1', '', 'https://a.test'],
    ['data:text/plain,x', 'https://c.test', 'https://c.test'],
    // A sandboxed frame has no site: what is allowed to the page around it does not cover it.
    ['https://a.test/sandboxed', 'null', ''],
    ['https://d.test/file', '', 'https://d.test'],
  ] as const) {
    session.emit(new FakeDownload({ filename: 'f', url, initiatorOrigin }), agentPage)
    assert.equal(asked.at(-1)?.origin, origin, url)
    await answer(false)
  }

  start(agentPage)
  await answer(false)
  assert.equal(
    downloads.retry(downloads.list()[0]?.id ?? 0, () => session),
    true,
  )
  const again = start(null)
  assert.deepEqual([asked.at(-1)?.agent?.id, asked.at(-1)?.isRetry], ['agent-1', true])
  assert.equal(
    existsSync(join(folder, 'mine', 'a 2.csv')),
    false,
    'the retry is still the agent one',
  )
  await answer(false)
  assert.equal(again.getState(), 'cancelled')
})

/** A whole profile where agent downloads are asked about, with its own desk and agents. */
function browsing(t: TestContext, level: 'ask' | 'any-site' = 'ask') {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'fresta-dl-profile-')))
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ agentDownloads: level }))
  const profile = new ProfileContext({
    agentList: new AgentList(),
    id: 'default',
    dataDir: dir,
    cipher: {
      problem: () => Promise.resolve(null),
      encrypt: (text) => Promise.resolve(Buffer.from(text)),
      decrypt: (data) => Promise.resolve(data.toString()),
    },
    clipboard: { readText: () => Promise.resolve(''), writeText: () => Promise.resolve() },
    isOwner: () => Promise.resolve(true),
    downloadDeps: {
      agentFolder: () => join(dir, 'Fresta'),
      userDownloadsFolder: () => join(dir, 'mine'),
      openPath: () => Promise.resolve(''),
      showItemInFolder: () => undefined,
      writeClipboard: () => Promise.resolve(),
    },
  })
  t.after(() => {
    profile.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
  const agent = profile.agents.connect('claude-code', '/shop')
  const session = new FakeSession()
  let closed = false
  const page: DownloadPage = {
    id: 7,
    isDestroyed: () => closed,
    getURL: () => 'https://a.test/',
  }
  profile.downloads.watch(
    session,
    driven((id) => authorOf(id === page.id ? agent.id : undefined, () => agent)),
  )
  /** As Electron: with no page and no site that started it, it is a Retry. */
  const start = (
    from: DownloadPage | null = page,
    url = 'https://files.test/a.csv',
    initiatorOrigin = from ? 'https://a.test' : '',
  ): FakeDownload => {
    const item = new FakeDownload({ filename: 'a.csv', url, initiatorOrigin })
    session.emit(item, from)
    return item
  }
  /** What the download is, once every promise that was due has run. */
  const settled = async (item: FakeDownload): Promise<string> => {
    if (item.savePath !== '') writeFileSync(item.savePath, 'data')
    item.finish('completed')
    await marked()
    return item.getState()
  }
  const answer = async (type: 'no' | 'now'): Promise<void> => {
    const { prompt } = profile.desk
    assert.ok(prompt, 'there is a question')
    await profile.desk.answer(prompt.id, { type })
    await marked()
  }
  const close = (): void => {
    closed = true
    profile.desk.dropForTab(page.id)
  }
  const names = (): string[] =>
    profile.desk.prompt?.kind === 'download' ? profile.desk.prompt.names : []
  const newest = () => profile.downloads.list()[0]
  const retry = (): boolean => profile.downloads.retry(newest()?.id ?? 0, () => session)
  const mine = (name = 'a.csv'): string => join(dir, 'mine', name)
  return { dir, profile, agent, session, page, start, settled, answer, close, names, retry, mine }
}

void test('B1: a retry after the agent left is the download of the person', async (t) => {
  const { profile, agent, start, answer, retry, mine } = browsing(t)
  start()
  await answer('no')
  agent.disconnect()
  assert.equal(retry(), true)
  assert.equal(start(null).savePath, mine())
  assert.equal(profile.desk.prompt, null)
})

void test('B2: a retry with its tab closed asks in the window in front', async (t) => {
  const { profile, agent, start, settled, answer, close, retry, dir } = browsing(t)
  start()
  await answer('no')
  close()
  retry()
  const again = start(null)
  // The tab is no window's any more.
  const shown = profile.desk.promptFor(1, ({ tabId }) => (tabId === undefined ? 1 : null), 1)
  assert.equal(shown?.kind, 'download')
  await answer('now')
  assert.equal(await settled(again), 'completed')
  assert.equal(agent.takeDownload(), join(dir, 'Fresta', 'a.csv'))
})

void test('B3: who sent the request started it, whatever is left when the file comes', async (t) => {
  const { profile, agent, page, start, close, names, mine } = browsing(t)
  const theirs: DownloadPage = { id: 8, isDestroyed: () => true, getURL: () => '' }
  profile.downloads.requested('https://files.test/mine.csv', 'other', theirs, person)
  profile.downloads.requested('https://files.test/a.csv', 'other', page, { by: 'agent', agent })
  close()
  const closed = (url = 'https://files.test/a.csv') => start(null, url, 'https://a.test')
  assert.equal(closed('https://files.test/mine.csv').savePath, mine())
  assert.equal(profile.desk.prompt, null, 'the person is never asked')
  assert.notEqual(closed().savePath, mine('a 2.csv'))
  assert.equal(names().length, 1)
  // Nothing tells who started this one: it is not taken for the person's.
  const unknown = closed('https://files.test/other.csv')
  await new Promise(setImmediate)
  assert.equal(unknown.getState(), 'cancelled')
})

void test('B3: where agents are not asked, nothing is, whoever started it', (t) => {
  const { profile, start, mine } = browsing(t, 'any-site')
  assert.equal(start(null).savePath, mine())
  assert.equal(profile.desk.prompt, null)
})

void test('B4: a retry that never started does not leave its agent to a later download', async (t) => {
  const { profile, start, answer, retry, mine } = browsing(t)
  start()
  await answer('no')
  retry()
  const theirs: DownloadPage = { id: 8, isDestroyed: () => true, getURL: () => '' }
  profile.downloads.requested('https://files.test/a.csv', 'other', theirs, person)
  assert.equal(start(null, 'https://files.test/a.csv', 'https://a.test').savePath, mine())
  assert.equal(profile.desk.prompt, null, 'no card for the agent')
})

void test('C1 C3: a file is on the card as long as it waits, and goes with it', async (t) => {
  const { agent, profile, start, settled, answer, names, dir } = browsing(t)
  const removed = start()
  assert.equal(await settled(removed), 'completed')
  const failed = start()
  const kept = start()
  assert.equal(names().length, 3)
  profile.downloads.remove(profile.downloads.list().at(-1)?.id ?? 0)
  failed.finish('interrupted')
  await new Promise(setImmediate)
  assert.equal(names().length, 1)
  assert.equal(existsSync(removed.savePath), false)
  await answer('now')
  assert.equal(await settled(kept), 'completed')
  assert.deepEqual(
    [agent.takeRefused()?.why, agent.takeRefused()?.why],
    ['not-allowed', 'failed'],
    'a network failure is not told as a refusal',
  )
  assert.deepEqual(
    [agent.takeDownload(), agent.takeDownload()],
    [join(dir, 'Fresta', 'a.csv'), undefined],
  )
  const cancelled = start()
  assert.equal(await settled(cancelled), 'completed')
  profile.downloads.cancel(profile.downloads.list()[0]?.id ?? 0)
  await new Promise(setImmediate)
  assert.equal(profile.desk.prompt, null, 'the card goes when it is empty')
  assert.equal(existsSync(cancelled.savePath), false)
})

void test('D2: removed while it is copied to another disk, it does not reach the agent', async (t) => {
  const { dir, profile, agent, start, settled, answer } = browsing(t)
  const rename = fs.renameSync
  t.mock.method(fs, 'renameSync', (from: string, to: string) => {
    if (from.endsWith('.csv')) throw Object.assign(new Error('another disk'), { code: 'EXDEV' })
    rename(from, to)
  })
  const copy = fs.promises.copyFile
  /** Each copy is done, and then waits to be told so. */
  let done = Promise.withResolvers<() => void>()
  t.mock.method(fs.promises, 'copyFile', async (from: string, to: string, mode: number) => {
    await copy(from, to, mode)
    const gate = Promise.withResolvers<undefined>()
    done.resolve(() => {
      gate.resolve(undefined)
    })
    await gate.promise
  })
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  const arrive = async (): Promise<void> => {
    await settled(start())
    await answer('now')
  }
  // A copy that never comes leaves nothing to wait for, which fails the test instead of hanging it.
  const copied = async (): Promise<() => Promise<void>> => {
    const release = await done.promise
    done = Promise.withResolvers()
    return async () => {
      release()
      await marked()
    }
  }
  await arrive()
  assert.equal(agent.takeDownload(), undefined, 'still on its way')
  await (
    await copied()
  )()
  assert.equal(readFileSync(agent.takeDownload() ?? '', 'utf8'), 'data')
  await arrive()
  // Removed only once the copy is done: before, it may not have opened the file it copies.
  const letThrough = await copied()
  profile.downloads.remove(profile.downloads.list()[0]?.id ?? 0)
  await letThrough()
  assert.deepEqual([agent.takeDownload(), agent.takeRefused()?.why], [undefined, 'not-allowed'])
  assert.equal(existsSync(join(dir, 'Fresta', 'a 2.csv')), false)
})

/** Waits for a removal that goes on by itself, and fails instead of spinning if it never does. */
async function gone(isGone: () => boolean): Promise<void> {
  const until = performance.now() + 5000
  while (!isGone()) {
    assert.ok(performance.now() < until, 'it was not removed')
    await new Promise(setImmediate)
  }
}

/** A page that is gone, and breaks whoever reads it. */
function closedPage(): { page: DownloadPage; close: () => void } {
  let closed = false
  const page: DownloadPage = {
    get id() {
      if (closed) throw new Error('Object has been destroyed')
      return 9
    },
    isDestroyed: () => closed,
    getURL: () => '',
  }
  return {
    page,
    close: () => {
      closed = true
    },
  }
}

void test('R1: a tab that closed is not read when another download arrives', (t) => {
  const { profile, agent, page, start, names } = browsing(t)
  const other = closedPage()
  profile.downloads.requested('https://files.test/a.csv', 'mainFrame', page, { by: 'agent', agent })
  profile.downloads.requested('https://files.test/a.csv', 'mainFrame', other.page, person)
  other.close()
  start()
  assert.equal(names().length, 1)
})

void test('R3: each press of Retry is one download of who got the file', async (t) => {
  const { start, answer, names, retry } = browsing(t)
  start()
  await answer('no')
  retry()
  retry()
  start(null)
  start(null)
  assert.equal(names().length, 2)
})

void test('S3: an object is a download too, and what follows # is not another file', (t) => {
  const { profile, agent, start, names } = browsing(t)
  // Nobody drives this page by now: only its request tells the agent.
  const other: DownloadPage = { id: 9, isDestroyed: () => false, getURL: () => '' }
  const author = { by: 'agent', agent } as const
  const site = 'https://a.test'
  profile.downloads.requested('https://files.test/a.csv#one', 'object', other, author, 1, site)
  start(other)
  assert.equal(names().length, 1)
})

void test('S7: a Retry the person left unused is not given to what a closed agent tab asked', async (t) => {
  const { profile, agent, start, names, retry } = browsing(t)
  const mine = start({ id: 8, isDestroyed: () => false, getURL: () => '' })
  mine.finish('interrupted')
  retry()
  const gone = closedPage()
  profile.downloads.requested('https://files.test/a.csv', 'other', gone.page, {
    by: 'agent',
    agent,
  })
  gone.close()
  start(null, 'https://files.test/a.csv', 'https://a.test')
  await new Promise(setImmediate)
  assert.equal(names().length, 1)
})

void test('S8: only a file from a site of the internet goes back without a question', async (t) => {
  // A public address of this computer is this computer.
  const [own] = Object.values(os.networkInterfaces()).flatMap((list) => list ?? [])
  assert.ok(own)
  t.mock.method(os, 'networkInterfaces', () => ({ en0: [{ ...own, address: '203.0.113.7' }] }))
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  const { agent, start, settled } = browsing(t, 'any-site')
  const stampOf = async (url: string): Promise<boolean> => {
    await settled(start(undefined, url))
    return (await agent.downloadStamp(agent.takeDownload() ?? '')) !== undefined
  }
  assert.equal(await stampOf('https://files.test/a.csv'), true)
  assert.equal(await stampOf('blob:https://files.test/1'), true)
  for (const url of [
    'http://127.0.0.1:8000/a.csv',
    'http://localhost/a.csv',
    'http://192.168.0.2/a.csv',
    'http://[::1]/a.csv',
    'http://my-machine/a.csv',
    'http://my-machine.localdomain/a.csv',
    'http://nas.home/a.csv',
    'http://nas.local../a.csv',
    'http://203.0.113.7:8000/a.csv',
    'data:text/plain,private',
    'blob:http://127.0.0.1:8000/1',
  ]) {
    assert.equal(await stampOf(url), false, url)
  }
})

void test('R6: the cleanup at the start spares what is held after it', async (t) => {
  const { deps, open } = asking(t, agentPage)
  const left = join(deps.heldFolder, 'left')
  mkdirSync(left, { recursive: true })
  // As Windows with a file still open: the removal goes on after the start.
  const removeNow = fs.rmSync
  t.mock.method(fs, 'rmSync', (path: string, options: object) => {
    if (path.startsWith(deps.heldFolder)) throw new Error('busy')
    removeNow(path, options)
  })
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  open()
  const held = join(deps.heldFolder, 'new')
  mkdirSync(held, { recursive: true })
  await gone(() => !existsSync(left))
  assert.equal(existsSync(held), true)
})

void test('n1: closing removes what it held, not what was held after it', (t) => {
  const { deps, downloads, start } = asking(t, agentPage)
  const mine = start()
  // As the profile opened again, saving while the old one still closes.
  const later = join(deps.heldFolder, 'later')
  mkdirSync(later, { recursive: true })
  downloads.dispose()
  assert.deepEqual([existsSync(mine.savePath), existsSync(later)], [false, true])
})

void test('n5: the limit of a card does not refuse a Retry of the person', (t) => {
  const { profile, session, start, names } = browsing(t)
  const failed = start()
  for (let index = 1; index < 10; index++) start()
  failed.finish('interrupted')
  assert.equal(names().length, 9)
  profile.downloads.retry(profile.downloads.list().at(-1)?.id ?? 0, () => session)
  start(null)
  assert.equal(names().length, 10)
})

const personPage: DownloadPage = {
  id: 8,
  isDestroyed: () => false,
  getURL: () => 'https://a.test/',
}

void test('every finished download is marked as from outside, its bytes untouched', async (t) => {
  const { downloads, start, answer, got, folder } = asking(t, agentPage)
  const mine = start(personPage)
  mine.finish('completed')
  await marked()
  assert.match(markOf(mine.savePath), MARKED)
  assert.equal(readFileSync(mine.savePath, 'utf8'), 'data')

  const held = start()
  held.finish('completed')
  await answer(true)
  assert.deepEqual(got, [join(folder, 'Fresta', 'a.csv')])
  assert.match(markOf(got[0] ?? ''), MARKED)
  assert.equal(readFileSync(got[0] ?? '', 'utf8'), 'data')

  // Still on its way as the profile closes.
  const late = start(personPage)
  downloads.dispose()
  late.finish('completed')
  assert.match(markOf(late.savePath), MARKED)
})

void test("an agent's download that was not asked about is marked before the agent has it", async (t) => {
  const { session, downloads, folder } = asking(t, agentPage)
  const marks: string[] = []
  const agent: DownloadAgent = {
    id: 'agent-2',
    ...claude,
    title: 'Claude',
    log: () => undefined,
    addDownload: (path) => void marks.push(markOf(path)),
    refuseDownload: () => assert.fail('refused'),
  }
  const direct = new Downloads(join(folder, 'direct.json'), () => undefined, {
    ...makeDeps(join(folder, 'direct'), { userDownloadsFolder: folder }).deps,
  })
  const other = new FakeSession()
  direct.watch(
    other,
    driven(() => ({ by: 'agent', agent })),
  )
  const item = new FakeDownload({ filename: 'b.csv', url: 'https://files.test/b.csv' })
  other.emit(item, agentPage)
  writeFileSync(item.savePath, 'data')
  item.finish('completed')
  assert.equal(marks.length, 0, 'not before it is marked')
  await marked()
  assert.equal(marks.length, 1)
  assert.match(marks[0] ?? '', MARKED)
  assert.deepEqual([session.downloadedUrls, downloads.list()], [[], []])
  // Now: it saves into the folder that goes when the test ends.
  direct.dispose()
})

void test('a disk that cannot hold the mark keeps the download and hands it over', async (t) => {
  const { downloads, start, answer, got } = asking(t, agentPage)
  const fail = (): never => {
    throw Object.assign(new Error('no attributes here'), { code: 'ENOTSUP' })
  }
  const { writeFile: write } = fs.promises
  t.mock.method(childProcess, 'execFile', fail)
  t.mock.method(fs.promises, 'writeFile', async (...args: Parameters<typeof write>) => {
    if (typeof args[0] === 'string' && args[0].endsWith(':Zone.Identifier')) fail()
    await write(...args)
  })
  t.mock.method(console, 'error', () => undefined)
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  start().finish('completed')
  await answer(true)
  assert.equal(readFileSync(got[0] ?? '', 'utf8'), 'data')
  assert.equal(downloads.list()[0]?.state, 'completed')
})

void test('the browser goes on while downloads are marked, and they end in order', async (t) => {
  const { downloads, start, got } = asking(t, agentPage)
  const items = [start(personPage), start(personPage), start(personPage)]
  for (const item of items) item.finish('completed')
  assert.deepEqual(
    downloads.list().map(({ state }) => state),
    ['progressing', 'progressing', 'progressing'],
    'completed only once marked',
  )
  await marked()
  const done = downloads.list().toReversed()
  assert.deepEqual(
    done.map(({ state, savePath }) => [state, savePath]),
    items.map((item) => ['completed', item.savePath]),
  )
  for (const item of items) assert.match(markOf(item.savePath), MARKED)
  assert.deepEqual(got, [])
})

void test('a profile that closes while a download is marked loses nothing', async (t) => {
  const { downloads, open, start, answer, agentFolder, got } = asking(t, agentPage)
  const mine = start(personPage)
  const held = start()
  held.finish('completed')
  // The yes has been given, and neither mark is written yet.
  void answer(true)
  await Promise.resolve()
  mine.finish('completed')
  downloads.dispose()
  assert.match(markOf(mine.savePath), MARKED)
  assert.match(markOf(join(agentFolder, 'a.csv')), MARKED)
  assert.deepEqual(got, [join(agentFolder, 'a.csv')])
  assert.deepEqual(
    open()
      .list()
      .map(({ state }) => state),
    ['completed', 'completed'],
  )
  await marked()
})

void test('a file whose mark does not fit in the time to close is not handed over', async (t) => {
  const { downloads, open, start, answer, agentFolder, got, refused } = asking(t, agentPage)
  t.mock.method(console, 'error', () => undefined)
  const mine = start(personPage)
  const held = start()
  held.finish('completed')
  void answer(true)
  await Promise.resolve()
  mine.finish('completed')
  // Each look at the clock is ten seconds later: the time to close is over before a mark.
  let now = Date.now()
  t.mock.method(Date, 'now', () => (now += 10_000))
  downloads.dispose()
  await marked()
  // Linux has no mark to wait for, so none is late.
  const isMarking = process.platform !== 'linux'
  assert.deepEqual(
    open()
      .list()
      .map(({ state, savePath }) => [state, savePath === '']),
    isMarking
      ? [
          ['interrupted', true],
          ['interrupted', true],
        ]
      : [
          ['completed', false],
          ['completed', false],
        ],
  )
  // The person's file stays where it was saved; the held one goes, and the agent learns of none.
  assert.equal(readFileSync(mine.savePath, 'utf8'), 'data')
  assert.equal(existsSync(held.savePath), false)
  assert.deepEqual(got, isMarking ? [] : [join(agentFolder, 'a.csv')])
  assert.deepEqual(refused, isMarking ? ['a.csv'] : [])
})

void test('a redirect to the same address keeps who sent it, though the person pressed', (t) => {
  const { downloads, start, asked } = asking(t, agentPage)
  const url = 'https://files.test/a.csv'
  const agent = authorOf('agent-1', () => ({ ...claude, id: 'agent-1', ...silent }))
  downloads.requested(url, 'mainFrame', personPage, agent, 5)
  downloads.requested(url, 'mainFrame', personPage, person, 5)
  start(personPage)
  assert.equal(asked.length, 1)
})

void test('closing one profile leaves the files of an open one as they were', async (t) => {
  const closing = asking(t, agentPage)
  const staying = asking(t, agentPage)
  const other = staying.start(personPage)
  const mine = closing.start(personPage)
  other.finish('completed')
  mine.finish('completed')
  let now = Date.now()
  t.mock.method(Date, 'now', () => (now += 10_000))
  closing.downloads.dispose()
  assert.equal(staying.downloads.list()[0]?.state, 'progressing', 'still waiting for its own mark')
  await marked()
  assert.equal(staying.downloads.list()[0]?.state, 'completed')
  assert.match(markOf(other.savePath), MARKED)
})

void test('a profile closed with nothing to mark takes no time from the next one', async (t) => {
  const empty = asking(t, agentPage)
  const next = asking(t, agentPage)
  next.start(personPage).finish('completed')
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  empty.downloads.dispose()
  now += 4000
  next.downloads.dispose()
  assert.equal(next.downloads.list()[0]?.state, 'completed')
  await marked()
})

void test('the quit also marks what no profile waits for', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'fresta-quit-'))
  const path = join(folder, 'a.csv')
  writeFileSync(path, 'data')
  const waiting = markDownload(path)
  new AppContext({ userDataDir: folder, getLocale: () => 'en-US' }).dispose()
  assert.match(markOf(path), MARKED)
  await waiting
  rmSync(folder, { recursive: true, force: true })
})

void test('a file for the agent is marked before it gets its name', async (t) => {
  const { start, answer, agentFolder, got } = asking(t, agentPage)
  const rename = fs.renameSync
  let isAcross = false
  const named: string[] = []
  t.mock.method(fs, 'renameSync', (from: string, to: string) => {
    if (dirname(to) === agentFolder) {
      if (isAcross && from.endsWith('.csv')) {
        throw Object.assign(new Error('another disk'), { code: 'EXDEV' })
      }
      named.push(markOf(from))
    }
    rename(from, to)
  })
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  for (const across of [false, true]) {
    isAcross = across
    start().finish('completed')
    await answer(true)
    // A copy to another disk takes its time.
    await gone(() => got.length === (across ? 2 : 1))
  }
  assert.equal(named.length, 2)
  for (const mark of named) assert.match(mark, MARKED)
  assert.deepEqual(readdirSync(agentFolder).toSorted(), ['a 2.csv', 'a.csv'])
})

void test('a mark that warns of nothing is written again', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'fresta-zone-'))
  const { platform } = process
  Object.defineProperty(process, 'platform', { value: 'win32' })
  t.after(() => {
    Object.defineProperty(process, 'platform', { value: platform })
    rmSync(folder, { recursive: true, force: true })
  })
  // Elsewhere than on Windows the stream is a file of that name.
  const zoneAfter = async (name: string, zone: number): Promise<string> => {
    const path = join(folder, name)
    writeFileSync(path, 'data')
    writeFileSync(`${path}:Zone.Identifier`, `[ZoneTransfer]\r\nZoneId=${zone}\r\nHostUrl=x\r\n`)
    await markDownload(path)
    return readFileSync(`${path}:Zone.Identifier`, 'utf8')
  }
  assert.equal(await zoneAfter('local.csv', 0), '[ZoneTransfer]\r\nZoneId=3\r\n')
  assert.match(await zoneAfter('restricted.csv', 4), /ZoneId=4\r\nHostUrl=x/)
})

void test('what starts after its profile closed is let through only if it is the person doing', async (t) => {
  const { downloads, session, folder, open } = asking(t, agentPage)
  const from = (url: string): FakeDownload =>
    new FakeDownload({ filename: 'a.csv', url, initiatorOrigin: 'https://a.test' })
  for (const name of ['mine', 'twin']) {
    const url = `https://files.test/${name}.csv`
    downloads.requested(url, 'mainFrame', personPage, { by: 'person' })
  }
  downloads.dispose()
  const emit = (item: FakeDownload, page: DownloadPage): void => {
    session.emit(item, page)
  }
  const mine = from('https://files.test/mine.csv')
  emit(mine, personPage)
  assert.deepEqual([mine.getState(), dirname(mine.savePath)], ['progressing', join(folder, 'mine')])
  // Neither is on the disk yet, and both are called the same.
  const twin = from('https://files.test/twin.csv')
  emit(twin, personPage)
  assert.deepEqual([basename(mine.savePath), basename(twin.savePath)], ['a.csv', 'a 2.csv'])
  writeFileSync(mine.savePath, 'data')
  mine.finish('completed')
  assert.match(markOf(mine.savePath), MARKED)
  const other = from('https://files.test/other.csv')
  emit(other, agentPage)
  assert.deepEqual([other.getState(), other.savePath], ['cancelled', ''])
  // The profile opened again watches the same session: the closed one leaves its downloads alone.
  open().watch(
    session,
    driven(() => ({ by: 'person' })),
  )
  const next = from('https://files.test/next.csv')
  emit(next, personPage)
  assert.equal(next.getState(), 'progressing')
  await marked()
})
