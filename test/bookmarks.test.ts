import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Bookmarks } from '../src/main/bookmarks.ts'
import { readSettings, writeSettings } from '../src/main/settings-file.ts'
import {
  flattenBookmarks,
  hasBookmarkUrl,
  MAX_BOOKMARK_ICON_CHARS,
  moveLinkToFolder,
  moveLinkToRoot,
  parseBookmarkItems,
  reorderFolderLinks,
  reorderRootItems,
  type BookmarkItem,
} from '../src/shared/bookmarks.ts'
import { DEFAULT_SETTINGS, parseSettings } from '../src/shared/settings.ts'

const seqIds = (): (() => string) => {
  let n = 0
  return () => `id-${++n}`
}

void test('migrates legacy flat bookmark arrays, preserves exact flat list shape, and persists structured items', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fresta-bm-legacy-'))
  try {
    const file = join(dir, 'bookmarks.json')
    writeFileSync(
      file,
      JSON.stringify([
        { url: 'https://user:secret@alpha.test/a', title: 'Alpha', icon: '' },
        { url: 'https://beta.test/b', title: 'Beta', icon: 'data:image/png;base64,AA==' },
        { url: 'file:///etc/passwd', title: 'Invalid', icon: '' },
      ]),
    )
    const store = new Bookmarks(file, () => undefined)
    assert.deepEqual(store.list, [
      { url: 'https://alpha.test/a', title: 'Alpha', icon: '' },
      { url: 'https://beta.test/b', title: 'Beta', icon: 'data:image/png;base64,AA==' },
    ])
    assert.equal(store.items.length, 2)
    assert.equal(store.has('https://alpha.test/a'), true)
    assert.equal(store.has('https://gamma.test/'), false)

    const folder = store.createFolder('Reading')
    assert.ok(folder)
    assert.doesNotMatch(readFileSync(file, 'utf8'), /secret/)

    const reloaded = new Bookmarks(file, () => undefined)
    assert.equal(reloaded.items.length, 3)
    assert.equal(reloaded.items[2]?.type, 'folder')
    assert.deepEqual(reloaded.list, [
      { url: 'https://alpha.test/a', title: 'Alpha', icon: '' },
      { url: 'https://beta.test/b', title: 'Beta', icon: 'data:image/png;base64,AA==' },
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

void test('folder create, rename, move in/out, reorder, and delete stay consistent across restarts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fresta-bm-ops-'))
  try {
    const file = join(dir, 'bookmarks.json')
    const store = new Bookmarks(file, () => undefined)
    const first = store.add({ url: 'https://one.test/', title: 'One', icon: '' })
    const second = store.add({ url: 'https://two.test/', title: 'Two', icon: '' })
    const third = store.add({ url: 'https://three.test/', title: 'Three', icon: '' })
    assert.ok(first && second && third)

    // Blank folder name is rejected.
    assert.equal(store.createFolder('   '), null)
    const work = store.createFolder('  Work  ')
    assert.ok(work)
    assert.equal(work.name, 'Work')

    // Reorder root items.
    assert.equal(store.moveItem({ id: third.id, targetId: first.id, position: 'before' }), true)
    assert.deepEqual(
      store.items.map((item) => item.id),
      [third.id, first.id, second.id, work.id],
    )

    // Move two links into folder and reorder inside the folder.
    assert.equal(store.moveItem({ id: first.id, toFolderId: work.id }), true)
    assert.equal(store.moveItem({ id: second.id, toFolderId: work.id }), true)
    assert.deepEqual(
      store.findFolder(work.id)?.items.map((link) => link.id),
      [first.id, second.id],
    )
    assert.equal(
      store.moveItem({
        id: second.id,
        fromFolderId: work.id,
        toFolderId: work.id,
        targetId: first.id,
        position: 'before',
      }),
      true,
    )
    assert.deepEqual(
      store.findFolder(work.id)?.items.map((link) => link.id),
      [second.id, first.id],
    )

    // Star/list sees links inside folders, and removing by URL cleans folder child while keeping folder.
    assert.equal(store.has('https://one.test/'), true)
    assert.equal(store.list.length, 3)
    store.rename('https://two.test/', 'Two Renamed')
    assert.equal(store.findLink(second.id, work.id)?.title, 'Two Renamed')
    store.toggle({ url: 'https://one.test/', title: 'One', icon: '' })
    assert.equal(store.has('https://one.test/'), false)
    assert.deepEqual(
      store.findFolder(work.id)?.items.map((link) => link.id),
      [second.id],
    )

    // Move link back out to root before `third`, rename folder, reload, then delete folder.
    assert.equal(
      store.moveItem({
        id: second.id,
        fromFolderId: work.id,
        targetId: third.id,
        position: 'before',
      }),
      true,
    )
    assert.equal(store.renameFolder(work.id, 'Archive'), true)
    assert.equal(store.renameFolder(work.id, '   '), false)

    const reloaded = new Bookmarks(file, () => undefined)
    assert.deepEqual(
      reloaded.items.map((item) => (item.type === 'folder' ? item.name : item.url)),
      ['https://two.test/', 'https://three.test/', 'Archive'],
    )
    assert.equal(reloaded.deleteItem(work.id), true)
    assert.equal(reloaded.findFolder(work.id), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

void test('pure bookmark tree helpers enforce 1-level folders and reject invalid payloads', () => {
  const parsed = parseBookmarkItems(
    {
      items: [
        null,
        42,
        { type: 'link', id: 'dup', url: 'https://a.test/', title: 'A' },
        { type: 'link', id: 'dup', url: 'javascript:alert(1)', title: 'Bad' },
        { type: 'link', id: 'dup', url: 'http://b.test/page', title: 'B' },
        { type: 'folder', id: 'empty-name', name: '   ', items: [] },
        { type: 'folder', id: 'bad-items', name: 'Broken', items: 'nope' },
        {
          type: 'folder',
          id: 'f1',
          name: 'Docs',
          items: [
            { type: 'link', id: 'c1', url: 'https://c.test/', title: 'C' },
            { type: 'folder', id: 'nested', name: 'Nested', items: [] },
            { type: 'link', id: 'bad-url', url: 'chrome://settings', title: 'Nope' },
          ],
        },
        { type: 'folder', id: 'f2', name: 'Other', items: [] },
      ],
    },
    seqIds(),
  )

  assert.equal(parsed.length, 4)
  assert.equal(parsed[0]?.id, 'dup')
  assert.notEqual(parsed[1]?.id, 'dup')
  const docsFolder = parsed[2]
  assert.ok(docsFolder && docsFolder.type === 'folder')
  assert.deepEqual(
    docsFolder.items.map((link) => link.id),
    ['c1'],
  )
  assert.equal(hasBookmarkUrl(parsed, 'https://c.test/'), true)
  assert.equal(hasBookmarkUrl(parsed, 'javascript:alert(1)'), false)
  assert.deepEqual(flattenBookmarks(parsed), [
    { url: 'https://a.test/', title: 'A', icon: '' },
    { url: 'http://b.test/page', title: 'B', icon: '' },
    { url: 'https://c.test/', title: 'C', icon: '' },
  ])

  // Folders cannot be moved into another folder.
  const unchangedFolderMove = moveLinkToFolder(parsed, 'f1', null, 'f2')
  assert.deepEqual(unchangedFolderMove, parsed)

  // Reorder and move helpers handle unknown IDs and round-trip cleanly.
  assert.deepEqual(reorderRootItems(parsed, 'missing', 'f1', 'before'), parsed)
  assert.deepEqual(reorderFolderLinks(parsed, 'missing', 'c1', 'c1', 'after'), parsed)

  const movedOut: BookmarkItem[] = moveLinkToRoot(parsed, 'f1', 'c1')
  assert.equal(movedOut.at(-1)?.id, 'c1')
  const movedIntoF2 = moveLinkToFolder(movedOut, 'c1', null, 'f2')
  const f2 = movedIntoF2.find((item) => item.id === 'f2')
  assert.equal(f2?.type === 'folder' && f2.items[0]?.id === 'c1', true)
})

void test('parseBookmarkItems sanitizes icons and deduplicates URLs across root and folders', () => {
  const validIcon = 'data:image/png;base64,AA=='
  const oversizedIcon = `data:image/png;base64,${'A'.repeat(MAX_BOOKMARK_ICON_CHARS)}`
  const parsed = parseBookmarkItems(
    {
      items: [
        { type: 'link', id: 'ok', url: 'https://user:pass@a.test/', title: 'A', icon: validIcon },
        { type: 'link', id: 'dup-root', url: 'https://a.test/', title: 'A Dup', icon: validIcon },
        {
          type: 'link',
          id: 'tracker',
          url: 'https://b.test/',
          title: 'B',
          icon: 'https://tracker.example/pixel',
        },
        {
          type: 'folder',
          id: 'f1',
          name: 'Docs',
          items: [
            { type: 'link', id: 'dup-folder', url: 'https://a.test/', title: 'A In Folder' },
            {
              type: 'link',
              id: 'oversized',
              url: 'https://c.test/',
              title: 'C',
              icon: oversizedIcon,
            },
            {
              type: 'link',
              id: 'dup-in-folder',
              url: 'https://c.test/',
              title: 'C Dup',
              icon: validIcon,
            },
          ],
        },
      ],
    },
    seqIds(),
  )

  const flat = flattenBookmarks(parsed)
  assert.deepEqual(flat, [
    { url: 'https://a.test/', title: 'A', icon: validIcon },
    { url: 'https://b.test/', title: 'B', icon: '' },
    { url: 'https://c.test/', title: 'C', icon: '' },
  ])
  assert.equal(new Set(flat.map((bookmark) => bookmark.url)).size, flat.length)

  const legacyDedup = parseBookmarkItems(
    [
      { url: 'https://d.test/', title: 'D1', icon: 'https://tracker.example/pixel' },
      { url: 'https://d.test/', title: 'D2', icon: validIcon },
    ],
    seqIds(),
  )
  assert.deepEqual(flattenBookmarks(legacyDedup), [
    { url: 'https://d.test/', title: 'D1', icon: '' },
  ])
})

void test('showBookmarksBar setting validates and persists safely', () => {
  assert.equal(DEFAULT_SETTINGS.showBookmarksBar, false)

  const enabled = parseSettings({ showBookmarksBar: true })
  assert.equal(enabled.showBookmarksBar, true)
  assert.equal(parseSettings({ showBookmarksBar: 'yes' }, enabled).showBookmarksBar, true)
  assert.equal(parseSettings({ showBookmarksBar: 1 }).showBookmarksBar, false)

  const dir = mkdtempSync(join(tmpdir(), 'fresta-bm-settings-'))
  try {
    const file = join(dir, 'settings.json')
    writeSettings(file, enabled)
    assert.equal(readSettings(file).showBookmarksBar, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
