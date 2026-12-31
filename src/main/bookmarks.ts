import { randomUUID } from 'node:crypto'
import {
  findBookmarkById,
  findBookmarkByUrl,
  findBookmarkFolder,
  flattenBookmarks,
  hasBookmarkUrl,
  isBookmarkDropPosition,
  keptAddress,
  keptBookmarkIcon,
  MAX_BOOKMARK_FOLDER_NAME,
  MAX_BOOKMARK_TITLE,
  moveLinkToFolder,
  moveLinkToRoot,
  parseBookmarkItems,
  reorderFolderLinks,
  reorderRootItems,
  updateBookmarkLink,
  type Bookmark,
  type BookmarkDropPosition,
  type BookmarkFolder,
  type BookmarkItem,
  type BookmarkLink,
  type BookmarkLocation,
} from '../shared/bookmarks.ts'
import { readJson, writeJson } from './json-file.ts'

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '')

function sameLinks(a: readonly BookmarkLink[], b: readonly BookmarkLink[]): boolean {
  if (a.length !== b.length) return false
  return a.every((link, index) => {
    const other = b[index]
    return (
      other !== undefined &&
      link.id === other.id &&
      link.url === other.url &&
      link.title === other.title &&
      link.icon === other.icon
    )
  })
}

function sameItems(a: readonly BookmarkItem[], b: readonly BookmarkItem[]): boolean {
  if (a.length !== b.length) return false
  return a.every((item, index) => {
    const other = b[index]
    if (!other || item.type !== other.type || item.id !== other.id) return false
    if (item.type === 'link' && other.type === 'link') {
      return item.url === other.url && item.title === other.title && item.icon === other.icon
    }
    if (item.type === 'folder' && other.type === 'folder') {
      return item.name === other.name && sameLinks(item.items, other.items)
    }
    return false
  })
}

export interface MoveBookmarkInput {
  id: string
  fromFolderId?: string
  toFolderId?: string
  targetId?: string
  position?: BookmarkDropPosition
}

/** The pages and folders the person marked, in the order they placed them. */
export class Bookmarks {
  readonly #path: string
  readonly #onChange: () => void
  #items: BookmarkItem[]
  #list: Bookmark[]
  /** Grows with each change, so that a screen knows when to ask again. */
  version = 0

  constructor(path: string, onChange: () => void) {
    this.#path = path
    this.#onChange = onChange
    this.#items = parseBookmarkItems(readJson(path), randomUUID)
    this.#list = flattenBookmarks(this.#items)
  }

  get list(): readonly Bookmark[] {
    return this.#list
  }

  get items(): readonly BookmarkItem[] {
    return this.#items
  }

  has(url: string): boolean {
    return typeof url === 'string' && hasBookmarkUrl(this.#items, url)
  }

  findFolder(id: string): BookmarkFolder | null {
    return typeof id === 'string' ? findBookmarkFolder(this.#items, id) : null
  }

  findByUrl(url: string): BookmarkLocation | null {
    return typeof url === 'string' ? findBookmarkByUrl(this.#items, url) : null
  }

  findLocation(id: string): BookmarkLocation | null {
    return typeof id === 'string' ? findBookmarkById(this.#items, id) : null
  }

  findLink(id: string, folderId?: string): BookmarkLink | null {
    if (typeof id !== 'string') return null
    if (folderId !== undefined) {
      if (typeof folderId !== 'string') return null
      return this.findFolder(folderId)?.items.find((link) => link.id === id) ?? null
    }
    const item = this.#items.find((entry) => entry.type === 'link' && entry.id === id)
    return item?.type === 'link' ? item : null
  }

  add(page: Bookmark): BookmarkLink | null {
    const url = keptAddress(textOf(page.url))
    if (url === null || hasBookmarkUrl(this.#items, url)) return null
    const icon = keptBookmarkIcon(page.icon)
    const title = textOf(page.title).slice(0, MAX_BOOKMARK_TITLE)
    const link: BookmarkLink =
      icon === ''
        ? { type: 'link', id: randomUUID(), url, title }
        : { type: 'link', id: randomUUID(), url, title, icon }
    this.#save([...this.#items, link])
    return link
  }

  /** Marks the page, or takes the mark away. */
  toggle(page: Bookmark): void {
    const url = keptAddress(textOf(page.url))
    if (url === null) return
    if (hasBookmarkUrl(this.#items, url)) this.remove(url)
    else this.add({ url, title: textOf(page.title), icon: textOf(page.icon) })
  }

  rename(url: string, title: string): void {
    if (typeof url !== 'string' || typeof title !== 'string') return
    const name = title.trim().slice(0, MAX_BOOKMARK_TITLE)
    if (name === '') return
    const target = keptAddress(url) ?? url
    const next = this.#items.map((item): BookmarkItem => {
      if (item.type === 'link') {
        return item.url === target ? { ...item, title: name } : item
      }
      return {
        ...item,
        items: item.items.map((link) => (link.url === target ? { ...link, title: name } : link)),
      }
    })
    if (!sameItems(this.#items, next)) this.#save(next)
  }

  renameById(id: string, title: string): boolean {
    if (typeof id !== 'string' || id === '' || typeof title !== 'string') return false
    const name = title.trim().slice(0, MAX_BOOKMARK_TITLE)
    if (name === '') return false
    const next = this.#items.map((item): BookmarkItem => {
      if (item.type === 'link') {
        return item.id === id ? { ...item, title: name } : item
      }
      return {
        ...item,
        items: item.items.map((link) => (link.id === id ? { ...link, title: name } : link)),
      }
    })
    if (sameItems(this.#items, next)) return false
    this.#save(next)
    return true
  }

  remove(url: string): void {
    if (typeof url !== 'string') return
    const target = keptAddress(url) ?? url
    const next: BookmarkItem[] = []
    for (const item of this.#items) {
      if (item.type === 'link') {
        if (item.url !== target) next.push(item)
      } else {
        next.push({ ...item, items: item.items.filter((link) => link.url !== target) })
      }
    }
    if (!sameItems(this.#items, next)) this.#save(next)
  }

  createFolder(name: string, moveBookmarkId?: string): BookmarkFolder | null {
    if (typeof name !== 'string') return null
    const trimmed = name.trim().slice(0, MAX_BOOKMARK_FOLDER_NAME)
    if (trimmed === '') return null
    const folder: BookmarkFolder = { type: 'folder', id: randomUUID(), name: trimmed, items: [] }
    let next: BookmarkItem[] = [...this.#items, folder]
    if (typeof moveBookmarkId === 'string' && moveBookmarkId !== '') {
      const loc = findBookmarkById(next, moveBookmarkId)
      if (loc !== null) {
        next = updateBookmarkLink(next, loc.link.id, loc.link.title, folder.id)
      }
    }
    this.#save(next)
    return findBookmarkFolder(this.#items, folder.id)
  }

  updateBookmark(
    id: string,
    title: string,
    folderId: string | null,
    newFolderName?: string,
  ): boolean {
    if (typeof id !== 'string' || typeof title !== 'string') return false
    if (folderId !== null && typeof folderId !== 'string') return false
    if (newFolderName !== undefined && typeof newFolderName !== 'string') return false
    const trimmedFolder =
      newFolderName !== undefined ? newFolderName.trim().slice(0, MAX_BOOKMARK_FOLDER_NAME) : ''
    if (trimmedFolder !== '') {
      if (findBookmarkById(this.#items, id) === null) return false
      const folder: BookmarkFolder = {
        type: 'folder',
        id: randomUUID(),
        name: trimmedFolder,
        items: [],
      }
      const next = updateBookmarkLink([...this.#items, folder], id, title, folder.id)
      if (sameItems(this.#items, next)) return false
      this.#save(next)
      return true
    }
    const next = updateBookmarkLink(this.#items, id, title, folderId)
    if (sameItems(this.#items, next)) return false
    this.#save(next)
    return true
  }

  renameFolder(id: string, name: string): boolean {
    if (typeof id !== 'string' || typeof name !== 'string') return false
    const trimmed = name.trim().slice(0, MAX_BOOKMARK_FOLDER_NAME)
    if (trimmed === '') return false
    const next = this.#items.map((item) =>
      item.type === 'folder' && item.id === id ? { ...item, name: trimmed } : item,
    )
    if (sameItems(this.#items, next)) return false
    this.#save(next)
    return true
  }

  deleteItem(id: string, folderId?: string): boolean {
    if (typeof id !== 'string' || id === '') return false
    if (folderId !== undefined && typeof folderId !== 'string') return false
    if (folderId !== undefined) {
      const nextInFolder = this.#items.map((item) =>
        item.type === 'folder' && item.id === folderId
          ? { ...item, items: item.items.filter((link) => link.id !== id) }
          : item,
      )
      if (!sameItems(this.#items, nextInFolder)) {
        this.#save(nextInFolder)
        return true
      }
    }
    const next: BookmarkItem[] = []
    for (const item of this.#items) {
      if (item.id === id) {
        if (folderId !== undefined && item.type === 'folder') next.push(item)
        continue
      }
      if (item.type === 'folder') {
        next.push({ ...item, items: item.items.filter((link) => link.id !== id) })
      } else {
        next.push(item)
      }
    }
    if (sameItems(this.#items, next)) return false
    this.#save(next)
    return true
  }

  moveItem(input: MoveBookmarkInput): boolean {
    if (typeof input.id !== 'string') return false
    const { id, fromFolderId, toFolderId, targetId, position } = input
    if (fromFolderId !== undefined && typeof fromFolderId !== 'string') return false
    if (toFolderId !== undefined && typeof toFolderId !== 'string') return false
    if (targetId !== undefined && typeof targetId !== 'string') return false
    if (position !== undefined && !isBookmarkDropPosition(position)) return false

    let next: BookmarkItem[]
    if (fromFolderId !== undefined && toFolderId !== undefined && fromFolderId === toFolderId) {
      if (targetId === undefined || position === undefined) return false
      next = reorderFolderLinks(this.#items, fromFolderId, id, targetId, position)
    } else if (toFolderId !== undefined) {
      next = moveLinkToFolder(this.#items, id, fromFolderId ?? null, toFolderId)
      if (targetId !== undefined && position !== undefined) {
        next = reorderFolderLinks(next, toFolderId, id, targetId, position)
      }
    } else if (fromFolderId !== undefined) {
      next = moveLinkToRoot(this.#items, fromFolderId, id, targetId, position)
    } else {
      if (targetId === undefined || position === undefined) return false
      next = reorderRootItems(this.#items, id, targetId, position)
    }

    if (sameItems(this.#items, next)) return false
    this.#save(next)
    return true
  }

  #save(items: BookmarkItem[]): void {
    this.#items = items
    this.#list = flattenBookmarks(items)
    this.version++
    writeJson(this.#path, { items })
    this.#onChange()
  }
}
