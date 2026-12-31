/** A page the person wants to find again. Its address tells it from the others. */
export interface Bookmark {
  url: string
  title: string
  /** The picture of the site, as a data URL; empty when there is none. */
  icon: string
}

/** A single saved bookmark link in the structured bookmarks tree. */
export interface BookmarkLink {
  type: 'link'
  id: string
  url: string
  title: string
  /** The picture of the site, as a data URL; omitted when none. */
  icon?: string
}

/** A single-level folder holding bookmark links. */
export interface BookmarkFolder {
  type: 'folder'
  id: string
  name: string
  items: BookmarkLink[]
}

/** An entry at the root of the bookmarks bar: either a link or a folder of links. */
export type BookmarkItem = BookmarkLink | BookmarkFolder

export type BookmarkDropPosition = 'before' | 'after'

export const MAX_BOOKMARK_FOLDER_NAME = 120
export const MAX_BOOKMARK_ICON_CHARS = 131_072

const DATA_IMAGE_ICON =
  /^data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=]+$/i

export const isBookmarkDropPosition = (value: unknown): value is BookmarkDropPosition =>
  value === 'before' || value === 'after'

/** Keeps only bounded base64 `data:image/*` icons; drops remote URLs and oversized strings. */
export function keptBookmarkIcon(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_BOOKMARK_ICON_CHARS) {
    return ''
  }
  return DATA_IMAGE_ICON.test(value) ? value : ''
}

/** The address to keep for a page, without a password in it; null if it is not of the web. */
export function keptAddress(url: string): string | null {
  if (!/^https?:/i.test(url) || !URL.canParse(url)) return null
  const parsed = new URL(url)
  parsed.username = ''
  parsed.password = ''
  return parsed.href
}

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '')
const isUnknownArray = (value: unknown): value is readonly unknown[] => Array.isArray(value)

const defaultId = (): string => globalThis.crypto.randomUUID()

function pickUniqueId(raw: unknown, seen: Set<string>, makeId: () => string): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (trimmed !== '' && !seen.has(trimmed)) {
    seen.add(trimmed)
    return trimmed
  }
  let candidate = makeId()
  while (candidate === '' || seen.has(candidate)) {
    candidate = makeId()
  }
  seen.add(candidate)
  return candidate
}

function makeLink(id: string, url: string, title: string, icon: string): BookmarkLink {
  return icon === '' ? { type: 'link', id, url, title } : { type: 'link', id, url, title, icon }
}

function parseLink(
  entry: unknown,
  seenIds: Set<string>,
  seenUrls: Set<string>,
  makeId: () => string,
  requireType: boolean,
): BookmarkLink | null {
  if (typeof entry !== 'object' || entry === null) return null
  const raw: { type?: unknown; id?: unknown; url?: unknown; title?: unknown; icon?: unknown } =
    entry
  if (requireType && raw.type !== 'link') return null
  if (!requireType && raw.type !== undefined && raw.type !== 'link') return null
  const url = keptAddress(textOf(raw.url))
  if (url === null || seenUrls.has(url)) return null
  seenUrls.add(url)
  const id = pickUniqueId(raw.id, seenIds, makeId)
  return makeLink(id, url, textOf(raw.title), keptBookmarkIcon(raw.icon))
}

function parseFolder(
  entry: unknown,
  seenIds: Set<string>,
  seenUrls: Set<string>,
  makeId: () => string,
): BookmarkFolder | null {
  if (typeof entry !== 'object' || entry === null) return null
  const raw: { type?: unknown; id?: unknown; name?: unknown; items?: unknown } = entry
  if (raw.type !== 'folder') return null
  const name = textOf(raw.name).trim().slice(0, MAX_BOOKMARK_FOLDER_NAME)
  if (name === '' || !isUnknownArray(raw.items)) return null
  const id = pickUniqueId(raw.id, seenIds, makeId)
  const children: BookmarkLink[] = []
  for (const child of raw.items) {
    const parsed = parseLink(child, seenIds, seenUrls, makeId, true)
    if (parsed !== null) children.push(parsed)
  }
  return { type: 'folder', id, name, items: children }
}

/**
 * Parses bookmarks from untrusted JSON, supporting both legacy flat `Bookmark[]` arrays and
 * the structured `{ items: BookmarkItem[] }` format while rejecting invalid URLs or shapes.
 */
export function parseBookmarkItems(
  value: unknown,
  makeId: () => string = defaultId,
): BookmarkItem[] {
  const seenIds = new Set<string>()
  const seenUrls = new Set<string>()
  if (isUnknownArray(value)) {
    const items: BookmarkItem[] = []
    for (const entry of value) {
      const link = parseLink(entry, seenIds, seenUrls, makeId, false)
      if (link !== null) items.push(link)
    }
    return items
  }
  if (typeof value !== 'object' || value === null) return []
  const container: { items?: unknown } = value
  if (!isUnknownArray(container.items)) return []
  const items: BookmarkItem[] = []
  for (const entry of container.items) {
    if (typeof entry !== 'object' || entry === null) continue
    const typed: { type?: unknown } = entry
    if (typed.type === 'link') {
      const link = parseLink(entry, seenIds, seenUrls, makeId, true)
      if (link !== null) items.push(link)
    } else if (typed.type === 'folder') {
      const folder = parseFolder(entry, seenIds, seenUrls, makeId)
      if (folder !== null) items.push(folder)
    }
  }
  return items
}

/** Projects structured bookmark items into the flat `{ url, title, icon }[]` bookmark list. */
export function flattenBookmarks(items: readonly BookmarkItem[]): Bookmark[] {
  const result: Bookmark[] = []
  for (const item of items) {
    if (item.type === 'link') {
      result.push({ url: item.url, title: item.title, icon: item.icon ?? '' })
    } else {
      for (const link of item.items) {
        result.push({ url: link.url, title: link.title, icon: link.icon ?? '' })
      }
    }
  }
  return result
}

/** Whether any root link or folder child matches `url` (after normalizing via `keptAddress`). */
export function hasBookmarkUrl(items: readonly BookmarkItem[], url: string): boolean {
  const kept = keptAddress(url)
  if (kept === null) return false
  for (const item of items) {
    if (item.type === 'link') {
      if (item.url === kept) return true
    } else if (item.items.some((link) => link.url === kept)) {
      return true
    }
  }
  return false
}

/** Finds a root bookmark folder by ID, or returns null when absent. */
export function findBookmarkFolder(
  items: readonly BookmarkItem[],
  folderId: string,
): BookmarkFolder | null {
  for (const item of items) {
    if (item.type === 'folder' && item.id === folderId) return item
  }
  return null
}

/** Reorders a root link or folder before or after another root item. */
export function reorderRootItems(
  items: readonly BookmarkItem[],
  draggedId: string,
  targetId: string,
  position: BookmarkDropPosition,
): BookmarkItem[] {
  if (!isBookmarkDropPosition(position) || draggedId === targetId) return [...items]
  const dragged = items.find((item) => item.id === draggedId)
  if (!dragged || !items.some((item) => item.id === targetId)) return [...items]
  const without = items.filter((item) => item.id !== draggedId)
  const targetIndex = without.findIndex((item) => item.id === targetId)
  if (targetIndex === -1) return [...items]
  const insertAt = position === 'before' ? targetIndex : targetIndex + 1
  without.splice(insertAt, 0, dragged)
  return without
}

/** Reorders a link before or after another link inside the same folder. */
export function reorderFolderLinks(
  items: readonly BookmarkItem[],
  folderId: string,
  draggedId: string,
  targetId: string,
  position: BookmarkDropPosition,
): BookmarkItem[] {
  if (!isBookmarkDropPosition(position) || draggedId === targetId) return [...items]
  const folder = findBookmarkFolder(items, folderId)
  if (!folder) return [...items]
  const dragged = folder.items.find((link) => link.id === draggedId)
  if (!dragged || !folder.items.some((link) => link.id === targetId)) return [...items]
  const without = folder.items.filter((link) => link.id !== draggedId)
  const targetIndex = without.findIndex((link) => link.id === targetId)
  if (targetIndex === -1) return [...items]
  const insertAt = position === 'before' ? targetIndex : targetIndex + 1
  without.splice(insertAt, 0, dragged)
  return items.map((item) =>
    item.type === 'folder' && item.id === folderId ? { ...item, items: without } : item,
  )
}

/** Moves a link from the root bar or another folder into `targetFolderId` (never nesting folders). */
export function moveLinkToFolder(
  items: readonly BookmarkItem[],
  linkId: string,
  sourceFolderId: string | null,
  targetFolderId: string,
): BookmarkItem[] {
  if (sourceFolderId === targetFolderId) return [...items]
  if (!findBookmarkFolder(items, targetFolderId)) return [...items]
  let moving: BookmarkLink | undefined
  if (sourceFolderId === null) {
    const rootItem = items.find((item) => item.id === linkId)
    if (!rootItem || rootItem.type !== 'link') return [...items]
    moving = rootItem
  } else {
    const sourceFolder = findBookmarkFolder(items, sourceFolderId)
    if (!sourceFolder) return [...items]
    moving = sourceFolder.items.find((link) => link.id === linkId)
    if (!moving) return [...items]
  }
  const movedLink = moving
  const next: BookmarkItem[] = []
  for (const item of items) {
    if (sourceFolderId === null && item.type === 'link' && item.id === linkId) continue
    if (item.type === 'folder' && item.id === sourceFolderId) {
      next.push({ ...item, items: item.items.filter((link) => link.id !== linkId) })
    } else if (item.type === 'folder' && item.id === targetFolderId) {
      next.push({ ...item, items: [...item.items, movedLink] })
    } else {
      next.push(item)
    }
  }
  return next
}

/** Moves a link out of a folder back to the root bar, optionally placed relative to `targetId`. */
export function moveLinkToRoot(
  items: readonly BookmarkItem[],
  folderId: string,
  linkId: string,
  targetId?: string,
  position: BookmarkDropPosition = 'after',
): BookmarkItem[] {
  const folder = findBookmarkFolder(items, folderId)
  if (!folder) return [...items]
  const moving = folder.items.find((link) => link.id === linkId)
  if (!moving) return [...items]
  const without: BookmarkItem[] = items.map((item) =>
    item.type === 'folder' && item.id === folderId
      ? { ...item, items: item.items.filter((link) => link.id !== linkId) }
      : item,
  )
  if (targetId !== undefined && isBookmarkDropPosition(position)) {
    const targetIndex = without.findIndex((item) => item.id === targetId)
    if (targetIndex !== -1) {
      const insertAt = position === 'before' ? targetIndex : targetIndex + 1
      without.splice(insertAt, 0, moving)
      return without
    }
  }
  without.push(moving)
  return without
}
