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
  placeCursor: (start: Point | null, look: CursorLook, promoteTop?: boolean) => void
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
  /** Reset inherited & UA popover styles inside the closed shadow root without blocking inline/WAAPI transform, opacity or display. */
  const SHEET = [
    ':host > div, [popover] {',
    '  all: initial;',
    '  position: fixed !important;',
    '  inset: 0 auto auto 0 !important;',
    '  width: 0 !important;',
    '  height: 0 !important;',
    '  margin: 0 !important;',
    '  padding: 0 !important;',
    '  border: 0 !important;',
    '  background: transparent !important;',
    '  overflow: visible !important;',
    '  pointer-events: none !important;',
    '  transition: opacity 0.4s !important;',
    '}',
    '[popover]::backdrop {',
    '  display: none !important;',
    '  background: transparent !important;',
    '  backdrop-filter: none !important;',
    '  pointer-events: none !important;',
    '}',
  ].join('\n')

  interface Parts {
    outer: HTMLElement
    host: HTMLElement
    arrow: SVGElement
    ring: HTMLElement
    label: HTMLElement
    step: HTMLElement
  }
  let parts: Parts | null = null
  let position: Point = { x: 0, y: 0 }
  let hasPosition = false
  let lastLook: CursorLook | null = null
  let movement: Animation[] = []
  let stepTimer = 0
  let idleTimer = 0
  let hidden = false
  let promoting = false
  let toggleWatched = false
  let observedRoot: Element | null = null
  let topLayerObserver: MutationObserver | null = null

  const at = ({ x, y }: Point): string => `translate(${x}px, ${y}px)`
  const calm = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches

  const isAttached = (target: Parts | null): target is Parts =>
    target !== null && target.outer.isConnected && target.host.isConnected

  const supportsPopover = (element: HTMLElement): boolean =>
    'popover' in element &&
    typeof Reflect.get(element, 'showPopover') === 'function' &&
    typeof Reflect.get(element, 'hidePopover') === 'function'

  const isOpenDialog = (node: Node): boolean =>
    node instanceof Element && node.tagName === 'DIALOG' && node.hasAttribute('open')

  function promote(target: Pick<Parts, 'outer' | 'host'>): void {
    const { outer, host } = target
    if (
      promoting ||
      hidden ||
      !outer.isConnected ||
      !host.isConnected ||
      host.style.display === 'none'
    ) {
      return
    }
    if (!supportsPopover(host)) return
    promoting = true
    try {
      if (host.matches(':popover-open')) host.hidePopover()
      host.showPopover()
    } catch {
      // Never block the agent if the page or engine rejects popover state changes.
    } finally {
      promoting = false
    }
  }

  function watchTopLayer(): void {
    if (!toggleWatched) {
      toggleWatched = true
      document.addEventListener(
        'toggle',
        (event) => {
          if (promoting || !parts) return
          if (
            !(event.target instanceof Element) ||
            event.target === parts.host ||
            event.target === parts.outer ||
            event.target.localName === 'details'
          ) {
            return
          }
          if (!('newState' in event) || event.newState !== 'open') return
          promote(parts)
        },
        true,
      )
    }
    const root = document.documentElement
    if (observedRoot === root) return
    topLayerObserver?.disconnect()
    observedRoot = root
    if (typeof Reflect.get(globalThis, 'MutationObserver') !== 'function') return
    topLayerObserver = new MutationObserver((records) => {
      if (promoting || !parts) return
      for (const record of records) {
        if (record.target === parts.outer || record.target === parts.host) continue
        if (record.type === 'attributes') {
          if (isOpenDialog(record.target)) {
            promote(parts)
            return
          }
        } else if (record.type === 'childList') {
          for (const added of record.addedNodes) {
            if (added !== parts.outer && added !== parts.host && isOpenDialog(added)) {
              promote(parts)
              return
            }
          }
        }
      }
    })
    topLayerObserver.observe(root, {
      attributes: true,
      attributeFilter: ['open'],
      childList: true,
      subtree: true,
    })
  }

  function box(style: Partial<CSSStyleDeclaration>): HTMLElement {
    const element = document.createElement('span')
    Object.assign(element.style, style)
    return element
  }

  function build(start: Point | null, color: string): Parts {
    position = start ?? { x: innerWidth / 2, y: innerHeight / 2 }
    hasPosition = true
    const outer = document.createElement('div')
    outer.setAttribute('aria-hidden', 'true')
    const shadow = outer.attachShadow({ mode: 'closed' })
    const style = document.createElement('style')
    style.textContent = SHEET
    const host = document.createElement('div')
    const topLayer = supportsPopover(host)
    if (topLayer) host.popover = 'manual'
    Object.assign(outer.style, {
      all: 'initial',
      display: hidden ? 'none' : 'block',
      position: 'fixed',
      inset: '0',
      width: '0',
      height: '0',
      pointerEvents: 'none',
      ...(topLayer ? { transform: at(position) } : {}),
    })
    Object.assign(host.style, {
      display: hidden ? 'none' : 'block',
      zIndex: '2147483647',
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
    host.append(ring, arrow, label)
    shadow.append(style, host)
    document.documentElement.append(outer)
    const built: Parts = { outer, host, arrow, ring, label, step }
    watchTopLayer()
    promote(built)
    return built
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

  function syncCursor(start: Point | null, look: CursorLook): { shown: Parts; created: boolean } {
    lastLook = { ...look }
    let created = false
    if (!isAttached(parts)) {
      parts = build(start ?? (hasPosition ? position : null), look.color)
      created = true
    }
    const shown = parts
    if (!created && start !== null) {
      for (const part of movement) part.cancel()
      movement = []
      position = start
      hasPosition = true
      const target = at(start)
      shown.host.style.transform = target
      if (supportsPopover(shown.host)) shown.outer.style.transform = target
    }
    shown.host.style.opacity = '1'
    shown.step.textContent = look.step ? `  ${look.step}` : ''
    shown.step.style.whiteSpace = 'pre'
    shown.label.replaceChildren(look.name, shown.step)
    settleLabel(shown)
    clearTimeout(stepTimer)
    clearTimeout(idleTimer)
    stepTimer = window.setTimeout(() => {
      shown.step.textContent = ''
      if (lastLook) lastLook = { ...lastLook, step: null }
      settleLabel(shown)
    }, STEP_SHOWN_FOR)
    idleTimer = window.setTimeout(() => {
      shown.host.style.opacity = '0'
    }, GONE_AFTER)
    return { shown, created }
  }

  function placeCursor(start: Point | null, look: CursorLook, promoteTop = true): void {
    const { shown, created } = syncCursor(start, look)
    if (!created && promoteTop) promote(shown)
  }

  function moveCursor(to: Point, look: CursorLook, glide: boolean): number {
    const { shown, created } = syncCursor(null, look)
    const { outer, host, label } = shown
    // A new movement starts from where the last one is now, even halfway.
    const { e, f } = new DOMMatrix(getComputedStyle(host).transform)
    const from = { x: e, y: f }
    for (const part of movement) part.cancel()
    movement = []
    if (!created) promote(shown)
    position = to
    hasPosition = true
    settleLabel(shown)
    const target = at(to)
    host.style.transform = target
    const topLayer = supportsPopover(host)
    if (topLayer) outer.style.transform = target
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
    const frames = path.map((point) => ({ transform: at(point) }))
    movement = [
      host.animate(frames, { duration }),
      ...(topLayer ? [outer.animate(frames, { duration })] : []),
      label.animate(
        path.map(({ x }) => ({ left: `${besideAt(x, width)}px` })),
        { duration },
      ),
    ]
    return duration
  }

  function tapCursor(): void {
    if (!isAttached(parts) || calm()) return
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
    hidden = !visible
    if (!visible) {
      if (!parts) return
      const { outer, host } = parts
      if (supportsPopover(host)) {
        promoting = true
        try {
          if (host.matches(':popover-open')) host.hidePopover()
        } catch {
          // Ignore popover state errors while hiding.
        } finally {
          promoting = false
        }
      }
      outer.style.display = 'none'
      host.style.display = 'none'
      return
    }
    if (!isAttached(parts)) {
      if (!lastLook) return
      syncCursor(position, lastLook)
      return
    }
    parts.outer.style.display = 'block'
    parts.host.style.display = 'block'
    promote(parts)
    settleLabel(parts)
  }

  return {
    placeCursor,
    moveCursor,
    tapCursor,
    showCursor,
    isCursor: (node) => node === parts?.outer || node === parts?.host,
  }
}
