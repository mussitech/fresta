import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { freePath } from '../src/main/agents/downloads.ts'
import {
  Downloads,
  type DownloadAgent,
  type DownloadDeps,
  type DownloadPage,
  type DownloadSession,
  type LiveDownload,
} from '../src/main/downloads.ts'
import { sanitizeDownloadUrl } from '../src/shared/downloads.ts'
import { settingsSectionOf } from '../src/shared/settings.ts'

class FakeDownload implements LiveDownload {
  filename: string
  url: string
  savePath: string
  receivedBytes: number
  totalBytes: number
  mimeType: string
  initiatorOrigin: string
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

function makeDeps(agentFolder: string): {
  deps: DownloadDeps
  opened: string[]
  shown: string[]
  copied: string[]
} {
  const opened: string[] = []
  const shown: string[] = []
  const copied: string[] = []
  return {
    opened,
    shown,
    copied,
    deps: {
      agentFolder: () => agentFolder,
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

  assert.equal(settingsSectionOf('fresta://downloads'), 'downloads')
  assert.equal(settingsSectionOf('fresta://settings/downloads'), 'downloads')
})

void test('freePath deduplicates against existing files and reserved in-flight paths', (t) => {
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
  assert.equal(freePath(folder, '../../escape.txt', reserved), join(folder, 'escape.txt'))
  assert.equal(freePath(folder, '', reserved), join(folder, 'download'))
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
  downloads.watch(session, () => undefined)
  downloads.watch(session, () => undefined)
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

  assert.equal(statSync(storePath).mode & 0o777, 0o600)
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
  const { deps, opened, shown, copied } = makeDeps(join(folder, 'agent'))
  const session = new FakeSession()
  const downloads = new Downloads(storePath, () => undefined, deps)
  downloads.watch(session, () => undefined)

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
  assert.deepEqual(downloads.summary(), { active: 0, progress: null, count: 200 })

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
  assert.deepEqual(downloads.summary(), { active: 2, progress: 0.5, count: 200 })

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
  assert.deepEqual(downloads.summary(), { active: 3, progress: null, count: 200 })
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
  assert.deepEqual(downloads.summary(), { active: 2, progress: 0.5, count: 2 })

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

void test('agent downloads preserve auto-save, dedup, logging, and addDownload', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'fresta-dl-agent-'))
  t.after(() => {
    rmSync(folder, { recursive: true, force: true })
  })
  const agentFolder = join(folder, 'Fresta')
  const { deps } = makeDeps(agentFolder)
  const logs: string[] = []
  const added: string[] = []
  const agent: DownloadAgent = {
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
  downloads.watch(session, (pageId) => (pageId === 7 ? agent : undefined))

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
  downloads.watch(defaultSession, () => undefined, 'persist:default')
  downloads.watch(accountSession, () => undefined, 'persist:account-work')
  downloads.watch(privateSession, () => undefined, 'apart-private-123')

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
  downloads.watch(session, () => undefined, 'persist:default')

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
  downloads.watch(session, () => undefined, 'persist:default')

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
