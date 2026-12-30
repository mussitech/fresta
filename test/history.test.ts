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
  for (const page of ['a', 'b', 'a']) history.add(`https://news.test/shop-${page}`, 'News', null)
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
