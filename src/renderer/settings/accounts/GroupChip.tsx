import type { ReactNode } from 'react'
import { Glyphs } from '../../Glyphs.tsx'

interface Props {
  children: ReactNode
  count: number
  isPressed: boolean
  /** Dimmed: nothing of it is in sight. */
  isEmpty?: boolean
  onClick: () => void
}

export function GroupChip({ children, count, isPressed, isEmpty, onClick }: Props) {
  return (
    <button
      type="button"
      className="group-chip"
      data-empty={isEmpty ? 'true' : undefined}
      aria-pressed={isPressed}
      onClick={onClick}
    >
      {children}{' '}
      <span className="group-chip-count">
        <Glyphs text={String(count)} />
      </span>
    </button>
  )
}
