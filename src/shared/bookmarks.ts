import { TOOLBAR_HEIGHT } from './types.ts'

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

/** A bookmark link together with its containing folder ID (`null` when on the root bar). */
export interface BookmarkLocation {
  link: BookmarkLink
  folderId: string | null
}

/** Live state shown by the `#bookmark-editor` popover while open. */
export interface BookmarkEditorState {
  mode: 'added' | 'edit'
  id: string
  url: string
  title: string
  icon?: string
  folderId: string | null
  tabId: number
}

export type BookmarkDropPosition = 'before' | 'after'

export const MAX_BOOKMARK_FOLDER_NAME = 120
export const MAX_BOOKMARK_TITLE = 200
export const MAX_BOOKMARK_ICON_CHARS = 131_072
export const BOOKMARK_EDITOR_WIDTH = 364
export const BOOKMARK_EDITOR_GUTTER = 16
export const BOOKMARK_EDITOR_TOP_GUTTER = 12
export const BOOKMARK_EDITOR_GAP = 4
export const BOOKMARK_EDITOR_EDGE = 8
export const BOOKMARK_EDITOR_DEFAULT_X = 122

export interface BookmarkEditorAnchor {
  x?: number
  y?: number
  width?: number
  height?: number
}

export interface BookmarkEditorRect {
  x: number
  y: number
  width: number
  height: number
}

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
  return makeLink(
    id,
    url,
    textOf(raw.title).slice(0, MAX_BOOKMARK_TITLE),
    keptBookmarkIcon(raw.icon),
  )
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

/** Finds a bookmark link anywhere in the tree by URL (normalized via `keptAddress`). */
export function findBookmarkByUrl(
  items: readonly BookmarkItem[],
  url: string,
): BookmarkLocation | null {
  const kept = keptAddress(url)
  if (kept === null) return null
  for (const item of items) {
    if (item.type === 'link') {
      if (item.url === kept) return { link: item, folderId: null }
    } else {
      const child = item.items.find((link) => link.url === kept)
      if (child !== undefined) return { link: child, folderId: item.id }
    }
  }
  return null
}

/** Finds a bookmark link anywhere in the tree by ID, returning its link and containing folder ID. */
export function findBookmarkById(
  items: readonly BookmarkItem[],
  id: string,
): BookmarkLocation | null {
  if (id === '') return null
  for (const item of items) {
    if (item.type === 'link') {
      if (item.id === id) return { link: item, folderId: null }
    } else {
      const child = item.items.find((link) => link.id === id)
      if (child !== undefined) return { link: child, folderId: item.id }
    }
  }
  return null
}

/** Atomically renames a bookmark link and optionally moves it between root and any existing folder. */
export function updateBookmarkLink(
  items: readonly BookmarkItem[],
  id: string,
  title: string,
  targetFolderId: string | null,
): BookmarkItem[] {
  const found = findBookmarkById(items, id)
  if (!found) return [...items]
  const trimmedTitle = title.trim().slice(0, MAX_BOOKMARK_TITLE)
  const nextLink: BookmarkLink =
    trimmedTitle !== '' && trimmedTitle !== found.link.title
      ? { ...found.link, title: trimmedTitle }
      : found.link
  const validTarget =
    targetFolderId === null || findBookmarkFolder(items, targetFolderId) !== null
      ? targetFolderId
      : found.folderId

  if (validTarget === found.folderId) {
    if (nextLink === found.link) return [...items]
    return items.map((item): BookmarkItem => {
      if (found.folderId === null) {
        return item.type === 'link' && item.id === id ? nextLink : item
      }
      if (item.type === 'folder' && item.id === found.folderId) {
        return {
          ...item,
          items: item.items.map((link) => (link.id === id ? nextLink : link)),
        }
      }
      return item
    })
  }

  const next: BookmarkItem[] = []
  for (const item of items) {
    if (found.folderId === null && item.type === 'link' && item.id === id) continue
    if (item.type === 'folder' && item.id === found.folderId) {
      next.push({ ...item, items: item.items.filter((link) => link.id !== id) })
    } else if (item.type === 'folder' && item.id === validTarget) {
      next.push({ ...item, items: [...item.items, nextLink] })
    } else {
      next.push(item)
    }
  }
  if (validTarget === null) {
    next.push(nextLink)
  }
  return next
}

/** Computes clamped popover bounds for `#bookmark-editor`, left-aligned directly below the bookmark trigger. */
export function bookmarkEditorBounds(
  window: { width: number; height: number },
  height: number,
  anchor?: BookmarkEditorAnchor | null,
): BookmarkEditorRect {
  const winW = Number.isFinite(window.width)
    ? Math.max(1, Math.floor(window.width))
    : BOOKMARK_EDITOR_WIDTH + 2 * BOOKMARK_EDITOR_EDGE
  const winH = Number.isFinite(window.height)
    ? Math.max(1, Math.floor(window.height))
    : TOOLBAR_HEIGHT + 2 * BOOKMARK_EDITOR_EDGE + 1
  const width = Math.min(BOOKMARK_EDITOR_WIDTH, Math.max(1, winW - 2 * BOOKMARK_EDITOR_EDGE))
  const safeHeight = Number.isFinite(height) ? Math.max(1, Math.ceil(height)) : 1
  const anchorX =
    anchor !== null &&
    anchor !== undefined &&
    typeof anchor.x === 'number' &&
    Number.isFinite(anchor.x)
      ? anchor.x
      : null
  const anchorY =
    anchor !== null &&
    anchor !== undefined &&
    typeof anchor.y === 'number' &&
    Number.isFinite(anchor.y)
      ? anchor.y
      : null
  const anchorHeight =
    anchor !== null &&
    anchor !== undefined &&
    typeof anchor.height === 'number' &&
    Number.isFinite(anchor.height) &&
    anchor.height >= 0
      ? anchor.height
      : null
  const overhang = BOOKMARK_EDITOR_GUTTER - BOOKMARK_EDITOR_EDGE
  const hasFullWidth = winW >= BOOKMARK_EDITOR_WIDTH
  const minX = hasFullWidth
    ? -overhang
    : winW >= width + 2 * BOOKMARK_EDITOR_EDGE
      ? BOOKMARK_EDITOR_EDGE
      : 0
  const maxX = Math.max(
    minX,
    hasFullWidth ? winW - width + overhang : winW - width - BOOKMARK_EDITOR_EDGE,
  )
  const fallbackX =
    winW > 1400
      ? Math.max(BOOKMARK_EDITOR_DEFAULT_X, Math.round((winW - 1120) / 2))
      : BOOKMARK_EDITOR_DEFAULT_X
  const rawX = (anchorX ?? fallbackX) - BOOKMARK_EDITOR_GUTTER
  const x = Math.round(Math.max(minX, Math.min(rawX, maxX)))
  const rawCardTop =
    anchorY !== null && anchorHeight !== null
      ? Math.max(0, anchorY + anchorHeight) + BOOKMARK_EDITOR_GAP
      : TOOLBAR_HEIGHT + BOOKMARK_EDITOR_GAP
  const rawY = Math.max(0, rawCardTop - BOOKMARK_EDITOR_TOP_GUTTER)
  const y = Math.round(Math.min(rawY, Math.max(0, winH - BOOKMARK_EDITOR_EDGE - 1)))
  const maxHeight = Math.max(1, winH - y)
  return {
    x,
    y,
    width,
    height: Math.min(safeHeight, maxHeight),
  }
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
