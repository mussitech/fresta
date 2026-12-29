export interface Point {
  x: number
  y: number
}

export interface CursorLook {
  name: string
  color: string
  /** What the agent is doing now, shown next to its name for a moment. */
  step: string | null
}

export interface CursorTools {
  /** Shows the cursor where it is, or at `start` when this page does not have it yet. */
  placeCursor: (start: Point | null, look: CursorLook) => void
  /** Moves the cursor and answers with how long the movement takes, in milliseconds. */
  moveCursor: (to: Point, look: CursorLook, glide: boolean) => number
  tapCursor: () => void
  showCursor: (visible: boolean) => void
  isCursor: (node: Node) => boolean
}

/**
 * The pointer the person sees moving; the page never gets any event from it.
 * It is sent to the page as source text, so it must not use anything from outside its own body.
 */
export function createCursor(): CursorTools {
  const INK = '#101112'
  const STEP_SHOWN_FOR = 1600
  const GONE_AFTER = 20_000
  const FRAMES = 32
  /** Where the name sits from the tip of the arrow, and how far it stays from the edges. */
  const BESIDE = 18
  const BELOW = 24
  const EDGE = 8

  interface Parts {
    host: HTMLElement
    arrow: SVGElement
    ring: HTMLElement
    label: HTMLElement
    step: HTMLElement
  }
  let parts: Parts | null = null
  let position: Point = { x: 0, y: 0 }
  let movement: Animation[] = []
  let stepTimer = 0
  let idleTimer = 0

  const at = ({ x, y }: Point): string => `translate(${x}px, ${y}px)`
  const calm = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches

  function box(style: Partial<CSSStyleDeclaration>): HTMLElement {
    const element = document.createElement('span')
    Object.assign(element.style, style)
    return element
  }

  function build(start: Point | null, color: string): Parts {
    const host = document.createElement('div')
    host.setAttribute('aria-hidden', 'true')
    position = start ?? { x: innerWidth / 2, y: innerHeight / 2 }
    Object.assign(host.style, {
      all: 'initial',
      position: 'fixed',
      left: '0',
      top: '0',
      zIndex: '2147483647',
      pointerEvents: 'none',
      transition: 'opacity 0.4s',
      transform: at(position),
    })
    const SVG = 'http://www.w3.org/2000/svg'
    const arrow = document.createElementNS(SVG, 'svg')
    arrow.setAttribute('width', '26')
    arrow.setAttribute('height', '26')
    arrow.setAttribute('viewBox', '4 4 24 24')
    Object.assign(arrow.style, {
      display: 'block',
      transformOrigin: '0 0',
      overflow: 'visible',
      filter: 'drop-shadow(0 0 0.5px rgb(0 0 0 / 0.5)) drop-shadow(0 3px 5px rgb(0 0 0 / 0.35))',
    })
    const shade = document.createElementNS(SVG, 'linearGradient')
    shade.id = 'shade'
    for (const [name, value] of Object.entries({ x1: '0', y1: '0', x2: '0.8', y2: '1' })) {
      shade.setAttribute(name, value)
    }
    for (const [offset, stopColor] of [
      ['0', `color-mix(in srgb, ${color} 72%, white)`],
      ['0.7', color],
    ] as const) {
      const stop = document.createElementNS(SVG, 'stop')
      stop.setAttribute('offset', offset)
      stop.style.stopColor = stopColor
      shade.append(stop)
    }
    const path = document.createElementNS(SVG, 'path')
    path.setAttribute(
      'd',
      'M7 5.1L25.6 11.9C27 12.4 27 14.300 25.600 14.800L18.300 17.500C17.900 17.650 17.650 17.900 17.500 18.300L14.800 25.600C14.300 27 12.400 27 11.900 25.600L5.100 7C4.700 5.800 5.800 4.700 7 5.100Z',
    )
    path.setAttribute('fill', 'url(#shade)')
    path.setAttribute('stroke', 'white')
    path.setAttribute('stroke-width', '1.8')
    path.setAttribute('stroke-linejoin', 'round')
    arrow.append(shade, path)
    const ring = box({
      position: 'absolute',
      left: '-22px',
      top: '-22px',
      width: '44px',
      height: '44px',
      boxSizing: 'border-box',
      borderRadius: '50%',
      border: `3px solid ${color}`,
      opacity: '0',
    })
    const label = box({
      position: 'absolute',
      padding: '5px 11px',
      borderRadius: '13px',
      background: INK,
      color: 'white',
      font: '600 12px/16px system-ui, sans-serif',
      whiteSpace: 'nowrap',
      boxShadow: `0 0 0 1.5px ${color}, 0 4px 14px rgb(0 0 0 / 0.3)`,
      transition: 'top 0.2s',
    })
    const step = box({ fontWeight: '400', opacity: '0.72' })
    host.attachShadow({ mode: 'closed' }).append(ring, arrow, label)
    document.documentElement.append(host)
    return { host, arrow, ring, label, step }
  }

  /** The name slides back in when it would go past the right edge. */
  function besideAt(x: number, width: number): number {
    const room = document.documentElement.clientWidth - EDGE - width - x
    return Math.max(EDGE - x, Math.min(BESIDE, room))
  }

  /** Keeps the whole name in sight: near the bottom it goes above the arrow. */
  function settleLabel({ label }: Parts): void {
    const { offsetWidth: width, offsetHeight: height } = label
    const isLow = position.y + BELOW + height + EDGE > innerHeight
    label.style.left = `${besideAt(position.x, width)}px`
    label.style.top = `${isLow ? -height - EDGE : BELOW}px`
  }

  function placeCursor(start: Point | null, { name, color, step }: CursorLook): void {
    if (!parts?.host.isConnected) parts = build(start, color)
    const shown = parts
    shown.host.style.opacity = '1'
    shown.step.textContent = step ? `  ${step}` : ''
    shown.step.style.whiteSpace = 'pre'
    shown.label.replaceChildren(name, shown.step)
    settleLabel(shown)
    clearTimeout(stepTimer)
    clearTimeout(idleTimer)
    stepTimer = window.setTimeout(() => {
      shown.step.textContent = ''
      settleLabel(shown)
    }, STEP_SHOWN_FOR)
    idleTimer = window.setTimeout(() => {
      shown.host.style.opacity = '0'
    }, GONE_AFTER)
  }

  function moveCursor(to: Point, look: CursorLook, glide: boolean): number {
    placeCursor(null, look)
    if (!parts) return 0
    const { host, label } = parts
    // A new movement starts from where the last one is now, even halfway.
    const { e, f } = new DOMMatrix(getComputedStyle(host).transform)
    const from = { x: e, y: f }
    for (const part of movement) part.cancel()
    movement = []
    position = to
    settleLabel(parts)
    host.style.transform = at(to)
    const across = to.x - from.x
    const down = to.y - from.y
    const distance = Math.hypot(across, down)
    if (!glide || distance < 2 || calm()) return 0

    // A hand moves in a slight arc, slow at both ends.
    const bend = Math.min(distance * 0.14, 70) / distance
    const middle = {
      x: (from.x + to.x) / 2 + down * bend,
      y: (from.y + to.y) / 2 - across * bend,
    }
    const path = Array.from({ length: FRAMES + 1 }, (_, index) => {
      const time = index / FRAMES
      const t = time ** 3 * (10 - 15 * time + 6 * time ** 2)
      const mix = (a: number, b: number, c: number): number =>
        (1 - t) ** 2 * a + 2 * (1 - t) * t * b + t ** 2 * c
      return { x: mix(from.x, middle.x, to.x), y: mix(from.y, middle.y, to.y) }
    })
    const duration = Math.round(Math.min(850, 320 + distance * 0.55))
    const width = label.offsetWidth
    movement = [
      host.animate(
        path.map((point) => ({ transform: at(point) })),
        { duration },
      ),
      label.animate(
        path.map(({ x }) => ({ left: `${besideAt(x, width)}px` })),
        { duration },
      ),
    ]
    return duration
  }

  function tapCursor(): void {
    if (!parts || calm()) return
    parts.arrow.animate(
      [{ transform: 'none' }, { transform: 'scale(0.78)' }, { transform: 'none' }],
      { duration: 260, easing: 'ease-out' },
    )
    parts.ring.animate(
      [
        { transform: 'scale(0.2)', opacity: 0.9 },
        { transform: 'scale(1.3)', opacity: 0 },
      ],
      { duration: 550, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)' },
    )
  }

  function showCursor(visible: boolean): void {
    if (parts) parts.host.style.display = visible ? 'block' : 'none'
  }

  return {
    placeCursor,
    moveCursor,
    tapCursor,
    showCursor,
    isCursor: (node) => node === parts?.host,
  }
}
