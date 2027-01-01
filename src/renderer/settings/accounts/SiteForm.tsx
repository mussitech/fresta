import { useState } from 'react'
import type { SiteInfo } from '../../../shared/logins.ts'
import { messageOf } from '../../message-of.ts'
import { detailsOf, SiteFields, textOf } from './SiteFields.tsx'
import { useText } from '../../text.ts'

interface Props {
  start: SiteInfo
  sites: SiteInfo[]
  onClose: () => void
}

/** What all the accounts of a site share. */
export function SiteForm({ start, sites, onClose }: Props) {
  const { common, siteForm } = useText()
  const [text, setText] = useState(() => textOf(start))
  const [address, setAddress] = useState(start.origin)
  const [error, setError] = useState('')
  return (
    <form
      className="card account-form"
      onSubmit={(event) => {
        event.preventDefault()
        window.browser
          .run({ type: 'save-site', site: { ...detailsOf(text), origin: start.origin }, address })
          .then(onClose, (failure: unknown) => {
            setError(messageOf(failure))
          })
      }}
    >
      <label className="wide">
        {siteForm.address}
        <input
          value={address}
          required
          spellCheck={false}
          onChange={(event) => {
            setAddress(event.target.value)
          }}
        />
        <small>{siteForm.addressHint}</small>
      </label>
      <SiteFields value={text} sites={sites} onChange={setText} />
      <div className="actions wide">
        {error && <p role="alert">{error}</p>}
        <button type="button" className="secondary" onClick={onClose}>
          {common.cancel}
        </button>
        <button className="primary">{siteForm.save}</button>
      </div>
    </form>
  )
}
