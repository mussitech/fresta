import { useEffect, useRef, useState } from 'react'
import {
  MAX_BOOKMARK_FOLDER_NAME,
  MAX_BOOKMARK_TITLE,
  type BookmarkEditorState,
  type BookmarkFolder,
} from '../shared/bookmarks.ts'
import type { BrowserState } from '../shared/types.ts'
import { plainAddress } from '../shared/visits.ts'
import { BookmarkIcon } from './BookmarkIcon.tsx'
import { CLOSE, FOLDER_PLUS } from './icons.tsx'
import { OverlayCard } from './OverlayCard.tsx'
import { useText } from './text.ts'
import { useOverlayFit } from './useOverlayFit.ts'

function hostOf(url: string): string {
  try {
    return new URL(url).host || plainAddress(url)
  } catch {
    return plainAddress(url)
  }
}

function EditorPanel({
  editor,
  folders,
}: {
  editor: BookmarkEditorState
  folders: BookmarkFolder[]
}) {
  const { bookmarks: words, common } = useText()
  const { run } = window.browser
  const cardRef = useRef<HTMLElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const newFolderRef = useRef<HTMLInputElement>(null)
  const fallbackTitle = editor.title || plainAddress(editor.url)
  const [title, setTitle] = useState(fallbackTitle)
  const dirtyTitleRef = useRef(false)
  const serverFolderId = editor.folderId ?? ''
  const [folderId, setFolderId] = useState(serverFolderId)
  const [lastServerFolderId, setLastServerFolderId] = useState(serverFolderId)
  if (serverFolderId !== lastServerFolderId) {
    setLastServerFolderId(serverFolderId)
    setFolderId(serverFolderId)
  }
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [pendingCreate, setPendingCreate] = useState(false)
  const [pendingAction, setPendingAction] = useState(false)
  const isBusy = pendingCreate || pendingAction
  const busyRef = useRef(false)
  const mountedRef = useRef(true)
  const creatingFolderRef = useRef(creatingFolder)
  creatingFolderRef.current = creatingFolder

  useOverlayFit('bookmark-editor-size', cardRef)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!dirtyTitleRef.current) {
      setTitle(fallbackTitle)
    }
  }, [fallbackTitle])

  useEffect(() => {
    const field = nameRef.current
    if (!field) return
    field.focus()
    field.select()
  }, [])

  useEffect(() => {
    if (!creatingFolder) return
    const field = newFolderRef.current
    if (!field) return
    field.focus()
    field.select()
  }, [creatingFolder])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.altKey || event.ctrlKey || event.metaKey) return
      event.preventDefault()
      if (creatingFolderRef.current) {
        setCreatingFolder(false)
        setNewFolderName('')
        nameRef.current?.focus()
        return
      }
      void run({ type: 'close-bookmark-editor' })
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [run])

  const commit = (): void => {
    if (isBusy || busyRef.current) return
    busyRef.current = true
    const nextTitle = dirtyTitleRef.current ? title.trim() || fallbackTitle : editor.title
    const targetFolderId = folderId === '' ? null : folderId
    const trimmedNewFolder = creatingFolder ? newFolderName.trim() : ''
    setPendingAction(true)
    void run({
      type: 'update-bookmark',
      id: editor.id,
      title: nextTitle,
      folderId: targetFolderId,
      ...(trimmedNewFolder !== '' ? { newFolderName: trimmedNewFolder } : {}),
    })
      .then(() => (mountedRef.current ? run({ type: 'close-bookmark-editor' }) : undefined))
      .finally(() => {
        busyRef.current = false
        if (mountedRef.current) setPendingAction(false)
      })
  }

  const remove = (): void => {
    if (isBusy || busyRef.current) return
    busyRef.current = true
    setPendingAction(true)
    void run({
      type: 'delete-bookmark-item',
      id: editor.id,
    }).finally(() => {
      busyRef.current = false
      if (mountedRef.current) setPendingAction(false)
    })
  }

  const commitNewFolder = (): void => {
    if (isBusy || busyRef.current) return
    const trimmed = newFolderName.trim()
    if (trimmed === '') return
    busyRef.current = true
    setPendingCreate(true)
    setCreatingFolder(false)
    setNewFolderName('')
    void run({
      type: 'create-bookmark-folder',
      name: trimmed,
      moveBookmarkId: editor.id,
    }).finally(() => {
      busyRef.current = false
      if (mountedRef.current) setPendingCreate(false)
    })
  }

  const host = hostOf(editor.url)
  const heading = editor.mode === 'added' ? words.editorAdded : words.editorEdit

  return (
    <OverlayCard
      shellClassName="bookmark-editor-popover"
      surfaceRef={cardRef}
      surfaceClassName="bookmark-editor-card"
      role="dialog"
      aria-labelledby="bookmark-editor-title"
      data-bookmark-editor-mode={editor.mode}
    >
      <header className="bookmark-editor-head">
        <div className="bookmark-editor-tile" aria-hidden="true">
          <BookmarkIcon bookmark={editor} />
        </div>
        <div className="bookmark-editor-heading">
          <h1 id="bookmark-editor-title">{heading}</h1>
          <p className="bookmark-editor-host label" title={editor.url}>
            {host}
          </p>
        </div>
        <button
          type="button"
          className="icon small"
          aria-label={common.close}
          title={common.close}
          onClick={() => void run({ type: 'close-bookmark-editor' })}
        >
          {CLOSE}
        </button>
      </header>
      <form
        className="bookmark-editor-form"
        onSubmit={(event) => {
          event.preventDefault()
          commit()
        }}
      >
        <label className="bookmark-editor-field">
          <span>{words.editorName}</span>
          <input
            ref={nameRef}
            type="text"
            data-bookmark-editor-name=""
            maxLength={MAX_BOOKMARK_TITLE}
            spellCheck={false}
            value={title}
            onChange={(event) => {
              dirtyTitleRef.current = true
              setTitle(event.target.value)
            }}
          />
        </label>
        <div className="bookmark-editor-field">
          <label htmlFor="bookmark-editor-folder">{words.editorFolder}</label>
          <div className="bookmark-editor-folder-row">
            <select
              id="bookmark-editor-folder"
              data-bookmark-editor-folder=""
              disabled={isBusy}
              value={folderId}
              onChange={(event) => {
                setFolderId(event.target.value)
              }}
            >
              <option value="">{words.barLabel}</option>
              {folders.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  {folder.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="secondary bookmark-editor-new-folder-btn"
              data-bookmark-editor-new-folder=""
              aria-label={words.newFolder}
              aria-expanded={creatingFolder}
              title={words.newFolder}
              disabled={isBusy}
              onClick={() => {
                setCreatingFolder((open) => !open)
                setNewFolderName('')
              }}
            >
              {FOLDER_PLUS}
            </button>
          </div>
          {creatingFolder && (
            <div className="bookmark-editor-inline-folder">
              <input
                ref={newFolderRef}
                type="text"
                data-bookmark-editor-folder-name=""
                aria-label={words.newFolder}
                placeholder={words.folderNamePlaceholder}
                maxLength={MAX_BOOKMARK_FOLDER_NAME}
                spellCheck={false}
                value={newFolderName}
                onChange={(event) => {
                  setNewFolderName(event.target.value)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    event.stopPropagation()
                    commitNewFolder()
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    event.stopPropagation()
                    setCreatingFolder(false)
                    setNewFolderName('')
                    nameRef.current?.focus()
                  }
                }}
              />
              <button
                type="button"
                className="secondary bookmark-editor-inline-add"
                data-bookmark-editor-folder-add=""
                disabled={isBusy || newFolderName.trim() === ''}
                onClick={commitNewFolder}
              >
                {words.createFolder}
              </button>
            </div>
          )}
        </div>
        <footer className="bookmark-editor-actions">
          <button
            type="button"
            className="secondary bookmark-editor-remove"
            data-bookmark-editor-remove=""
            disabled={isBusy}
            onClick={remove}
          >
            {common.remove}
          </button>
          <button
            type="submit"
            className="primary bookmark-editor-done"
            data-bookmark-editor-done=""
            disabled={isBusy}
          >
            {common.done}
          </button>
        </footer>
      </form>
    </OverlayCard>
  )
}

/** Bookmark add/edit popover anchored below the standalone toolbar bookmark button. */
export function BookmarkEditorCard({ state }: { state: BrowserState }) {
  const editor = state.bookmarkEditor
  if (editor === null) return null
  const folders = state.bookmarkItems.filter(
    (item): item is BookmarkFolder => item.type === 'folder',
  )
  return <EditorPanel key={`${editor.id}-${editor.mode}`} editor={editor} folders={folders} />
}
