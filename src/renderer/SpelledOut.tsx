import { visible } from '../shared/unseen.ts'
import { AccountName } from './AccountName.tsx'

/** A field shows nothing of what hides in it: what does is spelled out under it. */
export function SpelledOut({ label, value }: { label: string; value: string }) {
  if (visible(value) === value) return null
  return (
    <small className="spelled-out">
      {label}: <AccountName name={value} />
    </small>
  )
}
