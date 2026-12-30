import { useState } from 'react'
import type { Bookmark } from '../shared/bookmarks.ts'
import { plainAddress } from '../shared/visits.ts'
import { BookmarkIcon } from './BookmarkIcon.tsx'
import { CLOSE, PENCIL, STAR } from './icons.tsx'
import { useBookmarks } from './useBookmarks.ts'

function Row({ bookmark }: { bookmark: Bookmark }) {
  const { run } = window.browser
  const [isNaming, setNaming] = useState(false)
  const { url } = bookmark
  const address = plainAddress(url)
  const title = bookmark.title || address
  const rename = (name: string): void => {
    setNaming(false)
    if (name !== title) void run({ type: 'rename-bookmark', url, title: name })
  }
  if (isNaming) {
    return (
      <li className="visit naming">
        <BookmarkIcon bookmark={bookmark} />
        <input
          aria-label={`Name of ${title}`}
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
            if (event.key === 'Enter') rename(event.currentTarget.value)
            else if (event.key === 'Escape') setNaming(false)
          }}
        />
      </li>
    )
  }
  return (
    <li className="visit">
      <button
        className="visit-page"
        title={url}
        onClick={() => void run({ type: 'navigate', input: url })}
      >
        <BookmarkIcon bookmark={bookmark} />
        <span>
          <strong className="label">{title}</strong>
          <span className="label">{address}</span>
        </span>
      </button>
      <button
        className="icon small"
        aria-label={`Rename ${title}`}
        title="Rename"
        onClick={() => {
          setNaming(true)
        }}
      >
        {PENCIL}
      </button>
      <button
        className="icon small"
        aria-label={`Remove ${title}`}
        title="Remove bookmark"
        onClick={() => void run({ type: 'remove-bookmark', url })}
      >
        {CLOSE}
      </button>
    </li>
  )
}

export function BookmarksSection({ version }: { version: number }) {
  const bookmarks = useBookmarks(version)
  return (
    <>
      <header>
        <h1>Bookmarks</h1>
        <p>Pages to find again. The first ones are also on every new tab.</p>
      </header>
      {bookmarks?.length === 0 && (
        <div className="card empty">
          {STAR}
          <h2>Nothing here yet</h2>
          <p>Press the star next to the address to keep a page.</p>
        </div>
      )}
      {bookmarks !== null && bookmarks.length > 0 && (
        <ul className="card">
          {bookmarks.map((bookmark) => (
            <Row key={bookmark.url} bookmark={bookmark} />
          ))}
        </ul>
      )}
    </>
  )
}
