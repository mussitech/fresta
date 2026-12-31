import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Bookmarks } from '../src/main/bookmarks.ts'
import { readSettings, writeSettings } from '../src/main/settings-file.ts'
import {
  BOOKMARK_EDITOR_EDGE,
  BOOKMARK_EDITOR_GAP,
  BOOKMARK_EDITOR_GUTTER,
  BOOKMARK_EDITOR_TOP_GUTTER,
  BOOKMARK_EDITOR_WIDTH,
  bookmarkEditorBounds,
  findBookmarkById,
  findBookmarkByUrl,
  flattenBookmarks,
  hasBookmarkUrl,
  MAX_BOOKMARK_FOLDER_NAME,
  MAX_BOOKMARK_ICON_CHARS,
  MAX_BOOKMARK_TITLE,
  moveLinkToFolder,
  moveLinkToRoot,
  parseBookmarkItems,
  reorderFolderLinks,
  reorderRootItems,
  updateBookmarkLink,
  type BookmarkItem,
} from '../src/shared/bookmarks.ts'
import { DEFAULT_SETTINGS, parseSettings } from '../src/shared/settings.ts'
import { TOOLBAR_HEIGHT } from '../src/shared/types.ts'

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

void test('updateBookmark and createFolder(moveBookmarkId) atomically rename, move root/folder/folder, and persist', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fresta-bm-editor-'))
  try {
    const file = join(dir, 'bookmarks.json')
    let changes = 0
    const store = new Bookmarks(file, () => {
      changes++
    })
    const alpha = store.add({ url: 'https://alpha.test/', title: 'Alpha', icon: '' })
    const beta = store.add({ url: 'https://beta.test/', title: 'Beta', icon: '' })
    const work = store.createFolder('Work')
    assert.ok(alpha && beta && work)

    assert.equal(store.findByUrl('https://alpha.test/')?.folderId, null)
    assert.equal(store.findLocation(alpha.id)?.link.title, 'Alpha')

    // Rename in place preserves root order.
    assert.equal(store.updateBookmark(alpha.id, '  Alpha Docs  ', null), true)
    assert.equal(store.items[0]?.type === 'link' && store.items[0].title === 'Alpha Docs', true)

    // Move root -> folder + rename in one atomic change.
    const beforeAtomic = changes
    assert.equal(store.updateBookmark(alpha.id, 'Alpha Work', work.id), true)
    assert.equal(changes, beforeAtomic + 1)
    assert.equal(store.findByUrl('https://alpha.test/')?.folderId, work.id)
    assert.equal(store.findLocation(alpha.id)?.link.title, 'Alpha Work')

    // Create a new folder and immediately assign the bookmark into it in one save.
    const beforeCreateMove = changes
    const reading = store.createFolder('Reading', alpha.id)
    assert.ok(reading)
    assert.equal(changes, beforeCreateMove + 1)
    assert.equal(store.findLocation(alpha.id)?.folderId, reading.id)
    assert.equal(store.findFolder(work.id)?.items.length, 0)
    assert.deepEqual(
      store.findFolder(reading.id)?.items.map((link) => link.id),
      [alpha.id],
    )

    // Blank title keeps existing title; unknown folder preserves current folder while applying rename.
    assert.equal(store.updateBookmark(alpha.id, '   ', reading.id), false)
    assert.equal(store.updateBookmark(alpha.id, 'Alpha Keep', 'missing-folder'), true)
    assert.equal(store.findLocation(alpha.id)?.folderId, reading.id)
    assert.equal(store.findLocation(alpha.id)?.link.title, 'Alpha Keep')

    // Move folder -> root + rename, and verify persistence across restart.
    assert.equal(store.updateBookmark(alpha.id, 'Alpha Root', null), true)
    assert.equal(store.findLocation(alpha.id)?.folderId, null)

    const reloaded = new Bookmarks(file, () => undefined)
    const loc = findBookmarkById(reloaded.items, alpha.id)
    assert.ok(loc)
    assert.equal(loc.folderId, null)
    assert.equal(loc.link.title, 'Alpha Root')
    assert.equal(findBookmarkByUrl(reloaded.items, 'https://beta.test/')?.link.id, beta.id)
    assert.deepEqual(updateBookmarkLink(reloaded.items, 'nonexistent', 'X', null), [
      ...reloaded.items,
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

void test('bookmarkEditorBounds anchors directly below trigger and clamps cleanly', () => {
  const wide = { width: 1360, height: 880 }
  const overhang = BOOKMARK_EDITOR_GUTTER - BOOKMARK_EDITOR_EDGE
  const triggerBottom = 49 + 32

  // Anchored directly 4px below the bookmark trigger button (never pushed below the bookmarks bar).
  const anchored = bookmarkEditorBounds(wide, 280, {
    x: 180,
    y: 49,
    width: 32,
    height: 32,
  })
  assert.deepEqual(anchored, {
    x: 180 - BOOKMARK_EDITOR_GUTTER,
    y: triggerBottom + BOOKMARK_EDITOR_GAP - BOOKMARK_EDITOR_TOP_GUTTER,
    width: BOOKMARK_EDITOR_WIDTH,
    height: 280,
  })
  assert.equal(anchored.y + BOOKMARK_EDITOR_TOP_GUTTER, triggerBottom + BOOKMARK_EDITOR_GAP)

  // Clamps inside left/right window edges and narrow 640x480 viewport height.
  const pastLeft = bookmarkEditorBounds(wide, 280, { x: 2, y: 49, height: 32 })
  assert.equal(pastLeft.x, -overhang)
  const pastRight = bookmarkEditorBounds(wide, 280, { x: 1320, y: 49, height: 32 })
  assert.equal(pastRight.x, wide.width - BOOKMARK_EDITOR_WIDTH + overhang)

  const narrow = bookmarkEditorBounds({ width: 640, height: 480 }, 520, {
    x: 112,
    y: 49,
    width: 32,
    height: 32,
  })
  assert.equal(narrow.width, BOOKMARK_EDITOR_WIDTH)
  assert.equal(narrow.y, triggerBottom + BOOKMARK_EDITOR_GAP - BOOKMARK_EDITOR_TOP_GUTTER)
  assert.equal(narrow.y + narrow.height, 480)

  // Missing height or non-finite anchor falls back safely to TOOLBAR_HEIGHT + gap.
  const missingHeight = bookmarkEditorBounds(wide, 280, { x: 180, y: 49 })
  assert.equal(missingHeight.y, TOOLBAR_HEIGHT + BOOKMARK_EDITOR_GAP - BOOKMARK_EDITOR_TOP_GUTTER)

  const fallback = bookmarkEditorBounds(wide, Number.NaN, {
    x: Number.NaN,
    y: Number.POSITIVE_INFINITY,
  })
  assert.equal(fallback.width, BOOKMARK_EDITOR_WIDTH)
  assert.equal(fallback.height, 1)
  assert.equal(fallback.y, TOOLBAR_HEIGHT + BOOKMARK_EDITOR_GAP - BOOKMARK_EDITOR_TOP_GUTTER)
})

void test('updateBookmark(newFolderName), ID-based deleteItem with stale/omitted folderId, MAX_BOOKMARK_TITLE clamping, and renameById', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fresta-bm-atomic-'))
  try {
    const file = join(dir, 'bookmarks.json')
    let changes = 0
    const store = new Bookmarks(file, () => {
      changes++
    })

    // MAX_BOOKMARK_TITLE clamping on parseBookmarkItems (structured + legacy) and store.add.
    const longTitle = 'T'.repeat(MAX_BOOKMARK_TITLE + 40)
    const longFolder = 'F'.repeat(MAX_BOOKMARK_FOLDER_NAME + 30)
    const parsedStructured = parseBookmarkItems(
      { items: [{ type: 'link', id: 'p1', url: 'https://parsed.test/', title: longTitle }] },
      seqIds(),
    )
    assert.equal(
      parsedStructured[0]?.type === 'link' ? parsedStructured[0].title.length : 0,
      MAX_BOOKMARK_TITLE,
    )
    const parsedLegacy = parseBookmarkItems(
      [{ url: 'https://legacy.test/', title: longTitle, icon: '' }],
      seqIds(),
    )
    assert.equal(
      parsedLegacy[0]?.type === 'link' ? parsedLegacy[0].title.length : 0,
      MAX_BOOKMARK_TITLE,
    )

    const alpha = store.add({ url: 'https://alpha.test/', title: longTitle, icon: '' })
    const beta = store.add({ url: 'https://beta.test/', title: 'Beta', icon: '' })
    assert.ok(alpha && beta)
    assert.equal(alpha.title.length, MAX_BOOKMARK_TITLE)

    // Atomic updateBookmark with newFolderName creates folder + renames + moves in ONE save.
    const beforeAtomic = changes
    const versionBefore = store.version
    assert.equal(
      store.updateBookmark(alpha.id, `  ${longTitle}  `, null, `  ${longFolder}  `),
      true,
    )
    assert.equal(changes, beforeAtomic + 1)
    assert.equal(store.version, versionBefore + 1)
    const alphaLoc = store.findLocation(alpha.id)
    assert.ok(alphaLoc && alphaLoc.folderId !== null)
    const createdFolder = store.findFolder(alphaLoc.folderId)
    assert.ok(createdFolder)
    assert.equal(createdFolder.name, 'F'.repeat(MAX_BOOKMARK_FOLDER_NAME))
    assert.equal(alphaLoc.link.title, 'T'.repeat(MAX_BOOKMARK_TITLE))

    // Atomic updateBookmark moving from existing folder into another new folder in ONE save.
    const beforeSecondMove = changes
    assert.equal(store.updateBookmark(alpha.id, 'Alpha Reading', null, '  Reading  '), true)
    assert.equal(changes, beforeSecondMove + 1)
    const readingLoc = store.findLocation(alpha.id)
    assert.ok(readingLoc && readingLoc.folderId !== null)
    assert.notEqual(readingLoc.folderId, createdFolder.id)
    assert.equal(store.findFolder(createdFolder.id)?.items.length, 0)
    assert.equal(store.findFolder(readingLoc.folderId)?.name, 'Reading')
    assert.equal(readingLoc.link.title, 'Alpha Reading')

    // Missing bookmark with newFolderName must not create an orphan folder.
    const countBeforeMissing = store.items.length
    assert.equal(store.updateBookmark('missing-id', 'Nope', null, 'Orphan'), false)
    assert.equal(store.items.length, countBeforeMissing)

    // Whitespace-only newFolderName falls back to target folderId without creating a folder.
    assert.equal(store.updateBookmark(beta.id, 'Beta In Reading', readingLoc.folderId, '   '), true)
    assert.equal(store.findLocation(beta.id)?.folderId, readingLoc.folderId)

    // ID-based link rename works on both folder children and root links, clamping to MAX_BOOKMARK_TITLE.
    const beforeRename = changes
    assert.equal(store.renameById(alpha.id, `  ${'R'.repeat(MAX_BOOKMARK_TITLE + 25)}  `), true)
    assert.equal(changes, beforeRename + 1)
    assert.equal(store.findLocation(alpha.id)?.link.title, 'R'.repeat(MAX_BOOKMARK_TITLE))
    assert.equal(store.renameById(alpha.id, '   '), false)
    assert.equal(store.renameById('missing-id', 'Ghost'), false)

    // URL-based rename also clamps to MAX_BOOKMARK_TITLE.
    store.rename('https://beta.test/', `  ${'U'.repeat(MAX_BOOKMARK_TITLE + 10)}  `)
    assert.equal(store.findLocation(beta.id)?.link.title, 'U'.repeat(MAX_BOOKMARK_TITLE))

    // Root link rename by ID.
    const gamma = store.add({ url: 'https://gamma.test/', title: 'Gamma', icon: '' })
    assert.ok(gamma)
    assert.equal(store.renameById(gamma.id, '  Gamma Root  '), true)
    assert.equal(store.findLocation(gamma.id)?.link.title, 'Gamma Root')

    // deleteItem with omitted folderId removes a bookmark inside a folder.
    assert.equal(store.deleteItem(alpha.id), true)
    assert.equal(store.findLocation(alpha.id), null)

    // deleteItem with stale folderId removes a bookmark moved to another folder.
    const staleFolderId = readingLoc.folderId
    assert.equal(store.updateBookmark(beta.id, 'Beta Moved', createdFolder.id), true)
    assert.equal(store.findLocation(beta.id)?.folderId, createdFolder.id)
    assert.equal(store.deleteItem(beta.id, staleFolderId), true)
    assert.equal(store.findLocation(beta.id), null)

    // deleteItem with stale folderId removes a bookmark moved back to root.
    assert.equal(store.updateBookmark(gamma.id, 'Gamma Folder', createdFolder.id), true)
    assert.equal(store.updateBookmark(gamma.id, 'Gamma Back', null), true)
    assert.equal(store.findLocation(gamma.id)?.folderId, null)
    assert.equal(store.deleteItem(gamma.id, createdFolder.id), true)
    assert.equal(store.findLocation(gamma.id), null)

    // Stale folderId never deletes a folder itself; omitting folderId deletes the folder.
    assert.equal(store.deleteItem(createdFolder.id, staleFolderId), false)
    assert.notEqual(store.findFolder(createdFolder.id), null)
    assert.equal(store.deleteItem(createdFolder.id), true)
    assert.equal(store.findFolder(createdFolder.id), null)

    // Reload verifies persistence of atomic changes and deletions.
    const reloaded = new Bookmarks(file, () => undefined)
    assert.equal(reloaded.list.length, 0)
    assert.deepEqual(
      reloaded.items.map((item) => (item.type === 'folder' ? item.name : item.url)),
      ['Reading'],
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
