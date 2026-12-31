import { useLayoutEffect, type RefObject } from 'react'

export type OverlaySizeCommand =
  | 'ask-size'
  | 'security-size'
  | 'bookmarks-folder-size'
  | 'bookmark-editor-size'
  | 'downloads-popover-size'
  | 'profiles-size'

function parsePx(value: string): number {
  if (!value.endsWith('px')) return 0
  const parsed = parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function borderBoxHeight(
  element: HTMLElement,
  style: CSSStyleDeclaration = getComputedStyle(element),
): number {
  if (style.height.endsWith('px')) {
    const computed = parseFloat(style.height)
    if (Number.isFinite(computed)) {
      if (style.boxSizing === 'border-box') return computed
      return (
        computed +
        parsePx(style.paddingTop) +
        parsePx(style.paddingBottom) +
        parsePx(style.borderTopWidth) +
        parsePx(style.borderBottomWidth)
      )
    }
  }
  return Math.max(element.offsetHeight, element.getBoundingClientRect().height)
}

function maxBorderBoxHeight(style: CSSStyleDeclaration): number | null {
  if (!style.maxHeight.endsWith('px')) return null
  const parsed = parseFloat(style.maxHeight)
  if (!Number.isFinite(parsed)) return null
  if (style.boxSizing === 'border-box') return parsed
  return (
    parsed +
    parsePx(style.paddingTop) +
    parsePx(style.paddingBottom) +
    parsePx(style.borderTopWidth) +
    parsePx(style.borderBottomWidth)
  )
}

function isScrollableY(style: CSSStyleDeclaration): boolean {
  return style.overflowY === 'auto' || style.overflowY === 'scroll'
}

function isSingleColumnGrid(style: CSSStyleDeclaration): boolean {
  if (style.display !== 'grid' && style.display !== 'inline-grid') return false
  const tracks = style.gridTemplateColumns.trim()
  return tracks !== '' && tracks !== 'none' && tracks.split(/\s+/).length === 1
}

function isVerticalBlockFlow(style: CSSStyleDeclaration): boolean {
  return style.display === 'block' || style.display === 'flow-root' || style.display === 'list-item'
}

/** Measures the floating-point padding-box height of a single-column container from its children. */
function measureFlowPaddingBoxHeight(
  container: HTMLElement,
  style: CSSStyleDeclaration,
): number | null {
  const isColumnFlex =
    (style.display === 'flex' || style.display === 'inline-flex') &&
    (style.flexDirection === 'column' || style.flexDirection === 'column-reverse')
  const isGrid = isSingleColumnGrid(style)
  const isBlock = isVerticalBlockFlow(style)
  if (!isColumnFlex && !isGrid && !isBlock) return null

  const padding = parsePx(style.paddingTop) + parsePx(style.paddingBottom)
  const gap = isColumnFlex || isGrid ? parsePx(style.rowGap) : 0
  let inner = 0
  let count = 0
  let prevMarginBottom = 0

  for (const child of container.children) {
    if (!(child instanceof HTMLElement)) continue
    const childStyle = getComputedStyle(child)
    if (childStyle.display === 'none') continue
    if (childStyle.position === 'absolute' || childStyle.position === 'fixed') continue
    const marginTop = parsePx(childStyle.marginTop)
    const marginBottom = parsePx(childStyle.marginBottom)
    const childHeight = borderBoxHeight(child, childStyle)
    if (count === 0) {
      inner += marginTop + childHeight
    } else if (isColumnFlex || isGrid) {
      inner += gap + prevMarginBottom + marginTop + childHeight
    } else {
      inner += Math.max(prevMarginBottom, marginTop) + childHeight
    }
    prevMarginBottom = marginBottom
    count++
  }

  if (count === 0) return null
  return padding + inner + prevMarginBottom
}

function measureChildDesiredHeight(
  child: HTMLElement,
  childStyle: CSSStyleDeclaration,
  childMeasured: number,
  isColumnFlex: boolean,
): { height: number; clipped: boolean } {
  const childBorders = parsePx(childStyle.borderTopWidth) + parsePx(childStyle.borderBottomWidth)
  const childMaxHeight = maxBorderBoxHeight(childStyle)
  const clampToMax = (raw: number): number =>
    childMaxHeight !== null ? Math.min(raw, childMaxHeight) : raw

  if (isColumnFlex) {
    const canShrink = (parseFloat(childStyle.flexShrink) || 0) > 0
    if (!canShrink) return { height: childMeasured, clipped: false }
    const flowPaddingBox = measureFlowPaddingBoxHeight(child, childStyle)
    const intrinsicPaddingBox = Math.max(child.scrollHeight, flowPaddingBox ?? 0)
    const desired = clampToMax(intrinsicPaddingBox + childBorders)
    const isClipped = child.scrollHeight > child.clientHeight && desired > childMeasured + 0.5
    return { height: Math.max(childMeasured, desired), clipped: isClipped }
  }

  // Single-column grid: scroll containers have an automatic minimum size of 0, so a
  // height-constrained overlay viewport (starting at 1px) can compress them to padding-only.
  if (!isScrollableY(childStyle) || child.scrollHeight <= child.clientHeight) {
    return { height: childMeasured, clipped: false }
  }
  const childPadding = parsePx(childStyle.paddingTop) + parsePx(childStyle.paddingBottom)
  const collapsedToPadding = childMeasured <= childPadding + childBorders + 0.5
  // Without max-height, a non-collapsed scrollable box (e.g. fixed-height .share) keeps its height.
  if (childMaxHeight === null && !collapsedToPadding) {
    return { height: childMeasured, clipped: false }
  }
  const flowPaddingBox = measureFlowPaddingBoxHeight(child, childStyle)
  const intrinsicPaddingBox = Math.max(child.scrollHeight, flowPaddingBox ?? 0)
  const desired = clampToMax(intrinsicPaddingBox + childBorders)
  const isClipped = desired > childMeasured + 0.5
  return { height: Math.max(childMeasured, desired), clipped: isClipped }
}

function measureSurfaceHeight(shell: HTMLElement): number {
  const surface = shell.firstElementChild
  if (!(surface instanceof HTMLElement)) {
    return Math.max(shell.scrollHeight, borderBoxHeight(shell))
  }
  const shellStyle = getComputedStyle(shell)
  const surfaceStyle = getComputedStyle(surface)
  const shellPadding = parsePx(shellStyle.paddingTop) + parsePx(shellStyle.paddingBottom)
  const surfaceBorders =
    parsePx(surfaceStyle.borderTopWidth) + parsePx(surfaceStyle.borderBottomWidth)
  const surfacePadding = parsePx(surfaceStyle.paddingTop) + parsePx(surfaceStyle.paddingBottom)
  const shellHeight = borderBoxHeight(shell, shellStyle)
  const surfaceHeightNow = borderBoxHeight(surface, surfaceStyle)
  const isColumnFlex =
    (surfaceStyle.display === 'flex' || surfaceStyle.display === 'inline-flex') &&
    (surfaceStyle.flexDirection === 'column' || surfaceStyle.flexDirection === 'column-reverse')
  if (isColumnFlex || isSingleColumnGrid(surfaceStyle)) {
    const gap = parsePx(surfaceStyle.rowGap)
    let content = 0
    let visibleChildren = 0
    let clipped =
      surface.scrollHeight > surface.clientHeight ||
      surfaceHeightNow <= surfaceBorders + surfacePadding
    for (const child of surface.children) {
      if (!(child instanceof HTMLElement)) continue
      const childStyle = getComputedStyle(child)
      if (childStyle.display === 'none') continue
      if (childStyle.position === 'absolute' || childStyle.position === 'fixed') continue
      const childMargins = parsePx(childStyle.marginTop) + parsePx(childStyle.marginBottom)
      const childMeasured = borderBoxHeight(child, childStyle)
      const measured = measureChildDesiredHeight(child, childStyle, childMeasured, isColumnFlex)
      if (measured.clipped) clipped = true
      content += measured.height + childMargins
      visibleChildren++
    }
    if (!clipped && visibleChildren > 0 && shellHeight > shellPadding) {
      return shellHeight
    }
    if (visibleChildren > 1) content += gap * (visibleChildren - 1)
    return Math.max(shell.scrollHeight, shellPadding + surfaceBorders + surfacePadding + content)
  }
  const clipped =
    surface.scrollHeight > surface.clientHeight ||
    surfaceHeightNow <= surfaceBorders + surfacePadding
  if (!clipped && shellHeight > shellPadding) {
    return shellHeight
  }
  const flowPaddingBox = measureFlowPaddingBoxHeight(surface, surfaceStyle)
  const intrinsicPaddingBox = Math.max(surface.scrollHeight, flowPaddingBox ?? 0)
  const surfaceHeight = Math.max(surfaceHeightNow, intrinsicPaddingBox + surfaceBorders)
  return Math.max(shell.scrollHeight, shellPadding + surfaceHeight)
}

function measureOverlayHeight(root: HTMLElement): number {
  let total = 0
  let hasShell = false
  for (const child of root.children) {
    if (!(child instanceof HTMLElement)) continue
    const style = getComputedStyle(child)
    if (style.display === 'none') continue
    if (style.position === 'absolute' || style.position === 'fixed') continue
    const margins = parsePx(style.marginTop) + parsePx(style.marginBottom)
    if (child.classList.contains('overlay-shell')) {
      hasShell = true
      total += measureSurfaceHeight(child) + margins
    } else {
      total += borderBoxHeight(child, style) + margins
    }
  }
  if (!hasShell) return Math.ceil(borderBoxHeight(root))
  return Math.ceil(Math.max(root.scrollHeight, total))
}

function fitOverlayView(commandType: OverlaySizeCommand): void {
  const root = document.getElementById('root')
  if (!root || root.firstElementChild === null) {
    void window.browser.run({ type: commandType, height: 0 })
    return
  }
  const height = measureOverlayHeight(root)
  void window.browser.run({ type: commandType, height })
}

/** Keeps an overlay view fitted to `#root` (and its inner card) across renders, resetting to 0 on unmount. */
export function useOverlayFit(
  commandType: OverlaySizeCommand,
  observedRef?: RefObject<HTMLElement | null>,
): void {
  useLayoutEffect(() => {
    fitOverlayView(commandType)
  })
  useLayoutEffect(() => {
    const root = document.getElementById('root')
    const target = observedRef ? observedRef.current : root
    if (!target) {
      return () => {
        void window.browser.run({ type: commandType, height: 0 })
      }
    }
    const sizes = new ResizeObserver(() => {
      fitOverlayView(commandType)
    })
    sizes.observe(target)
    if (root && target !== root) sizes.observe(root)
    const shell = root?.firstElementChild
    if (shell instanceof HTMLElement && shell !== target && shell !== root) {
      sizes.observe(shell)
    }
    return () => {
      sizes.disconnect()
      void window.browser.run({ type: commandType, height: 0 })
    }
  }, [commandType, observedRef])
}
