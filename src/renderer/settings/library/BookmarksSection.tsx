import { useRef, useState } from 'react'
import {
  MAX_BOOKMARK_FOLDER_NAME,
  MAX_BOOKMARK_TITLE,
  type BookmarkFolder,
  type BookmarkItem,
  type BookmarkLink,
} from '../../../shared/bookmarks.ts'
import { plainAddress } from '../../../shared/visits.ts'
import { BookmarkIcon } from '../../BookmarkIcon.tsx'
import { BOOKMARK, CLOSE, FOLDER, FOLDER_PLUS, PENCIL, UP } from '../../icons.tsx'
import { useText } from '../../text.ts'
import { Empty } from '../Empty.tsx'
import { focusAfter, focusAfterRemoving, onScreen } from '../focus.ts'

function LinkRow({ link, folderId }: { link: BookmarkLink; folderId?: string }) {
  const { bookmarks: words, common } = useText()
  const { run } = window.browser
  const [isNaming, setNaming] = useState(false)
  const doneRef = useRef(false)
  const { url } = link
  const address = plainAddress(url)
  const title = link.title || address
  const rename = (raw: string): void => {
    if (doneRef.current) return
    doneRef.current = true
    setNaming(false)
    const name = raw.trim()
    if (name !== '' && name !== title) {
      void run({ type: 'rename-bookmark', id: link.id, title: name })
    }
  }
  const cancelNaming = (): void => {
    if (doneRef.current) return
    doneRef.current = true
    setNaming(false)
  }
  if (isNaming) {
    return (
      <li className="visit naming">
        <BookmarkIcon bookmark={link} />
        <input
          aria-label={words.nameOf(title)}
          maxLength={MAX_BOOKMARK_TITLE}
          autoFocus
          spellCheck={false}
          defaultValue={title}
          onFocus={(event) => {
            event.target.select()
          }}
          onBlur={(event) => {
            rename(event.target.value)
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== 'Escape') return
            // Or the Enter would press the button that takes the focus.
            event.preventDefault()
            const row = event.currentTarget.closest('li')
            focusAfter(event.currentTarget, () => row?.querySelector<HTMLElement>('[data-rename]'))
            if (event.key === 'Enter') rename(event.currentTarget.value)
            else cancelNaming()
          }}
        />
      </li>
    )
  }
  return (
    <li className="visit">
      <button
        type="button"
        className="visit-page"
        title={url}
        onClick={() => void run({ type: 'navigate', input: url })}
      >
        <BookmarkIcon bookmark={link} />
        <span>
          <strong className="label">{title}</strong>
          <span className="label visit-address">{address}</span>
        </span>
      </button>
      {folderId !== undefined && (
        <button
          type="button"
          className="icon small"
          aria-label={words.moveToBar}
          title={words.moveToBar}
          onClick={(event) => {
            focusAfterRemoving(event.currentTarget, 'li.visit', '[data-remove]')
            void run({ type: 'move-bookmark-item', id: link.id, fromFolderId: folderId })
          }}
        >
          {UP}
        </button>
      )}
      <button
        type="button"
        className="icon small"
        data-rename=""
        aria-label={words.renameNamed(title)}
        title={words.rename}
        onClick={() => {
          doneRef.current = false
          setNaming(true)
        }}
      >
        {PENCIL}
      </button>
      <button
        type="button"
        className="icon small"
        data-remove=""
        aria-label={common.removeNamed(title)}
        title={words.remove}
        onClick={(event) => {
          focusAfterRemoving(event.currentTarget, 'li.visit', '[data-remove]')
          void run({
            type: 'delete-bookmark-item',
            id: link.id,
            ...(folderId !== undefined ? { folderId } : {}),
          })
        }}
      >
        {CLOSE}
      </button>
    </li>
  )
}

function FolderBlock({ folder }: { folder: BookmarkFolder }) {
  const { bookmarks: words, common } = useText()
  const { run } = window.browser
  const [isRenaming, setRenaming] = useState(false)
  const doneRef = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const pencilRef = useRef<HTMLButtonElement>(null)
  const commitRename = (raw: string): void => {
    if (doneRef.current) return
    doneRef.current = true
    setRenaming(false)
    const trimmed = raw.trim()
    if (trimmed !== '' && trimmed !== folder.name) {
      void run({ type: 'rename-bookmark-folder', id: folder.id, name: trimmed })
    }
  }
  const cancelRename = (): void => {
    if (doneRef.current) return
    doneRef.current = true
    setRenaming(false)
  }
  return (
    <section className="card bookmark-folder-card" data-settings-folder-id={folder.id}>
      <header className="bookmark-folder-head">
        <span className="app-icon">{FOLDER}</span>
        {isRenaming ? (
          <input
            ref={inputRef}
            aria-label={words.renameNamed(folder.name)}
            maxLength={MAX_BOOKMARK_FOLDER_NAME}
            autoFocus
            spellCheck={false}
            defaultValue={folder.name}
            onFocus={(event) => {
              event.target.select()
            }}
            onBlur={(event) => {
              commitRename(event.target.value)
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== 'Escape') return
              event.preventDefault()
              focusAfter(event.currentTarget, () => pencilRef.current)
              if (event.key === 'Enter') commitRename(event.currentTarget.value)
              else cancelRename()
            }}
          />
        ) : (
          <span className="bookmark-folder-meta">
            <strong className="label">{folder.name}</strong>
            <small>{words.folderCount(folder.items.length)}</small>
          </span>
        )}
        <button
          ref={pencilRef}
          type="button"
          className="icon small"
          aria-label={words.renameNamed(folder.name)}
          title={words.rename}
          onMouseDown={(event) => {
            event.preventDefault()
          }}
          onClick={() => {
            if (isRenaming) {
              commitRename(inputRef.current?.value ?? folder.name)
            } else {
              doneRef.current = false
              setRenaming(true)
            }
          }}
        >
          {PENCIL}
        </button>
        <button
          type="button"
          className="icon small"
          data-remove-folder=""
          aria-label={common.removeNamed(folder.name)}
          title={words.removeFolder}
          onClick={(event) => {
            focusAfterRemoving(event.currentTarget, '.bookmark-folder-card', '[data-remove-folder]')
            void run({ type: 'delete-bookmark-item', id: folder.id })
          }}
        >
          {CLOSE}
        </button>
      </header>
      {folder.items.length > 0 ? (
        <ul className="bookmark-folder-items">
          {folder.items.map((link) => (
            <LinkRow key={link.id} link={link} folderId={folder.id} />
          ))}
        </ul>
      ) : (
        <p className="bookmark-folder-empty-row">{words.folderEmpty}</p>
      )}
    </section>
  )
}

export function BookmarksSection({ items }: { items: BookmarkItem[] }) {
  const { bookmarks: words, common } = useText()
  const { run } = window.browser
  const [creatingFolder, setCreatingFolder] = useState(false)
  const doneRef = useRef(false)
  const rootLinks = items.filter((item): item is BookmarkLink => item.type === 'link')
  const folders = items.filter((item): item is BookmarkFolder => item.type === 'folder')

  const commitNewFolder = (raw: string): void => {
    if (doneRef.current) return
    doneRef.current = true
    setCreatingFolder(false)
    const trimmed = raw.trim()
    if (trimmed !== '') void run({ type: 'create-bookmark-folder', name: trimmed })
  }
  const cancelNewFolder = (): void => {
    if (doneRef.current) return
    doneRef.current = true
    setCreatingFolder(false)
  }

  return (
    <>
      <header>
        <h1>{common.bookmarks}</h1>
        <p>{words.intro}</p>
        <button
          type="button"
          className="secondary import-button"
          data-new-folder=""
          onClick={() => {
            doneRef.current = false
            setCreatingFolder(true)
          }}
        >
          {FOLDER_PLUS}
          <span>{words.newFolder}</span>
        </button>
      </header>
      {creatingFolder && (
        <section className="card">
          <div className="visit naming">
            <span className="app-icon">{FOLDER}</span>
            <input
              aria-label={words.newFolder}
              placeholder={words.folderNamePlaceholder}
              maxLength={MAX_BOOKMARK_FOLDER_NAME}
              autoFocus
              spellCheck={false}
              onBlur={(event) => {
                commitNewFolder(event.target.value)
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== 'Escape') return
                event.preventDefault()
                focusAfter(event.currentTarget, () => onScreen('[data-new-folder]'))
                if (event.key === 'Enter') commitNewFolder(event.currentTarget.value)
                else cancelNewFolder()
              }}
            />
          </div>
        </section>
      )}
      {items.length === 0 && !creatingFolder && (
        <Empty icon={BOOKMARK} title={words.empty} hint={words.emptyHint} />
      )}
      {rootLinks.length > 0 && (
        <ul className="card">
          {rootLinks.map((link) => (
            <LinkRow key={link.id} link={link} />
          ))}
        </ul>
      )}
      {folders.map((folder) => (
        <FolderBlock key={folder.id} folder={folder} />
      ))}
    </>
  )
}
