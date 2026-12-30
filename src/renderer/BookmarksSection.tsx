import { useState } from 'react'
import type { Bookmark } from '../shared/bookmarks.ts'
import { plainAddress } from '../shared/visits.ts'
import { BookmarkIcon } from './BookmarkIcon.tsx'
import { CLOSE, PENCIL, STAR } from './icons.tsx'
import { useBookmarks } from './useBookmarks.ts'
import { useText } from './text.ts'

function Row({ bookmark }: { bookmark: Bookmark }) {
  const { bookmarks: words, common } = useText()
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
          aria-label={words.nameOf(title)}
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
        aria-label={words.renameNamed(title)}
        title={words.rename}
        onClick={() => {
          setNaming(true)
        }}
      >
        {PENCIL}
      </button>
      <button
        className="icon small"
        aria-label={common.removeNamed(title)}
        title={words.remove}
        onClick={() => void run({ type: 'remove-bookmark', url })}
      >
        {CLOSE}
      </button>
    </li>
  )
}

export function BookmarksSection({ version }: { version: number }) {
  const { bookmarks: words, common } = useText()
  const bookmarks = useBookmarks(version)
  return (
    <>
      <header>
        <h1>{common.bookmarks}</h1>
        <p>{words.intro}</p>
      </header>
      {bookmarks?.length === 0 && (
        <div className="card empty">
          {STAR}
          <h2>{words.empty}</h2>
          <p>{words.emptyHint}</p>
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
