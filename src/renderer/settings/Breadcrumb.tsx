import type { ReactNode } from 'react'
import { BACK } from '../icons.tsx'
import { useText } from '../text.ts'

interface Props {
  /** The screen it goes back to. */
  parent: string
  path: ReactNode[]
  onBack: () => void
}

/** Stays at the top while the form scrolls, so there is always a way back in sight. */
export function Breadcrumb({ parent, path, onBack }: Props) {
  const { settings } = useText()
  return (
    <div className="breadcrumb" role="navigation" aria-label={settings.breadcrumb}>
      <button type="button" className="quiet" onClick={onBack}>
        {BACK}
        {parent}
      </button>
      {path.map((name, index) => (
        <span
          key={index}
          className="label"
          aria-current={index === path.length - 1 ? 'page' : undefined}
        >
          {name}
        </span>
      ))}
    </div>
  )
}
