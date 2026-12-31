import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  formatZoomPercent,
  MAX_ZOOM_PERCENT,
  MENU_DOCK_INSET,
  MENU_EXPANDED_WIDTH,
  MENU_GAP,
  MENU_GUTTER,
  MENU_MARGIN,
  MENU_SUBMENU_GAP,
  MENU_SUBMENU_WIDTH,
  MENU_TOP,
  MENU_TOP_GUTTER,
  MENU_WIDTH,
  menuBounds,
  MIN_ZOOM_PERCENT,
  zoomPercentOf,
} from '../src/shared/menu.ts'
import { TOOLBAR_HEIGHT } from '../src/shared/types.ts'

test('menuBounds right-aligns the visible card to the anchor or dock edge below the toolbar at fixed expanded width', () => {
  const wide = { width: 1360, height: 880 }
  const overhang = MENU_GUTTER - MENU_MARGIN
  const defaultX = wide.width - MENU_DOCK_INSET + MENU_GUTTER - MENU_EXPANDED_WIDTH

  assert.equal(MENU_TOP_GUTTER, 4)
  assert.equal(MENU_TOP, TOOLBAR_HEIGHT + MENU_GAP - MENU_TOP_GUTTER)
  assert.equal(MENU_EXPANDED_WIDTH, MENU_WIDTH + MENU_SUBMENU_WIDTH + MENU_SUBMENU_GAP)

  const fallback = menuBounds(wide, 440)
  assert.deepEqual(fallback, {
    x: defaultX,
    y: MENU_TOP,
    width: MENU_EXPANDED_WIDTH,
    height: 440,
  })
  assert.equal(fallback.x + fallback.width - MENU_GUTTER, wide.width - MENU_DOCK_INSET)
  assert.equal(fallback.y + MENU_TOP_GUTTER, TOOLBAR_HEIGHT + MENU_GAP)

  const anchored = menuBounds(wide, 440, 1345)
  assert.deepEqual(anchored, {
    x: 1345 + MENU_GUTTER - MENU_EXPANDED_WIDTH,
    y: MENU_TOP,
    width: MENU_EXPANDED_WIDTH,
    height: 440,
  })
  assert.equal(anchored.x + anchored.width - MENU_GUTTER, 1345)

  // Anchored directly below the toolbar pill (y + height = 81 -> card top at 85, overlay top at 81 with zero pill overlap).
  const anchoredVertical = menuBounds(wide, 440, 1345, 81)
  assert.deepEqual(anchoredVertical, {
    x: 1345 + MENU_GUTTER - MENU_EXPANDED_WIDTH,
    y: 81 + MENU_GAP - MENU_TOP_GUTTER,
    width: MENU_EXPANDED_WIDTH,
    height: 440,
  })
  assert.equal(anchoredVertical.y + MENU_TOP_GUTTER, 81 + MENU_GAP)
  assert.ok(anchoredVertical.y >= 81)

  // Fractional toolbar pill bottoms clamp strictly below the pill via Math.ceil (81.5 and 81.333 -> y = 82).
  const anchoredWithBar = menuBounds(wide, 440, 1345, 81.5)
  assert.equal(anchoredWithBar.x, anchoredVertical.x)
  assert.equal(anchoredWithBar.width, MENU_EXPANDED_WIDTH)
  assert.equal(anchoredWithBar.y, Math.ceil(81.5 + MENU_GAP - MENU_TOP_GUTTER))
  assert.ok(anchoredWithBar.y >= 81.5)
  assert.equal(menuBounds(wide, 440, 1345, 81.333).y, 82)

  // Anchors past either window edge clamp the visible card inside the window margins.
  const pastRight = menuBounds(wide, 440, 1500)
  assert.deepEqual(pastRight, {
    x: wide.width - MENU_EXPANDED_WIDTH + overhang,
    y: MENU_TOP,
    width: MENU_EXPANDED_WIDTH,
    height: 440,
  })
  assert.equal(pastRight.x + pastRight.width - MENU_GUTTER, wide.width - MENU_MARGIN)

  const pastLeft = menuBounds(wide, 440, 120)
  assert.deepEqual(pastLeft, {
    x: -overhang,
    y: MENU_TOP,
    width: MENU_EXPANDED_WIDTH,
    height: 440,
  })
  assert.equal(pastLeft.x + MENU_GUTTER, MENU_MARGIN)
})

test('menuBounds clamps cleanly at 640x480 and on tiny viewports', () => {
  const narrow = { width: 640, height: 480 }
  const overhang = MENU_GUTTER - MENU_MARGIN
  const maxNarrowHeight = narrow.height - MENU_TOP

  const atNarrow = menuBounds(narrow, 520, 628)
  assert.deepEqual(atNarrow, {
    x: 628 + MENU_GUTTER - MENU_EXPANDED_WIDTH,
    y: MENU_TOP,
    width: MENU_EXPANDED_WIDTH,
    height: maxNarrowHeight,
  })
  assert.equal(atNarrow.x + atNarrow.width - MENU_GUTTER, 628)
  assert.ok(atNarrow.x + MENU_GUTTER >= MENU_MARGIN)
  assert.equal(atNarrow.y + atNarrow.height, narrow.height)

  // Anchored below toolbar pill at 640x480 fits full expanded width cleanly without clipping.
  const narrowAnchored = menuBounds(narrow, 520, 628, 81)
  assert.deepEqual(narrowAnchored, {
    x: 628 + MENU_GUTTER - MENU_EXPANDED_WIDTH,
    y: 81 + MENU_GAP - MENU_TOP_GUTTER,
    width: MENU_EXPANDED_WIDTH,
    height: narrow.height - (81 + MENU_GAP - MENU_TOP_GUTTER),
  })
  assert.equal(narrowAnchored.x + narrowAnchored.width - MENU_GUTTER, 628)
  assert.ok(narrowAnchored.x + MENU_GUTTER >= MENU_MARGIN)

  // Horizontal clamping at 640px keeps the visible card inside window margins.
  const leftEdge = menuBounds(narrow, 300, 40)
  assert.equal(leftEdge.x, -overhang)
  assert.equal(leftEdge.x + MENU_GUTTER, MENU_MARGIN)
  assert.equal(leftEdge.width, MENU_EXPANDED_WIDTH)
  assert.equal(leftEdge.height, 300)

  // Viewport narrower than MENU_EXPANDED_WIDTH clamps width to window width while preserving right alignment.
  const tight = menuBounds({ width: 540, height: 480 }, 420, 532, 81)
  assert.equal(tight.width, 540)
  assert.equal(tight.x + tight.width - MENU_GUTTER, 532)
  assert.ok(tight.x + MENU_GUTTER >= MENU_MARGIN)

  // Very narrow viewport shrinks width to fit within margins.
  const tiny = menuBounds({ width: 220, height: 200 }, 400, 210)
  assert.equal(tiny.x, MENU_MARGIN)
  assert.equal(tiny.width, 220 - 2 * MENU_MARGIN)
  assert.equal(tiny.height, 200 - MENU_TOP)
})

test('menuBounds falls back safely on non-finite anchors and heights', () => {
  const wide = { width: 1360, height: 880 }
  const expectedDefaultX = wide.width - MENU_DOCK_INSET + MENU_GUTTER - MENU_EXPANDED_WIDTH

  for (const badAnchor of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, null]) {
    assert.deepEqual(menuBounds(wide, 420, badAnchor), {
      x: expectedDefaultX,
      y: MENU_TOP,
      width: MENU_EXPANDED_WIDTH,
      height: 420,
    })
  }

  assert.deepEqual(menuBounds(wide, Number.NaN, undefined), {
    x: expectedDefaultX,
    y: MENU_TOP,
    width: MENU_EXPANDED_WIDTH,
    height: 1,
  })
  assert.deepEqual(menuBounds(wide, 0, undefined), {
    x: expectedDefaultX,
    y: MENU_TOP,
    width: MENU_EXPANDED_WIDTH,
    height: 1,
  })
})

test('zoomPercentOf and formatZoomPercent clamp bounds and handle invalid inputs', () => {
  assert.equal(zoomPercentOf(1), 100)
  assert.equal(zoomPercentOf(1.2), 120)
  assert.equal(zoomPercentOf(1.2 ** 0.5), 110)
  assert.equal(zoomPercentOf(1.2 ** -0.5), 91)
  assert.equal(zoomPercentOf(0.1), MIN_ZOOM_PERCENT)
  assert.equal(zoomPercentOf(8), MAX_ZOOM_PERCENT)
  assert.equal(zoomPercentOf(0), 100)
  assert.equal(zoomPercentOf(-1), 100)
  assert.equal(zoomPercentOf(Number.NaN), 100)
  assert.equal(zoomPercentOf(Number.POSITIVE_INFINITY), 100)

  assert.equal(formatZoomPercent(100), '100%')
  assert.equal(formatZoomPercent(109.6), '110%')
  assert.equal(formatZoomPercent(10), `${MIN_ZOOM_PERCENT}%`)
  assert.equal(formatZoomPercent(999), `${MAX_ZOOM_PERCENT}%`)
  assert.equal(formatZoomPercent(0), '100%')
  assert.equal(formatZoomPercent(-50), '100%')
  assert.equal(formatZoomPercent(Number.NaN), '100%')
  assert.equal(formatZoomPercent(Number.POSITIVE_INFINITY), '100%')
})
