import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import {
  MAX_BOOKMARK_TITLE,
  reorderFolderLinks,
  type BookmarkDropPosition,
  type BookmarkFolder,
  type BookmarkLink,
} from '../shared/bookmarks.ts'
import type { BrowserState } from '../shared/types.ts'
import { plainAddress } from '../shared/visits.ts'
import { BookmarkIcon } from './BookmarkIcon.tsx'
import { BookmarkInlineInput } from './BookmarkInlineInput.tsx'
import { FOLDER, UP } from './icons.tsx'
import { OverlayCard } from './OverlayCard.tsx'
import { useText } from './text.ts'
import { useClickSuppress } from './useClickSuppress.ts'
import { useOverlayFit } from './useOverlayFit.ts'

const DRAG_THRESHOLD = 5
/** Distance (px) outside the folder card bounds that switches a drag to moving the link back to the bar. */
const MOVE_OUT_MARGIN = 8

type FolderDropTarget =
  { kind: 'reorder'; targetId: string; position: BookmarkDropPosition } | { kind: 'move-to-bar' }

interface DragVisual {
  draggedId: string
  target: FolderDropTarget | null
}

interface DragSession {
  linkId: string
  pointerId: number
  startX: number
  startY: number
  active: boolean
  target: FolderDropTarget | null
}

function isOutsideFolderCard(card: HTMLElement | null, clientX: number, clientY: number): boolean {
  if (clientY < -MOVE_OUT_MARGIN) return true
  if (!card) return false
  const rect = card.getBoundingClientRect()
  return clientX < rect.left - MOVE_OUT_MARGIN || clientX > rect.right + MOVE_OUT_MARGIN
}

function sameFolderTarget(a: FolderDropTarget | null, b: FolderDropTarget | null): boolean {
  if (a === b) return true
  if (a === null || b === null || a.kind !== b.kind) return false
  if (a.kind === 'move-to-bar') return true
  return b.kind === 'reorder' && a.targetId === b.targetId && a.position === b.position
}

function computeFolderDrop(
  list: HTMLElement,
  folder: BookmarkFolder,
  draggedId: string,
  clientY: number,
): { targetId: string; position: BookmarkDropPosition } | null {
  const order = folder.items.map((link) => link.id)
  const validDrop = (
    targetId: string,
    position: BookmarkDropPosition,
  ): { targetId: string; position: BookmarkDropPosition } | null => {
    if (targetId === draggedId) return null
    const next = reorderFolderLinks([folder], folder.id, draggedId, targetId, position)[0]
    if (!next || next.type !== 'folder') return null
    const changed = next.items.some((link, index) => link.id !== order[index])
    return changed ? { targetId, position } : null
  }

  const boxes: { id: string; rect: DOMRect }[] = []
  for (const node of list.querySelectorAll<HTMLElement>('[data-folder-link-id]')) {
    const id = node.dataset['folderLinkId']
    if (id !== undefined) boxes.push({ id, rect: node.getBoundingClientRect() })
  }
  boxes.sort((a, b) => a.rect.top - b.rect.top)
  if (boxes.length === 0) return null

  const hovered = boxes.find(({ rect }) => clientY >= rect.top && clientY <= rect.bottom)
  if (hovered) {
    if (hovered.id === draggedId) return null
    const mid = hovered.rect.top + hovered.rect.height / 2
    return validDrop(hovered.id, clientY < mid ? 'before' : 'after')
  }

  const first = boxes[0]
  const last = boxes.at(-1)
  if (!first || !last) return null
  if (clientY < first.rect.top) return validDrop(first.id, 'before')
  if (clientY > last.rect.bottom) return validDrop(last.id, 'after')
  return null
}

function FolderCard({ folder }: { folder: BookmarkFolder }) {
  const { bookmarks: words } = useText()
  const { run } = window.browser
  const cardRef = useRef<HTMLElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const folderRef = useRef(folder)
  folderRef.current = folder

  const [drag, setDrag] = useState<DragVisual | null>(null)
  const [renamingLinkId, setRenamingLinkId] = useState<string | null>(null)
  const renamingLinkIdRef = useRef(renamingLinkId)
  renamingLinkIdRef.current = renamingLinkId
  const sessionRef = useRef<DragSession | null>(null)
  const cancelSessionRef = useRef<
    ((waitForRelease?: boolean, updateState?: boolean) => void) | null
  >(null)
  const { clearSuppressClick, armSuppressClick, onPointerDownCapture, onClickCapture } =
    useClickSuppress(() => sessionRef.current !== null)

  useOverlayFit('bookmarks-folder-size', cardRef)

  useEffect(() => {
    if (renamingLinkId !== null && !folder.items.some((link) => link.id === renamingLinkId)) {
      setRenamingLinkId(null)
    }
  }, [folder.items, renamingLinkId])

  useEffect(
    () =>
      window.browser.onBookmarkAction((action) => {
        if (action.type !== 'rename-link' || action.folderId !== folderRef.current.id) return
        if (!folderRef.current.items.some((link) => link.id === action.id)) return
        cancelSessionRef.current?.(false, true)
        setRenamingLinkId(action.id)
      }),
    [],
  )

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.altKey || event.ctrlKey || event.metaKey) return
      event.preventDefault()
      if (renamingLinkIdRef.current !== null) {
        setRenamingLinkId(null)
        return
      }
      if (sessionRef.current?.active) {
        cancelSessionRef.current?.(true, true)
        return
      }
      cancelSessionRef.current?.(false, true)
      void window.browser.run({ type: 'close-bookmark-folder' })
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  useEffect(
    () => () => {
      cancelSessionRef.current?.(false, false)
    },
    [],
  )

  const onLinkContextMenu = (
    event: ReactMouseEvent<HTMLButtonElement>,
    link: BookmarkLink,
  ): void => {
    event.preventDefault()
    event.stopPropagation()
    cancelSessionRef.current?.(false, true)
    let x = event.clientX
    let y = event.clientY
    if (x === 0 && y === 0) {
      const rect = event.currentTarget.getBoundingClientRect()
      x = rect.left + rect.width / 2
      y = rect.bottom
    }
    void run({
      type: 'open-bookmark-menu',
      id: link.id,
      folderId: folder.id,
      x,
      y,
    })
  }

  const onLinkPointerDown = (
    event: ReactPointerEvent<HTMLButtonElement>,
    link: BookmarkLink,
  ): void => {
    if (event.button !== 0 || renamingLinkId !== null) return
    cancelSessionRef.current?.(false, true)
    clearSuppressClick()

    const session: DragSession = {
      linkId: link.id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      target: null,
    }
    sessionRef.current = session
    const captureTarget = listRef.current

    const finish = (commit: boolean, waitForRelease = false, updateState = true): void => {
      removeListeners()
      const current = sessionRef.current
      sessionRef.current = null
      if (!current) return
      const list = captureTarget ?? listRef.current
      if (list && current.active) {
        try {
          if (list.hasPointerCapture(current.pointerId)) {
            list.releasePointerCapture(current.pointerId)
          }
        } catch {
          // Synthetic pointers do not hold capture.
        }
      }
      if (current.active) {
        if (updateState) {
          armSuppressClick(waitForRelease ? current.pointerId : null)
        }
        if (commit && current.target !== null) {
          if (current.target.kind === 'move-to-bar') {
            const remaining = folderRef.current.items.length - 1
            void run({
              type: 'move-bookmark-item',
              id: current.linkId,
              fromFolderId: folderRef.current.id,
            })
            if (remaining <= 0) {
              void run({ type: 'close-bookmark-folder' })
            }
          } else {
            void run({
              type: 'move-bookmark-item',
              id: current.linkId,
              fromFolderId: folderRef.current.id,
              toFolderId: folderRef.current.id,
              targetId: current.target.targetId,
              position: current.target.position,
            })
          }
        }
      }
      if (updateState) setDrag(null)
    }

    const onPointerMove = (moveEvent: PointerEvent): void => {
      const current = sessionRef.current
      if (!current || moveEvent.pointerId !== current.pointerId) return
      if ((moveEvent.buttons & 1) === 0) {
        finish(false)
        return
      }
      const liveFolder = folderRef.current
      if (!liveFolder.items.some((candidate) => candidate.id === current.linkId)) {
        finish(false)
        return
      }
      if (!current.active) {
        const distance = Math.hypot(
          moveEvent.clientX - current.startX,
          moveEvent.clientY - current.startY,
        )
        if (distance <= DRAG_THRESHOLD) return
        current.active = true
        try {
          captureTarget?.setPointerCapture(current.pointerId)
        } catch {
          // Synthetic pointers cannot be captured; window listeners still track them.
        }
      }
      const list = listRef.current
      if (!list) return
      let nextTarget: FolderDropTarget | null
      if (isOutsideFolderCard(cardRef.current, moveEvent.clientX, moveEvent.clientY)) {
        nextTarget = { kind: 'move-to-bar' }
      } else {
        const drop = computeFolderDrop(list, liveFolder, current.linkId, moveEvent.clientY)
        nextTarget = drop
          ? { kind: 'reorder', targetId: drop.targetId, position: drop.position }
          : null
      }
      current.target = nextTarget
      setDrag((prev) =>
        prev?.draggedId === current.linkId && sameFolderTarget(prev.target, nextTarget)
          ? prev
          : { draggedId: current.linkId, target: nextTarget },
      )
    }

    const onPointerUp = (upEvent: PointerEvent): void => {
      if (sessionRef.current?.pointerId !== upEvent.pointerId) return
      finish(true)
    }

    const onPointerCancel = (cancelEvent: PointerEvent): void => {
      if (sessionRef.current?.pointerId !== cancelEvent.pointerId) return
      finish(false)
    }

    const onLostPointerCapture = (lostEvent: PointerEvent): void => {
      if (sessionRef.current?.pointerId !== lostEvent.pointerId || !sessionRef.current.active) {
        return
      }
      finish(false)
    }

    const onBlur = (): void => {
      finish(false)
    }

    const removeListeners = (): void => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('blur', onBlur)
      captureTarget?.removeEventListener('lostpointercapture', onLostPointerCapture)
      cancelSessionRef.current = null
    }

    cancelSessionRef.current = (waitForRelease = false, updateState = true) => {
      finish(false, waitForRelease, updateState)
    }
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('blur', onBlur)
    captureTarget?.addEventListener('lostpointercapture', onLostPointerCapture)
  }

  const isMovingOut = drag?.target?.kind === 'move-to-bar'

  return (
    <OverlayCard
      shellClassName="bookmarks-folder-popover"
      surfaceRef={cardRef}
      surfaceClassName={isMovingOut ? 'bookmarks-folder-card move-out' : 'bookmarks-folder-card'}
      role="menu"
      aria-label={folder.name}
      data-bookmark-folder-id={folder.id}
      onPointerDownCapture={onPointerDownCapture}
      onClickCapture={onClickCapture}
    >
      <header
        className={isMovingOut ? 'bookmarks-folder-header move-out' : 'bookmarks-folder-header'}
      >
        {isMovingOut ? UP : FOLDER}
        <span className="label">{isMovingOut ? words.moveToBar : folder.name}</span>
      </header>
      {folder.items.length === 0 ? (
        <p className="bookmarks-folder-empty">{words.folderEmpty}</p>
      ) : (
        <ul ref={listRef} className="bookmarks-folder-list">
          {folder.items.map((link) => {
            const label = link.title || plainAddress(link.url)
            const isDragging = drag?.draggedId === link.id
            const dropPos =
              drag?.target?.kind === 'reorder' && drag.target.targetId === link.id
                ? drag.target.position
                : null
            const itemClass = [
              'bookmarks-folder-item',
              isDragging ? 'dragging' : '',
              isDragging && isMovingOut ? 'move-out' : '',
              dropPos === 'before' ? 'drop-above' : '',
              dropPos === 'after' ? 'drop-below' : '',
            ]
              .filter(Boolean)
              .join(' ')
            return (
              <li key={link.id} className={itemClass} data-folder-link-id={link.id}>
                {renamingLinkId === link.id ? (
                  <BookmarkInlineInput
                    className="bookmarks-folder-rename"
                    folderLinkRenameId={link.id}
                    leading={<BookmarkIcon bookmark={link} />}
                    initialValue={label}
                    ariaLabel={words.renameNamed(label)}
                    placeholder={words.editorName}
                    maxLength={MAX_BOOKMARK_TITLE}
                    onSave={(title) => {
                      setRenamingLinkId(null)
                      if (title !== label && title !== link.title) {
                        void run({ type: 'rename-bookmark', id: link.id, title })
                      }
                    }}
                    onCancel={() => {
                      setRenamingLinkId(null)
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    role="menuitem"
                    className="bookmarks-folder-link"
                    title={`${label}\n${link.url}`}
                    onPointerDown={(event) => {
                      onLinkPointerDown(event, link)
                    }}
                    onMouseDown={(event) => {
                      if (event.button === 1) event.preventDefault()
                    }}
                    onContextMenu={(event) => {
                      onLinkContextMenu(event, link)
                    }}
                    onAuxClick={(event) => {
                      if (event.button !== 1) return
                      event.preventDefault()
                      void run({ type: 'close-bookmark-folder' })
                      void run({ type: 'new-tab', url: link.url })
                    }}
                    onClick={(event) => {
                      void run({ type: 'close-bookmark-folder' })
                      if (event.metaKey || event.ctrlKey) {
                        void run({ type: 'new-tab', url: link.url })
                      } else {
                        void run({ type: 'navigate', input: link.url })
                      }
                    }}
                  >
                    <BookmarkIcon bookmark={link} />
                    <span className="label">{label}</span>
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </OverlayCard>
  )
}

/** Bookmark folder dropdown, rendered in a dedicated overlay view below the bookmarks bar. */
export function BookmarksFolderCard({ state }: { state: BrowserState }) {
  const folder = state.openBookmarkFolder
  if (folder === null) return null
  return <FolderCard key={folder.id} folder={folder} />
}
