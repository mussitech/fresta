import type { HTMLAttributes, ReactNode, RefObject } from 'react'

interface OverlayCardBaseProps extends Omit<HTMLAttributes<HTMLElement>, 'className'> {
  shellClassName?: string
  surfaceClassName?: string
  shellRef?: RefObject<HTMLDivElement | null>
  children: ReactNode
}

type OverlayCardProps =
  | (OverlayCardBaseProps & {
      as?: 'section'
      surfaceRef?: RefObject<HTMLElement | null>
    })
  | (OverlayCardBaseProps & {
      as: 'div'
      surfaceRef?: RefObject<HTMLDivElement | null>
    })

/** Shared overlay shell (unclipped transparent shadow gutter) and opaque elevated card surface. */
export function OverlayCard(props: OverlayCardProps) {
  const { as, shellClassName, surfaceClassName, shellRef, surfaceRef, children, ...surfaceProps } =
    props
  const shellClass = shellClassName ? `overlay-shell ${shellClassName}` : 'overlay-shell'
  const surfaceClass = surfaceClassName ? `overlay-surface ${surfaceClassName}` : 'overlay-surface'

  if (as === 'div') {
    return (
      <div ref={shellRef} className={shellClass}>
        <div ref={surfaceRef} className={surfaceClass} {...surfaceProps}>
          {children}
        </div>
      </div>
    )
  }

  return (
    <div ref={shellRef} className={shellClass}>
      <section ref={surfaceRef} className={surfaceClass} {...surfaceProps}>
        {children}
      </section>
    </div>
  )
}
