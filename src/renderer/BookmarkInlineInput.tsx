import { useRef, useState, type ReactNode } from 'react'

export interface BookmarkInlineInputProps {
  initialValue: string
  ariaLabel: string
  placeholder: string
  className: string
  maxLength?: number
  leading?: ReactNode
  folderInputKind?: 'create' | 'rename'
  linkInputKind?: 'rename'
  folderLinkRenameId?: string
  onSave: (value: string) => void
  onCancel: () => void
}

/** Shared inline rename/create form used in the bookmarks bar and open folder dropdown. */
export function BookmarkInlineInput({
  initialValue,
  ariaLabel,
  placeholder,
  className,
  maxLength,
  leading,
  folderInputKind,
  linkInputKind,
  folderLinkRenameId,
  onSave,
  onCancel,
}: BookmarkInlineInputProps) {
  const [value, setValue] = useState(initialValue)
  const doneRef = useRef(false)
  const initialTrimmed = initialValue.trim()

  const commit = (raw: string): void => {
    if (doneRef.current) return
    doneRef.current = true
    const trimmed = raw.trim()
    if (trimmed === '' || trimmed === initialTrimmed) {
      onCancel()
    } else {
      onSave(trimmed)
    }
  }

  const cancel = (): void => {
    if (doneRef.current) return
    doneRef.current = true
    onCancel()
  }

  return (
    <form
      className={className}
      data-bookmark-folder-input={folderInputKind}
      data-bookmark-link-input={linkInputKind}
      data-folder-link-rename={folderLinkRenameId}
      onPointerDown={(event) => {
        event.stopPropagation()
      }}
      onContextMenu={(event) => {
        event.stopPropagation()
      }}
      onSubmit={(event) => {
        event.preventDefault()
        commit(value)
      }}
    >
      {leading}
      <input
        type="text"
        aria-label={ariaLabel}
        placeholder={placeholder}
        maxLength={maxLength}
        autoFocus
        spellCheck={false}
        value={value}
        onFocus={(event) => {
          event.target.select()
        }}
        onChange={(event) => {
          setValue(event.target.value)
        }}
        onBlur={(event) => {
          commit(event.target.value)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            cancel()
          }
        }}
      />
    </form>
  )
}
