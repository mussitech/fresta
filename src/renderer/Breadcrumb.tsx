import { BACK } from './icons.tsx'

interface Props {
  /** The screen it goes back to. */
  parent: string
  path: string[]
  onBack: () => void
}

/** Stays at the top while the form scrolls, so there is always a way back in sight. */
export function Breadcrumb({ parent, path, onBack }: Props) {
  return (
    <div className="breadcrumb" role="navigation" aria-label="Breadcrumb">
      <button type="button" className="quiet" onClick={onBack}>
        {BACK}
        {parent}
      </button>
      {path.map((name, index) => (
        <span
          key={name}
          className="label"
          aria-current={index === path.length - 1 ? 'page' : undefined}
        >
          {name}
        </span>
      ))}
    </div>
  )
}
