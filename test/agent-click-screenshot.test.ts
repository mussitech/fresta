import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { AgentPage, type AgentWebContents } from '../src/main/agents/agent-page.ts'
import { Agent } from '../src/main/agents/agents.ts'
import {
  formatClickResult,
  formatScreenshotGeometry,
  pngDimensions,
} from '../src/main/agents/click-screenshot.ts'
import { createCursor, type CursorTools } from '../src/main/agents/cursor-script.ts'
import {
  createPageTools,
  type PageTools,
  type Target,
  type ToggleState,
} from '../src/main/agents/page-script.ts'

type Rect = { x: number; y: number; width: number; height: number }
interface Hooks {
  open: boolean
  outer: MockEl | null
  host: MockEl | null
  mode: string | null
  kids: MockEl[]
  log: string[]
  onToggle: ((e: object) => void) | null
  onMutate: ((r: object[]) => void) | null
}
interface Doc {
  nodeType: number
  defaultView: { innerWidth: number; innerHeight: number; frameElement: null }
  documentElement: MockEl | null
  elementFromPoint: (x: number, y: number) => MockEl | null
  getElementById: (id: string) => MockEl | null
}

const BASE = { display: 'block', visibility: 'visible', opacity: '1', pointerEvents: 'auto' }
const ZERO: Rect = { x: 0, y: 0, width: 0, height: 0 }
const png = (w: number, h: number, chunk = 'IHDR', len = 13): Buffer => {
  const b = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0)
  b.writeUInt32BE(len, 8)
  b.write(chunk, 12, 4, 'ascii')
  b.writeUInt32BE(w, 16)
  b.writeUInt32BE(h, 20)
  return b
}

class MockEl {
  nodeType = 1
  localName: string
  tagName: string
  ownerDocument: Doc | null
  parentElement: MockEl | null = null
  childNodes: MockEl[] = []
  isConnected: boolean
  rect: Rect
  style: Record<string, string> = { ...BASE }
  type = ''
  checked = false
  value = ''
  labels: MockEl[] | null = null
  control: MockEl | null = null
  popover: string | null = null
  offsetWidth = 80
  offsetHeight = 26
  clientWidth = 1280
  id = ''
  attrs: Record<string, string> = {}
  #text = ''
  readonly #h: Hooks | null

  constructor(tag: string, rect = ZERO, doc: Doc | null = null, h: Hooks | null = null) {
    ;[this.localName, this.tagName, this.rect] = [tag.toLowerCase(), tag.toUpperCase(), rect]
    ;[this.ownerDocument, this.#h, this.isConnected] = [doc, h, doc !== null]
  }
  get textContent(): string {
    return [this.#text, ...this.childNodes.map((c) => c.textContent)].filter(Boolean).join(' ')
  }
  set textContent(v: string) {
    this.#text = v
  }
  getAttribute = (k: string): string | null => this.attrs[k] ?? null
  setAttribute = (k: string, v: string): void => void (this.attrs[k] = v)
  hasAttribute = (k: string): boolean => k in this.attrs
  getRootNode = (): Doc | null => this.ownerDocument
  getBoundingClientRect = (): Rect => this.rect
  getClientRects = (): Rect[] => [this.rect]
  scrollIntoView = (): void => undefined
  contains = (n: MockEl | null): boolean => !!n && (n === this || this.contains(n.parentElement))
  closest = (s: string): MockEl | null =>
    this.matches(s) ? this : (this.parentElement?.closest(s) ?? null)
  append(...kids: (MockEl | string)[]): this {
    for (const k of kids) {
      if (!(k instanceof MockEl)) continue
      k.parentElement = this
      if (this.#h) {
        if (this.localName === 'html') this.#h.outer = k
        k.isConnected = this.isConnected
        k.childNodes.forEach((s) => (s.isConnected = this.isConnected))
      }
      this.childNodes.push(k)
    }
    return this
  }
  replaceChildren = (...kids: (MockEl | string)[]): void =>
    void ((this.childNodes.length = 0), this.append(...kids))
  attachShadow = ({ mode }: { mode: string }): { append: (...ns: MockEl[]) => void } => {
    if (this.#h) [this.#h.mode, this.#h.kids] = [mode, []]
    return {
      append: (...ns) => {
        for (const n of ns) {
          this.#h?.kids.push(n)
          if (this.#h && n.popover === 'manual') this.#h.host = n
        }
        this.append(...ns)
      },
    }
  }
  matches = (sel: string): boolean =>
    sel === ':popover-open'
      ? this.#h !== null && this === this.#h.host && this.#h.open
      : sel.split(',').some((raw) => {
          const p = raw.trim()
          if (p === 'a[href]') return this.localName === 'a' && 'href' in this.attrs
          return p.startsWith('[role="')
            ? this.attrs['role'] === p.slice(7, -2)
            : p === this.localName
        })
  querySelector = (sel: string): MockEl | null => {
    if (this.#h) throw new Error('MutationObserver must not run querySelector on added nodes')
    return this.childNodes.reduce<MockEl | null>(
      (acc, c) => acc ?? (c.matches(sel) ? c : c.querySelector(sel)),
      null,
    )
  }
  showPopover(): void {
    if (this.#h) [this.#h.open] = [true, this.#h.log.push('show')]
  }
  hidePopover(): void {
    if (this.#h) [this.#h.open] = [false, this.#h.log.push('hide')]
  }
  animate = (): { cancel: () => void } => {
    this.#h?.log.push('anim')
    return { cancel: () => void this.#h?.log.push('cancel') }
  }
}

const hasFns = (v: unknown, fns: string[]): boolean =>
  typeof v === 'object' && v !== null && fns.every((n) => typeof Reflect.get(v, n) === 'function')
const isPage = (v: unknown): v is Pick<PageTools, 'read' | 'locate' | 'toggleState'> =>
  hasFns(v, ['read', 'locate', 'toggleState'])
type SandboxCur = Omit<CursorTools, 'tapCursor' | 'isCursor'> & { isCursor: (n: object) => boolean }
const isCur = (v: unknown): v is SandboxCur =>
  hasFns(v, ['placeCursor', 'moveCursor', 'showCursor', 'isCursor'])

void test('click-screenshot validates PNG IHDR, viewport geometry and click warnings', () => {
  const valid = png(2560, 1520)
  assert.deepEqual(pngDimensions(valid), { width: 2560, height: 1520 })
  for (const b of [valid.subarray(0, 23), Buffer.from('bad'), png(1, 1, 'IDAT')])
    assert.equal(pngDimensions(b), null)
  for (const b of [png(1, 1, 'IHDR', 12), png(0, 1), png(0x8000_0000, 1)])
    assert.equal(pngDimensions(b), null)

  const vp = { width: 1280, height: 760 }
  const scroll = { x: 0, y: 420 }
  const g = (viewport: typeof vp, height: number, fullPage = false) =>
    formatScreenshotGeometry({ viewport, image: { width: 2560, height }, scroll, fullPage })
  assert.match(g(vp, 1520), /^Viewport: 1280x760 CSS px .* \(0\.\.1280, 0\.\.760\)/)
  assert.match(g(vp, 6400, true), /^Full page image: 2560x6400 px; .* 1280x760 CSS px/)
  const z = { width: 0, height: 0 }
  assert.equal(g(z, 760), 'Viewport: 0x0 CSS px (image: 2560x760 px, scroll: 0, 420).')
  const off: ToggleState = { kind: 'radio', checked: false }
  const on: ToggleState = { kind: 'radio', checked: true }
  const f = formatClickResult
  assert.equal(f({ label: 'A', toggle: { before: on, after: on } }), 'Clicked "A"')
  assert.equal(f({ label: 'B', toggle: { before: off, after: null } }), 'Clicked "B"')
})

void test('page-script aims suppressed labels, opacity:0 overlay inputs, and blocks orphan hits', () => {
  type Box = [number, number, number, number]
  let hitAt: (x: number, y: number) => MockEl | null = () => null
  const view = { innerWidth: 1280, innerHeight: 760, frameElement: null }
  const doc: Doc = {
    nodeType: 9,
    defaultView: view,
    documentElement: null,
    elementFromPoint: (x, y) => hitAt(x, y),
    getElementById: () => null,
  }
  const el = (tag: string, [x, y, width, height]: Box, init: Partial<MockEl> = {}) =>
    Object.assign(new MockEl(tag, { x, y, width, height }, doc), init, {
      style: { ...BASE, ...init.style },
    })
  const hide: Record<string, string> = { opacity: '0' }
  const noPtrStyle: Record<string, string> = { opacity: '0', pointerEvents: 'none' }
  const paired = (type: string, box: Box, lBox: Box, textContent: string, noPtr = false) => {
    const lbl = el('label', lBox, { textContent })
    const inp = el('input', box, { type, style: noPtr ? noPtrStyle : hide, labels: [lbl] })
    return { inp, lbl, wrap: el('div', lBox).append(((lbl.control = inp), inp), lbl) }
  }

  // 1. 1x1 pointer-events:none radio + sibling <label for>; 2. Blocking #1: opacity:0 overlay checkbox
  const sdui = paired('radio', [40, 40, 1, 1], [50, 44, 280, 32], 'Connections', true)
  const ov = paired('checkbox', [40, 90, 240, 32], [40, 90, 240, 32], 'Opt in')
  // 3. Wrapping <label> with inner role="button"; 4. Orphan 2x2 pointer-events:none radio; 5. ARIA switch
  const chk = el('input', [40, 140, 0, 0], { type: 'checkbox', style: hide, labels: [] })
  const btn = el('span', [180, 140, 120, 30], { textContent: 'Info', attrs: { role: 'button' } })
  const wrapLbl = el('label', [40, 140, 400, 30], { textContent: 'I agree' }).append(chk, btn)
  wrapLbl.control = chk
  const orphan = el('div', [40, 200, 200, 32], { textContent: 'Dead wrapper' }).append(
    el('input', [44, 204, 2, 2], { type: 'radio', style: noPtrStyle, labels: [] }),
  )
  const swAttrs = { role: 'switch', 'aria-checked': 'false' }
  const sw = el('button', [40, 260, 80, 32], { textContent: 'Alerts', attrs: swAttrs })

  const body = el('div', [0, 0, 1280, 760]).append(sdui.wrap, ov.wrap, wrapLbl, orphan, sw)
  doc.documentElement = body
  const layers = [sdui.lbl, sdui.wrap, ov.inp, btn, wrapLbl, orphan, sw]
  hitAt = (x, y) =>
    layers.find(
      ({ rect: b }) => x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height,
    ) ?? body

  const raw: unknown = runInNewContext(`(${createPageTools.toString()})(cursor, isMfa)`, {
    Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
    document: doc,
    getComputedStyle: (n: MockEl) => n.style,
    matchMedia: () => ({ matches: true }),
    cursor: { isCursor: () => false },
    isMfa: () => false,
  })
  assert.ok(isPage(raw))
  const loc = (ref: number) => {
    const t = raw.locate(ref)
    return t && [t.x, t.y, t.coveredBy, t.toggle?.kind ?? null]
  }
  assert.match(raw.read(), /\[1\] input:radio "Connections"/)
  // refs: [1] radio, [2] ovBox, [3] chk, [4] btn, [5] orphanRadio, [6] sw
  assert.deepEqual(loc(1), [190, 60, null, 'radio'])
  assert.deepEqual(loc(2), [160, 106, null, 'checkbox'])
  assert.deepEqual(loc(3), [60, 155, null, 'checkbox'])
  assert.equal(raw.locate(5)?.coveredBy, 'div "Dead wrapper"')
  assert.equal(raw.toggleState(6)?.checked, false)
  sw.setAttribute('aria-checked', 'true')
  assert.equal(raw.toggleState(6)?.checked, true)
  sw.isConnected = false
  assert.equal(raw.toggleState(6), null)
})

void test('AgentPage click checks toggle state post-settle and screenshot guards full-page clip', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const no = () => false
  const res = <T>(v: T) => Promise.resolve(v)
  const save: Target = {
    x: 50,
    y: 50,
    rect: { left: 10, top: 34, width: 80, height: 32 },
    label: 'Save',
    kind: 'other',
    coveredBy: null,
    toggle: null,
  }
  let target: Target = { ...save, label: 'Opt', toggle: { kind: 'radio', checked: false } }
  let toggleCalls = 0
  const vp = { clientWidth: 1280, clientHeight: 760 }
  let metrics: object = { cssLayoutViewport: vp, cssContentSize: { width: 1280, height: 25_000 } }
  let lastCapture: unknown = null
  let attached = false
  const sendCommand = (m: string, p?: object): Promise<unknown> => {
    if (m === 'Page.getFrameTree')
      return res({ frameTree: { frame: { id: 'm', securityOrigin: 'https://a.test' } } })
    if (m === 'Page.createIsolatedWorld') return res({ executionContextId: 1 })
    if (m === 'Page.getLayoutMetrics') return res(metrics)
    if (m === 'Page.captureScreenshot')
      return res(((lastCapture = p), { data: png(2560, 1520).toString('base64') }))
    const expr = p && 'expression' in p && typeof p.expression === 'string' ? p.expression : ''
    const value = expr.includes('.readFrame(')
      ? {
          text: '[1] input:radio "Opt"\n[2] button "Save"',
          lines: [
            { text: '[1] input:radio "Opt"', refs: [1] },
            { text: '[2] button "Save"', refs: [2] },
          ],
          refCount: 2,
          frames: [],
        }
      : expr.includes('.locate(')
        ? target
        : expr.includes('.toggleState(')
          ? (toggleCalls++, { kind: 'radio', checked: false })
          : expr.includes('.moveCursor(')
            ? 0
            : undefined
    return res({ result: { value } })
  }
  const dbg = {
    on: () => undefined,
    attach: () => void (attached = true),
    isAttached: () => attached,
    sendCommand,
  }
  const contents: AgentWebContents = {
    debugger: dbg,
    loadURL: () => res(undefined),
    isDestroyed: no,
    isLoading: no,
    isLoadingMainFrame: no,
  }
  const meta = { id: 't', name: 'Claude', folder: '~/f', color: '#5aa9ff', client: 'claude-code' }
  const page = new AgentPage(contents, new Agent(meta, () => undefined), no)
  const click = async (ref: number) => {
    const done = { ok: false }
    const isOk = () => done.ok
    const pending = page.do(() => page.click(ref)).finally(() => void (done.ok = true))
    for (let i = 0; !isOk() && i < 50; i++) {
      await new Promise<void>((r) => void setImmediate(r))
      if (!isOk()) t.mock.timers.tick(50)
    }
    return pending
  }

  await page.do(() => page.read())
  assert.match(formatClickResult(await click(1)), /did not change/)
  target = save
  assert.equal(formatClickResult(await click(2)), 'Clicked "Save"')
  assert.equal(toggleCalls, 1)

  const shot = await page.do(() => page.screenshot(true, () => []))
  assert.deepEqual([shot.viewport.width, shot.image?.width], [1280, 2560])
  const clip = { x: 0, y: 0, width: 1280, height: 16_000, scale: 1 }
  assert.deepEqual(lastCapture, { format: 'png', captureBeyondViewport: true, clip })
  metrics = { cssContentSize: { width: 0, height: 0 } }
  await page.do(() => page.screenshot(true, () => []))
  assert.deepEqual(lastCapture, { format: 'png', captureBeyondViewport: true })
})

void test('createCursor isolates manual popover in closed shadow root, re-promotes and rebuilds', () => {
  const hooks: Hooks = {
    open: false,
    outer: null,
    host: null,
    mode: null,
    kids: [],
    log: [],
    onToggle: null,
    onMutate: null,
  }
  const mk = (tag: string) => new MockEl(tag, ZERO, null, hooks)
  const log = (s: string) => hooks.log.push(s)
  const root = mk('html')
  root.isConnected = true
  const raw: unknown = runInNewContext(`(${createCursor.toString()})()`, {
    Element: MockEl,
    MutationObserver: function (cb: (r: object[]) => void) {
      hooks.onMutate = cb
      return { observe: () => log('obs'), disconnect: () => log('disc') }
    },
    DOMMatrix: function () {
      return (log('mat'), { e: 10, f: 20 })
    },
    document: {
      documentElement: root,
      createElement: mk,
      createElementNS: (_ns: string, tag: string) => mk(tag),
      addEventListener: (t: string, fn: (e: object) => void, cap?: boolean) => {
        if (t === 'toggle' && cap) hooks.onToggle = fn
      },
    },
    window: { setTimeout: () => 1 },
    clearTimeout: () => undefined,
    innerWidth: 1280,
    innerHeight: 760,
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => (log('style'), { transform: 'matrix(1, 0, 0, 1, 10, 20)' }),
  })
  assert.ok(isCur(raw))

  const drain = () => hooks.log.splice(0)
  const look = { name: 'Claude', color: '#5aa9ff', step: 'Clicking' }
  raw.placeCursor({ x: 10, y: 20 }, look)
  const { outer, host, onMutate, onToggle } = hooks
  assert.ok(outer && host && onMutate && onToggle)
  assert.deepEqual([hooks.mode, host.popover, host.childNodes.length], ['closed', 'manual', 3])
  const css = hooks.kids.find((c) => c.localName === 'style')?.textContent ?? ''
  assert.match(css, /\[popover\]::backdrop\s*\{[^}]*display:\s*none !important/)
  assert.doesNotMatch(css, /all:\s*initial\s*!important/)
  assert.equal(raw.isCursor(outer) && raw.isCursor(host), true)
  assert.equal(outer.style['transform'], 'translate(10px, 20px)')
  assert.deepEqual(drain(), ['obs', 'show'])

  // Re-promotes unconditionally without light-DOM dialog/popover (covers Shadow DOM modals)
  raw.placeCursor(null, look)
  assert.deepEqual(drain(), ['hide', 'show'])
  raw.moveCursor({ x: 300, y: 200 }, look, true)
  assert.equal(outer.style['transform'], 'translate(300px, 200px)')
  assert.deepEqual(drain(), ['style', 'mat', 'hide', 'show', 'anim', 'anim', 'anim'])
  raw.moveCursor({ x: 400, y: 250 }, look, true)
  assert.equal(outer.style['transform'], 'translate(400px, 250px)')
  assert.deepEqual(drain(), [
    'style',
    'mat',
    'cancel',
    'cancel',
    'cancel',
    'hide',
    'show',
    'anim',
    'anim',
    'anim',
  ])

  // Lightweight MO ignores <div> without querySelector; promotes on <dialog open>; toggle checks newState
  const dlg = mk('dialog')
  dlg.setAttribute('open', '')
  onMutate([{ type: 'childList', target: root, addedNodes: [mk('div')] }])
  assert.deepEqual(drain(), [])
  onMutate([{ type: 'childList', target: root, addedNodes: [dlg] }])
  assert.deepEqual(drain(), ['hide', 'show'])
  const other = mk('div')
  onToggle({ target: host, newState: 'open' })
  onToggle({ target: mk('details'), newState: 'open' })
  onToggle({ target: other, newState: 'closed' })
  onToggle({ target: other })
  assert.deepEqual(drain(), [])
  onToggle({ target: other, newState: 'open' })
  assert.deepEqual(drain(), ['hide', 'show'])

  // showCursor(false) hides; disconnecting while hidden rebuilds cleanly on showCursor(true)
  raw.showCursor(false)
  assert.deepEqual(drain(), ['hide'])
  outer.isConnected = host.isConnected = false
  raw.showCursor(true)
  assert.ok(hooks.outer && hooks.outer !== outer && hooks.host && hooks.host !== host)
  assert.equal(hooks.host.style['transform'], 'translate(400px, 250px)')
  assert.equal(hooks.outer.style['transform'], 'translate(400px, 250px)')
  assert.deepEqual(drain(), ['show'])
})
