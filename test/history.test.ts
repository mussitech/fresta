import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Bookmarks } from '../src/main/bookmarks.ts'
import { History } from '../src/main/history.ts'
import { SavedTabs } from '../src/main/saved-tabs.ts'
import { completionOf } from '../src/shared/visits.ts'

const newHistory = (path = join(mkdtempSync(join(tmpdir(), 'history-')), 'history')): History =>
  new History(path, () => undefined)
const urlsOf = (list: { url: string }[]): string[] => list.map(({ url }) => url)

void test('visits survive a restart, say who made them, and hold no password', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'history-')), 'history')
  const history = newHistory(path)
  history.add('https://ana:secret@shop.test/', '', null)
  history.setTitle('https://shop.test/', 'Shop', null)
  history.add('https://shop.test/#cart', '', null)
  history.add('https://docs.test/', 'Docs', 'Claude')
  history.add('about:blank', '', null)
  history.save()
  const again = newHistory(path)
  assert.deepEqual(urlsOf(again.list('', 'all')), ['https://docs.test/', 'https://shop.test/'])
  assert.equal(again.list('SHOP', 'person')[0]?.title, 'Shop')
  assert.deepEqual(urlsOf(again.list('', 'agents')), ['https://docs.test/'])
  again.clear()
  assert.deepEqual(newHistory(path).list('', 'all'), [])
})

void test('suggests what starts as typed, then what the person opens most', () => {
  const history = newHistory()
  for (const page of ['a', 'b', 'a'])
    history.add(`https://news.test/shop-${page}`, `News ${page}`, null)
  for (const page of ['1', '2', '3']) history.add(`https://x.test/${page}/shop`, '', 'Claude')
  history.add('https://www.shop.test/', 'Shop', 'Claude')
  const found = urlsOf(history.suggest('shop'))
  assert.deepEqual(found.slice(0, 3), [
    'https://www.shop.test/',
    'https://news.test/shop-a',
    'https://news.test/shop-b',
  ])
  assert.deepEqual(history.suggest('  '), [])
})

void test('completes the site first, and the whole address after a slash', () => {
  const page = { url: 'http://www.shop.test/cart/2', title: '' }
  assert.deepEqual(completionOf('Sho', page), { title: 'Shop.test', url: 'http://www.shop.test' })
  assert.equal(completionOf('shop.test/c', page)?.title, 'shop.test/cart/2')
  assert.equal(completionOf('cart', page), null)
})

void test('no step of signing in is suggested, and a page that only sounds like one is', () => {
  const history = newHistory()
  const token = 'Ab1'.repeat(20)
  const google = 'https://accounts.google.com/v3/signin'
  for (const step of ['challenge/ipp/verify', 'challenge/pwd'])
    history.add(`${google}/${step}?TL=${token}&authuser=1`, 'Gmail', null)
  history.add(`https://app.test/auth/callback?code=${token}&state=1`, 'Gmail', null)
  history.add(`https://app.test/welcome?token=${token}`, 'Gmail', null)
  history.add('https://app.test/users/sign_in', 'Gmail', null)
  history.add('https://mail.google.com/mail/u/0/#inbox', 'Inbox - Gmail', null)
  assert.deepEqual(urlsOf(history.suggest('gmail')), ['https://mail.google.com/mail/u/0/#inbox'])
  history.add('https://blog.test/blog/login-design', 'Gmail', null)
  history.add('https://code.test/acme/signin', 'acme/signin', null)
  assert.equal(history.suggest('design').length, 1)
  assert.equal(history.suggest('acme').length, 1)
  // A token address waits for a path to be typed, not just its site.
  assert.deepEqual(urlsOf(history.suggest('app.test/')), ['https://app.test/users/sign_in'])
  // Typing its address, or a bookmark, asks for the plain sign-in page.
  const plain = 'https://app.test/users/sign_in'
  assert.deepEqual(urlsOf(history.suggest('app.test/users')), [plain])
  assert.deepEqual(urlsOf(history.suggest('sign_in', [{ url: plain, title: '' }])), [plain])
})

void test('pages of one title take one line, and one site leaves room for others', () => {
  const history = newHistory()
  history.add('https://video.test/watch?v=1', 'Cats', null)
  history.add('https://video.test/watch?v=2', 'Dogs', null)
  history.add('https://video.test/watch?v=3', 'Cats', null)
  history.add('https://video.test/watch?v=4', '', null)
  assert.equal(history.suggest('video').length, 2)
  assert.deepEqual(urlsOf(history.suggest('dogs')), ['https://video.test/watch?v=2'])
  for (const page of [1, 2, 3, 4, 5, 6])
    history.add(`https://wiki.test/${String(page)}`, `Note ${String(page)}`, null)
  history.add('https://wiki.test/', 'Wiki', null)
  history.add('https://other.test/wiki', 'About wikis', null)
  const found = urlsOf(history.suggest('wiki'))
  assert.equal(found[0], 'https://wiki.test/')
  assert.ok(found.includes('https://other.test/wiki'))
})

void test('what is typed is never hidden, and no amount of visits passes it', () => {
  const history = newHistory()
  history.add('https://router.local/login', 'Router', null)
  assert.deepEqual(urlsOf(history.suggest('router')), ['https://router.local/login'])
  for (let visit = 0; visit < 150; visit++) {
    history.add('https://news.test/all-about-shops', 'News', null)
    history.add(`https://news.test/${String(visit % 2)}`, 'Other', null)
  }
  history.add('https://www.shop.test/', 'Shop', 'Claude')
  assert.equal(urlsOf(history.suggest('www.shop'))[0], 'https://www.shop.test/')
})

void test('a sign-in page takes no place from an ordinary page of its site', () => {
  const history = newHistory()
  for (const page of ['login', 'login', 'login', 'orders'])
    history.add(`https://app.test/${page}`, 'App', null)
  assert.deepEqual(urlsOf(history.suggest('app')), ['https://app.test/orders'])
})

void test('two bookmarks of one title keep their own lines', () => {
  const bookmarks = ['a', 'b'].map((page) => ({ url: `https://wiki.test/${page}`, title: 'Wiki' }))
  assert.equal(newHistory().suggest('wiki', bookmarks).length, 2)
})

void test('tabs and bookmarks survive a restart, hold no password, and a damaged file is no trouble', () => {
  const folder = mkdtempSync(join(tmpdir(), 'kept-'))
  const page = { url: 'https://ana:secret@shop.test/', title: 'Shop', icon: '' }
  const past = { back: [{ url: page.url, title: 'Before' }], forward: [] }
  const [tabs, marks] = [join(folder, 'tabs'), join(folder, 'marks')]
  const opened = (): SavedTabs =>
    new SavedTabs(tabs, () => ({ tabs: [{ ...page, accountId: 'x', ...past }], active: 0 }))
  const marked = (): Bookmarks => new Bookmarks(marks, () => undefined)
  marked().toggle(page)
  opened().finish()
  for (const path of [tabs, marks]) assert.doesNotMatch(readFileSync(path, 'utf8'), /secret/)
  const kept = { ...page, url: 'https://shop.test/' }
  const back = [{ url: kept.url, title: 'Before' }]
  assert.deepEqual(opened().read(), {
    tabs: [{ ...kept, accountId: 'x', back, forward: [] }],
    active: 0,
  })
  assert.deepEqual(marked().list, [kept])
  marked().toggle(page)
  assert.deepEqual(marked().list, [])
  for (const path of [tabs, marks]) writeFileSync(path, '{"tabs":[1,null,{"url":"file:///x"}')
  assert.deepEqual(opened().read().tabs, [])
  assert.deepEqual(marked().list, [])
})
