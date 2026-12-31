import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import {
  MAX_BOOKMARK_FOLDER_NAME,
  MAX_BOOKMARK_TITLE,
  type BookmarkFolder,
  type BookmarkItem,
  type BookmarkLink,
} from '../shared/bookmarks.ts'
import { plainAddress } from '../shared/visits.ts'
import { BookmarkIcon } from './BookmarkIcon.tsx'
import { BookmarkInlineInput } from './BookmarkInlineInput.tsx'
import { DOWN, FOLDER, FOLDER_PLUS } from './icons.tsx'
import {
  computeHorizontalDragFrame,
  createHorizontalDragSnapshot,
  DEFAULT_DROP_INTO_EDGE_RATIO,
  dropCommandOf,
  settledOffsetsOf,
  type HorizontalDragFrame,
  type HorizontalDragSnapshot,
} from './live-drag.ts'
import { useText } from './text.ts'
import { useClickSuppress } from './useClickSuppress.ts'

/** Pointer travel (px) before a press enters drag-to-reorder mode. */
const DRAG_THRESHOLD = 5
/** Fallback horizontal gap (px) matching `.bookmarks-items` when only one item is present. */
const BOOKMARK_GAP = 2
/** Upper bound (ms) to hold settled post-drop transforms while waiting for main-process reorder state. */
const SETTLE_TIMEOUT_MS = 160

interface DragVisual {
  draggedId: string
  dx: number
  toIndex: number
  dropIntoId: string | null
  neighborOffsets: ReadonlyMap<string, number>
}

interface SettlingVisual {
  beforeOrderKey: string
  offsets: ReadonlyMap<string, number>
}

interface DragSession {
  itemId: string
  itemType: BookmarkItem['type']
  pointerId: number
  startX: number
  startY: number
  startScrollLeft: number
  snapshotOrderKey: string
  active: boolean
  snapshot: HorizontalDragSnapshot<string> | null
  frame: HorizontalDragFrame<string> | null
}

function bookmarkOrderKey(items: readonly BookmarkItem[]): string {
  return items.map((item) => `${item.id}:${item.type}`).join('|')
}

function captureBookmarkSnapshot(
  container: HTMLElement,
  items: readonly BookmarkItem[],
  draggedId: string,
  appliedOffsets: ReadonlyMap<string, number> | null,
): HorizontalDragSnapshot<string> | null {
  const byId = new Map(items.map((item) => [item.id, item]))
  const rawBoxes: {
    id: string
    left: number
    right: number
    width: number
    acceptsDropInto?: boolean
  }[] = []
  for (const node of container.querySelectorAll<HTMLElement>('[data-bookmark-id]')) {
    const id = node.dataset['bookmarkId']
    if (id === undefined) continue
    const item = byId.get(id)
    if (!item) continue
    const rect = node.getBoundingClientRect()
    const offset = appliedOffsets?.get(id) ?? 0
    rawBoxes.push({
      id,
      left: rect.left - offset,
      right: rect.right - offset,
      width: rect.width,
      ...(item.type === 'folder' ? { acceptsDropInto: true } : {}),
    })
  }
  return createHorizontalDragSnapshot(rawBoxes, draggedId, BOOKMARK_GAP)
}

interface Props {
  items: BookmarkItem[]
  openFolderId: string | null
}

export function BookmarksBar({ items, openFolderId }: Props) {
  const { bookmarks: words } = useText()
  const { run } = window.browser
  const itemsRef = useRef<HTMLDivElement>(null)
  const liveItemsRef = useRef(items)
  liveItemsRef.current = items
  const openFolderRef = useRef(openFolderId)
  openFolderRef.current = openFolderId

  const orderKey = bookmarkOrderKey(items)
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null)
  const [renamingLinkId, setRenamingLinkId] = useState<string | null>(null)
  const [drag, setDrag] = useState<DragVisual | null>(null)
  const [settling, setSettling] = useState<SettlingVisual | null>(null)
  const settleTimerRef = useRef(0)

  const sessionRef = useRef<DragSession | null>(null)
  const cancelSessionRef = useRef<((updateState?: boolean) => void) | null>(null)
  const { clearSuppressClick, armSuppressClick, onPointerDownCapture, onClickCapture } =
    useClickSuppress(() => sessionRef.current !== null)

  const activeSettling = settling !== null && settling.beforeOrderKey === orderKey ? settling : null
  const appliedOffsetsRef = useRef<ReadonlyMap<string, number> | null>(null)

  useLayoutEffect(() => {
    if (drag !== null) {
      const map = new Map(drag.neighborOffsets)
      map.set(drag.draggedId, drag.dx)
      appliedOffsetsRef.current = map
    } else {
      appliedOffsetsRef.current = activeSettling?.offsets ?? null
    }
  }, [drag, activeSettling])

  const clearSettling = (): void => {
    window.clearTimeout(settleTimerRef.current)
    settleTimerRef.current = 0
    setSettling(null)
  }

  useEffect(() => {
    if (settling !== null && settling.beforeOrderKey !== orderKey) {
      window.clearTimeout(settleTimerRef.current)
      settleTimerRef.current = 0
      setSettling(null)
    }
  }, [settling, orderKey])

  useEffect(() => {
    if (
      renamingFolderId !== null &&
      !items.some((item) => item.type === 'folder' && item.id === renamingFolderId)
    ) {
      setRenamingFolderId(null)
    }
    if (
      renamingLinkId !== null &&
      !items.some((item) => item.type === 'link' && item.id === renamingLinkId)
    ) {
      setRenamingLinkId(null)
    }
  }, [items, renamingFolderId, renamingLinkId])

  useEffect(
    () => () => {
      cancelSessionRef.current?.(false)
      window.clearTimeout(settleTimerRef.current)
    },
    [],
  )

  useEffect(
    () =>
      window.browser.onBookmarkAction((action) => {
        cancelSessionRef.current?.()
        if (action.type === 'new-folder') {
          setRenamingFolderId(null)
          setRenamingLinkId(null)
          setCreatingFolder(true)
        } else if (action.type === 'rename-folder') {
          const exists = liveItemsRef.current.some(
            (item): item is BookmarkFolder => item.type === 'folder' && item.id === action.id,
          )
          if (exists) {
            setCreatingFolder(false)
            setRenamingLinkId(null)
            setRenamingFolderId(action.id)
          }
        } else if (action.folderId === undefined) {
          const exists = liveItemsRef.current.some(
            (item): item is BookmarkLink => item.type === 'link' && item.id === action.id,
          )
          if (exists) {
            setCreatingFolder(false)
            setRenamingFolderId(null)
            setRenamingLinkId(action.id)
          }
        }
      }),
    [],
  )

  const openContextMenu = (event: ReactMouseEvent<HTMLElement>, id?: string): void => {
    event.preventDefault()
    event.stopPropagation()
    cancelSessionRef.current?.()
    let x = event.clientX
    let y = event.clientY
    if (x === 0 && y === 0) {
      const rect = event.currentTarget.getBoundingClientRect()
      x = rect.left + rect.width / 2
      y = rect.bottom
    }
    void run({
      type: 'open-bookmark-menu',
      ...(id !== undefined ? { id } : {}),
      x,
      y,
    })
  }

  const onItemPointerDown = (
    event: ReactPointerEvent<HTMLButtonElement>,
    item: BookmarkItem,
  ): void => {
    if (
      event.button !== 0 ||
      creatingFolder ||
      renamingFolderId !== null ||
      renamingLinkId !== null
    )
      return
    cancelSessionRef.current?.()
    clearSettling()
    clearSuppressClick()

    const session: DragSession = {
      itemId: item.id,
      itemType: item.type,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startScrollLeft: itemsRef.current?.scrollLeft ?? 0,
      snapshotOrderKey: '',
      active: false,
      snapshot: null,
      frame: null,
    }
    sessionRef.current = session

    const finish = (commit: boolean, waitForRelease = false, updateState = true): void => {
      removeListeners()
      const current = sessionRef.current
      sessionRef.current = null
      if (!current) return
      const container = itemsRef.current
      if (container && current.active) {
        try {
          if (container.hasPointerCapture(current.pointerId)) {
            container.releasePointerCapture(current.pointerId)
          }
        } catch {
          // Synthetic pointers do not hold capture.
        }
      }
      if (current.active) {
        if (updateState) {
          armSuppressClick(waitForRelease ? current.pointerId : null)
        }
        if (commit && current.snapshot && current.frame) {
          const orderStillValid =
            bookmarkOrderKey(liveItemsRef.current) === current.snapshotOrderKey
          if (!orderStillValid) {
            if (updateState) setDrag(null)
            return
          }
          if (current.frame.dropIntoId !== null) {
            void run({
              type: 'move-bookmark-item',
              id: current.itemId,
              toFolderId: current.frame.dropIntoId,
            })
          } else {
            const drop = dropCommandOf(current.snapshot, current.frame)
            if (drop !== null) {
              if (updateState) {
                window.clearTimeout(settleTimerRef.current)
                setSettling({
                  beforeOrderKey: bookmarkOrderKey(liveItemsRef.current),
                  offsets: settledOffsetsOf(current.snapshot, current.frame.toIndex),
                })
                settleTimerRef.current = window.setTimeout(() => {
                  settleTimerRef.current = 0
                  setSettling(null)
                }, SETTLE_TIMEOUT_MS)
              }
              void run({
                type: 'move-bookmark-item',
                id: current.itemId,
                targetId: drop.targetId,
                position: drop.position,
              })
            }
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
      const liveItems = liveItemsRef.current
      if (!liveItems.some((candidate) => candidate.id === current.itemId)) {
        finish(false)
        return
      }
      const container = itemsRef.current
      if (!container) return
      if (!current.active) {
        const distance = Math.hypot(
          moveEvent.clientX - current.startX,
          moveEvent.clientY - current.startY,
        )
        if (distance <= DRAG_THRESHOLD) return
        const snapshot = captureBookmarkSnapshot(
          container,
          liveItems,
          current.itemId,
          appliedOffsetsRef.current,
        )
        if (!snapshot) {
          finish(false)
          return
        }
        current.active = true
        current.startScrollLeft = container.scrollLeft
        current.snapshot = snapshot
        current.snapshotOrderKey = bookmarkOrderKey(liveItems)
        if (openFolderRef.current !== null) {
          void run({ type: 'close-bookmark-folder' })
        }
        try {
          container.setPointerCapture(current.pointerId)
        } catch {
          // Synthetic pointers cannot be captured; window listeners still track them.
        }
      } else if (bookmarkOrderKey(liveItems) !== current.snapshotOrderKey) {
        finish(false)
        return
      }
      const snapshot = current.snapshot
      if (!snapshot) return
      const rawDx =
        moveEvent.clientX - current.startX + (container.scrollLeft - current.startScrollLeft)
      const frame = computeHorizontalDragFrame(snapshot, rawDx, {
        canDropInto: current.itemType === 'link',
        dropIntoEdgeRatio: DEFAULT_DROP_INTO_EDGE_RATIO,
        previousDropIntoId: current.frame?.dropIntoId ?? null,
      })
      current.frame = frame
      setDrag((prev) =>
        prev?.draggedId === frame.draggedId &&
        prev.dx === frame.dx &&
        prev.toIndex === frame.toIndex &&
        prev.dropIntoId === frame.dropIntoId
          ? prev
          : {
              draggedId: frame.draggedId,
              dx: frame.dx,
              toIndex: frame.toIndex,
              dropIntoId: frame.dropIntoId,
              neighborOffsets: frame.neighborOffsets,
            },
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

    const onKeyDown = (keyEvent: KeyboardEvent): void => {
      if (keyEvent.key !== 'Escape') return
      finish(false, true)
    }

    const captureTarget = itemsRef.current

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
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onBlur)
      captureTarget?.removeEventListener('lostpointercapture', onLostPointerCapture)
      cancelSessionRef.current = null
    }

    cancelSessionRef.current = (updateState = true) => {
      finish(false, false, updateState)
    }
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onBlur)
    captureTarget?.addEventListener('lostpointercapture', onLostPointerCapture)
  }

  return (
    <div
      className="bookmarks-bar"
      role="toolbar"
      aria-label={words.barLabel}
      onContextMenu={(event) => {
        openContextMenu(event)
      }}
      onPointerDownCapture={onPointerDownCapture}
      onClickCapture={onClickCapture}
    >
      <div ref={itemsRef} className="bookmarks-items">
        {items.length === 0 && !creatingFolder && (
          <span className="bookmarks-empty">{words.barEmpty}</span>
        )}
        {items.map((item) => {
          const isDragging = drag?.draggedId === item.id
          const isSliding = drag !== null && !isDragging
          const isDropInto = drag?.dropIntoId === item.id
          const dragOffset =
            drag !== null
              ? isDragging
                ? drag.dx
                : (drag.neighborOffsets.get(item.id) ?? 0)
              : (activeSettling?.offsets.get(item.id) ?? null)
          const dragStyle: CSSProperties | undefined =
            dragOffset !== null ? { transform: `translateX(${dragOffset}px)` } : undefined
          const dragTargetIndex = isDragging && drag.dropIntoId === null ? drag.toIndex : undefined
          const className = [
            'bookmark-pill',
            item.type === 'folder' ? 'bookmark-folder' : 'bookmark-link',
            isDragging ? 'dragging' : '',
            isSliding ? 'bookmark-sliding' : '',
            isDropInto ? 'drop-into' : '',
          ]
            .filter(Boolean)
            .join(' ')

          if (item.type === 'folder') {
            if (renamingFolderId === item.id) {
              return (
                <BookmarkInlineInput
                  key={item.id}
                  className="bookmark-inline-form"
                  initialValue={item.name}
                  ariaLabel={words.renameNamed(item.name)}
                  placeholder={words.folderNamePlaceholder}
                  folderInputKind="rename"
                  maxLength={MAX_BOOKMARK_FOLDER_NAME}
                  onSave={(name) => {
                    setRenamingFolderId(null)
                    if (name !== item.name) {
                      void run({ type: 'rename-bookmark-folder', id: item.id, name })
                    }
                  }}
                  onCancel={() => {
                    setRenamingFolderId(null)
                  }}
                />
              )
            }
            const isOpen = openFolderId === item.id
            return (
              <button
                key={item.id}
                type="button"
                className={className}
                style={dragStyle}
                data-bookmark-id={item.id}
                data-bookmark-type="folder"
                data-bookmark-folder-trigger=""
                data-drag-target-index={dragTargetIndex}
                aria-expanded={isOpen}
                aria-haspopup="menu"
                title={item.name}
                onPointerDown={(event) => {
                  onItemPointerDown(event, item)
                }}
                onContextMenu={(event) => {
                  openContextMenu(event, item.id)
                }}
                onClick={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect()
                  void run({
                    type: 'open-bookmark-folder',
                    id: item.id,
                    x: rect.left,
                    width: rect.width,
                  })
                }}
              >
                {FOLDER}
                <span className="label">{item.name}</span>
                <span className="bookmark-chevron" aria-hidden="true">
                  {DOWN}
                </span>
              </button>
            )
          }

          const label = item.title || plainAddress(item.url)
          if (renamingLinkId === item.id) {
            return (
              <BookmarkInlineInput
                key={item.id}
                className="bookmark-inline-form"
                initialValue={label}
                ariaLabel={words.renameNamed(label)}
                placeholder={words.editorName}
                linkInputKind="rename"
                maxLength={MAX_BOOKMARK_TITLE}
                onSave={(title) => {
                  setRenamingLinkId(null)
                  if (title !== label && title !== item.title) {
                    void run({ type: 'rename-bookmark', id: item.id, title })
                  }
                }}
                onCancel={() => {
                  setRenamingLinkId(null)
                }}
              />
            )
          }
          return (
            <button
              key={item.id}
              type="button"
              className={className}
              style={dragStyle}
              data-bookmark-id={item.id}
              data-bookmark-type="link"
              data-drag-target-index={dragTargetIndex}
              title={`${label}\n${item.url}`}
              onPointerDown={(event) => {
                onItemPointerDown(event, item)
              }}
              onMouseDown={(event) => {
                if (event.button === 1) event.preventDefault()
              }}
              onContextMenu={(event) => {
                openContextMenu(event, item.id)
              }}
              onAuxClick={(event) => {
                if (event.button !== 1) return
                event.preventDefault()
                void run({ type: 'new-tab', url: item.url })
              }}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey) {
                  void run({ type: 'new-tab', url: item.url })
                } else {
                  void run({ type: 'navigate', input: item.url })
                }
              }}
            >
              <BookmarkIcon bookmark={item} />
              <span className="label">{label}</span>
            </button>
          )
        })}
        {creatingFolder && (
          <BookmarkInlineInput
            className="bookmark-inline-form"
            initialValue=""
            ariaLabel={words.newFolder}
            placeholder={words.folderNamePlaceholder}
            folderInputKind="create"
            maxLength={MAX_BOOKMARK_FOLDER_NAME}
            onSave={(name) => {
              setCreatingFolder(false)
              void run({ type: 'create-bookmark-folder', name })
            }}
            onCancel={() => {
              setCreatingFolder(false)
            }}
          />
        )}
      </div>
      {items.length > 0 && <span className="bookmarks-bar-sep" aria-hidden="true" />}
      <button
        type="button"
        className="icon small bookmarks-add-folder"
        aria-label={words.newFolder}
        title={words.newFolder}
        data-new-folder-button=""
        onClick={() => {
          void run({ type: 'close-bookmark-folder' })
          setRenamingFolderId(null)
          setRenamingLinkId(null)
          setCreatingFolder(true)
        }}
      >
        {FOLDER_PLUS}
      </button>
    </div>
  )
}
