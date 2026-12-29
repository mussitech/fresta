import { useState } from 'react'
import type { SiteInfo } from '../shared/logins.ts'
import { messageOf } from './message-of.ts'
import { detailsOf, SiteFields, textOf } from './SiteFields.tsx'

interface Props {
  start: SiteInfo
  sites: SiteInfo[]
  onClose: () => void
}

/** What all the accounts of a site share. */
export function SiteForm({ start, sites, onClose }: Props) {
  const [text, setText] = useState(() => textOf(start))
  const [error, setError] = useState('')
  return (
    <form
      className="card account-form"
      onSubmit={(event) => {
        event.preventDefault()
        window.browser
          .run({ type: 'save-site', site: { ...detailsOf(text), origin: start.origin } })
          .then(onClose, (failure: unknown) => {
            setError(messageOf(failure))
          })
      }}
    >
      <SiteFields value={text} sites={sites} onChange={setText} />
      <div className="actions wide">
        {error && <p role="alert">{error}</p>}
        <button type="button" className="secondary" onClick={onClose}>
          Cancel
        </button>
        <button className="primary">Save site</button>
      </div>
    </form>
  )
}
