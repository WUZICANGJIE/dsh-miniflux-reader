/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
import assert from 'node:assert/strict'
import { test, afterEach, mock } from 'node:test'
import { jsx } from 'react/jsx-runtime'
import { Profiler, useSyncExternalStore } from 'react'
import { FakeEvent, setVisibility } from './fixtures/dom.mjs'
import { mount, settle } from './fixtures/mount.mjs'
import { createReaderStore, internals } from './fixtures/reader.mjs'
import { createNativeScroll } from './fixtures/native-scroll.mjs'
import { listMotionContract } from './fixtures/list-motion.mjs'

// Stage A: native-scrollbar automatic read, and wheel input left entirely to the browser.
// FAKE DOM: geometry, scroll offsets and frames are controlled by this file. Nothing here
// measures native Chromium ergonomics, real frame times or real layout cost.
const entry = id => ({ id, title: 'Offline ' + id, status: 'unread', starred: false, feed_title: 'Offline', url: 'https://example.test/' + id, published_at: '2026-10-01T00:00:00Z' })
let ui, store, root, io, frames = new Map(), seq = 0, h = 352, commits = 0, phases = []
const observers = []
const counters = { rowRects: 0, style: 0, query: 0 }
window.getComputedStyle = element => { counters.style++; return { display: 'block', visibility: 'visible', opacity: '1', ...element.style } }
window.requestAnimationFrame = cb => { const n = ++seq; frames.set(n, cb); return n }
window.cancelAnimationFrame = n => frames.delete(n)
globalThis.ResizeObserver = class { constructor(cb) { this.cb = cb; observers.push(this) } observe() {} disconnect() { this.dead = true } }
const proto = Object.getPrototypeOf(document.createElement('div')), original = proto.getBoundingClientRect, originalQuery = proto.querySelectorAll
proto.getBoundingClientRect = function () {
  if (this.hasAttribute('data-list-scroller')) return { top: 0, bottom: h, height: h, left: 0, right: 320, width: 320 }
  if (this.hasAttribute('data-entry-row')) {
    counters.rowRects++
    const top = Number(this.getAttribute('data-row-index')) * 88 - (root?.scrollTop || 0)
    return { top, bottom: top + 88, height: 88, left: 0, right: 320, width: 320 }
  }
  return original.call(this)
}
proto.querySelectorAll = function (selector) { counters.query++; return originalQuery.call(this, selector) }
function transport(n) {
  const records = [], server = new Map(Array.from({ length: n }, (_, i) => [10000 - i, entry(10000 - i)]))
  const rest = async (path, opts = {}) => {
    records.push({ path, method: opts.method || 'GET', body: opts.body })
    if (opts.method === 'PUT') {
      for (const id of opts.body.entry_ids) if (server.has(id)) server.get(id).status = opts.body.status
      return { outcome: 'applied', uncertain: false, missing: [], entries: opts.body.entry_ids.map(id => ({ id, status: opts.body.status, starred: false })) }
    }
    if (path === '/status') return { configured: true }
    if (path === '/feeds') return { feeds: [] }
    if (path === '/categories') return { categories: [] }
    if (path.startsWith('/entries?')) {
      const q = new URLSearchParams(path.split('?')[1])
      const rows = [...server.values()].filter(e => (q.get('view') !== 'unread' || e.status === 'unread') && (!q.has('before_entry_id') || e.id < Number(q.get('before_entry_id'))))
      return { entries: rows.slice(0, Number(q.get('limit'))).map(e => ({ ...e })), total: rows.length }
    }
    return { ...entry(Number(path.split('/')[2])), content: '<p>Offline body</p>' }
  }
  return { rest, records, server }
}
const event = (type, props = {}, target = root) => { const e = new FakeEvent(type); Object.assign(e, props); target.dispatchEvent(e); return e }
const tick = () => settle(() => { const batch = [...frames.values()]; frames.clear(); for (const cb of batch) cb(0) })
const ticks = async (n = 20) => { for (let i = 0; i < n; i++) await tick() }
const delay = (ms = 180) => settle(async () => { mock.timers.tick(ms); for (let i = 0; i < 10; i++) await Promise.resolve() })
const ids = () => io.records.filter(x => x.method === 'PUT' && x.path === '/entries/status').flatMap(x => x.body.entry_ids)
const wheel = (deltaY, props = {}) => settle(() => event('wheel', { deltaY, deltaMode: 0, ...props }))
const profile = async (n = 20) => { const out = []; for (let i = 0; i < n; i++) { await tick(); out.push(root.scrollTop) } return out }
const program = async top => { await settle(() => { root.scrollTop = top; event('scroll') }); await ticks(2) }
async function setup({ reduced = false, height = 352 } = {}) {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  h = height; setVisibility('visible'); io = transport(200)
  if (reduced) window.matchMedia = query => ({ media: query, matches: query.includes('reduce') })
  else delete window.matchMedia
  store = createReaderStore({ rest: io.rest, scope: () => ({ profile: 'A' }), isVisible: () => document.visibilityState === 'visible' })
  await store.init()
  const actions = internals.createReaderActions({ store })
  function Live() { const state = useSyncExternalStore(store.subscribe, store.getState, store.getState); return jsx(internals.ReaderView, { state, actions }) }
  const remount = async () => {
    if (ui) await ui.unmount()
    ui = await mount(jsx(Profiler, { id: 'reader', onRender: (id, phase) => { commits++; phases.push(phase + '@' + Math.round(root?.scrollTop || 0)) }, children: jsx(Live, {}) }))
    root = ui.$('[data-list-scroller]'); await ticks(2)
    return root
  }
  await remount()
  return { root, store, native: native(), ticks, delay, program, remount,
    writes: () => io.records.filter(x => x.method === 'PUT').map(x => x.body) }
}
listMotionContract(setup)
afterEach(async () => { if (ui) await ui.unmount(); store?.dispose(); ui = null; root = null; frames.clear(); delete window.matchMedia; mock.timers.reset() })

// ---------------------------------------------------------------- wheel
// The list scrolls like the sidebar and the article: the browser owns wheel motion in both
// directions (its smooth scrolling, acceleration and OS settings). The reader only observes, and
// a downward native scroll counts for auto-read only within what trusted wheel input explains.
const native = () => createNativeScroll({ root: () => root, maxTop: () => Math.max(0, (store.getState().baseIndex + store.getState().entries.length) * 88 - h) })

test('wheel in either direction is never cancelled and never animated by the reader', async () => {
  await setup()
  for (const [deltaY, props] of [[264, {}], [-264, {}], [120, { wheelDeltaY: -120 }], [30, {}], [1, { deltaMode: 1 }]]) {
    const e = await wheel(deltaY, props)
    assert.equal(e.defaultPrevented, false, 'wheel ' + deltaY + ' was cancelled')
  }
  await ticks()
  assert.equal(root.scrollTop, 0, 'the reader moved the list itself')
  assert.equal(frames.size, 0, 'idle list left animation frames behind')
})

test('native smooth scroll reads exposed rows only once they actually pass', async () => {
  await setup()
  const n = native()
  await n.wheel(176); await tick()
  assert.ok(root.scrollTop > 0 && root.scrollTop < 88, 'first native frame should not cross yet')
  await delay()
  assert.deepEqual(ids(), [], 'row read before it passed the viewport top')
  await ticks(); await delay()
  assert.equal(root.scrollTop, 176)
  assert.deepEqual(ids(), [10000, 9999])
})

test('rows that only flash past during one native smooth leap are not exposure; the resting view is', async () => {
  await setup()
  const n = native()
  await n.wheel(1320); await ticks(); await delay()
  assert.deepEqual(ids(), [10000, 9999, 9998, 9997], 'mid-animation rows counted as seen')
  await n.wheel(88); await ticks(); await delay()
  assert.deepEqual(ids(), [10000, 9999, 9998, 9997, 9985], 'row exposed at rest did not read on its crossing')
})

test('a retargeted burst of notches explains their combined distance and no more', async () => {
  await setup()
  const n = native()
  await n.wheel(100); await n.wheel(100); await n.wheel(100)
  await tick(); await tick()
  await n.wheel(100)
  await ticks(); await delay()
  assert.equal(root.scrollTop, 400)
  assert.deepEqual(ids(), [10000, 9999, 9998, 9997])
  await program(880); await delay()
  assert.deepEqual(ids(), [10000, 9999, 9998, 9997], 'motion beyond the notches was read')
})

for (const offset of [7, 8, 9, 10, 11, 12]) test('a notch arriving ' + offset + ' frames after the previous one, around its rest, still explains its own motion', async () => {
  await setup()
  const n = native()
  await n.wheel(88)
  await ticks(offset)
  await n.wheel(88)
  await ticks(); await delay()
  assert.equal(root.scrollTop, 176)
  assert.deepEqual(ids(), [10000, 9999])
})

test('touchpad pixel deltas explain each native step', async () => {
  await setup()
  const n = native()
  for (const delta of [30, 25, 40]) { await n.wheel(delta, {}, { smooth: false }); await tick() }
  await ticks(); await delay()
  assert.equal(root.scrollTop, 95)
  assert.deepEqual(ids(), [10000])
})

test('line-mode notches explain their line distance', async () => {
  await setup()
  const n = native()
  await n.wheel(1, { deltaMode: 1 }); await ticks(); await delay()
  assert.equal(root.scrollTop, 40)
  assert.deepEqual(ids(), [])
  await n.wheel(2, { deltaMode: 1 }); await ticks(); await delay()
  assert.equal(root.scrollTop, 120)
  assert.deepEqual(ids(), [10000])
})

test('reversal ends the downward explanation', async () => {
  await setup()
  const n = native()
  await n.wheel(264); await tick(); await tick()
  await n.wheel(-88); await ticks()
  await program(352); await delay()
  assert.deepEqual(ids(), [], 'an upward notch left the downward allowance usable')
})

test('first notch after a resize reset only re-establishes the baseline', async () => {
  await setup()
  h = 440; await settle(() => observers.filter(o => !o.dead).forEach(o => o.cb()))
  const n = native()
  await n.wheel(176); await ticks(); await delay()
  assert.equal(root.scrollTop, 176)
  assert.deepEqual(ids(), [])
  await n.wheel(88); await ticks(); await delay()
  assert.deepEqual(ids(), [9998], 'the next genuine notch crosses normally')
})

test('programmatic jump during a native smooth scroll explains nothing beyond the wheel', async () => {
  await setup()
  await native().wheel(352); await tick(); await tick()
  await settle(() => { root.scrollTop = 1000; event('scroll') })
  await ticks(); await delay()
  assert.equal(root.scrollTop, 1000, 'the native animation fought the programmatic jump')
  assert.deepEqual(ids(), [])
})

test('the wheel explanation expires: a later programmatic move is unknown motion', async () => {
  await setup()
  await wheel(176) // trusted, but the browser scrolled nothing (e.g. it chained elsewhere)
  await delay(650)
  await program(176); await delay()
  assert.deepEqual(ids(), [])
})

test('boundary and modifier wheel remain native', async () => {
  await setup()
  const top = await wheel(-120)
  assert.equal(top.defaultPrevented, false, 'upward wheel at top cannot chain')
  const shifted = await wheel(120, { shiftKey: true })
  assert.equal(shifted.defaultPrevented, false)
  await ticks(); assert.equal(root.scrollTop, 0)
})

// ---------------------------------------------------------------- native scrollbar
// The scroller is 320px wide with a 300px client width: x>=300 is the native scrollbar gutter.
// Pointer events carry the real pointer movement. The fake DOM has no scrollbar widget, so the
// widget's resulting offset is emulated by assigning scrollTop and dispatching scroll.
const POINTER = { pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0 }
const press = (clientY, props = {}) => settle(() => { root.clientWidth = 300; root.offsetWidth = 320; event('pointerdown', { ...POINTER, clientX: 310, clientY, buttons: 1, ...props }) })
const pointerMove = (clientY, props = {}) => settle(() => event('pointermove', { ...POINTER, clientX: 310, clientY, buttons: 1, ...props }, document))
const release = (clientY, props = {}) => settle(() => event('pointerup', { ...POINTER, clientX: 310, clientY, buttons: 0, ...props }, document))
const widget = async top => { await settle(() => { root.scrollTop = top; event('scroll') }); await tick() }

test('native scrollbar drag with pointer moves reads previously exposed passed rows on release', async () => {
  await setup()
  await press(40); await pointerMove(48); await widget(90); await pointerMove(57); await widget(176)
  await delay()
  assert.deepEqual(ids(), [], 'drag committed before release')
  await release(57); await delay()
  assert.deepEqual(ids(), [10000, 9999])
})

test('native scrollbar drag without intermediate moves (release displacement only) succeeds', async () => {
  await setup()
  await press(40); await widget(90); await widget(176)
  await release(57); await delay()
  assert.deepEqual(ids(), [10000, 9999])
})

test('stationary scrollbar press with scroll then release in place grants nothing', async () => {
  await setup()
  await press(40); await widget(176); await release(40); await delay()
  assert.deepEqual(ids(), [])
  assert.equal(root.scrollTop, 176)
})

test('content-area press-drag is not scrollbar evidence', async () => {
  await setup()
  await press(40, { clientX: 100 }); await widget(176); await release(80); await delay()
  assert.deepEqual(ids(), [])
})

test('upward scrollbar drag grants nothing', async () => {
  await setup()
  await program(440)
  await press(200); await widget(264); await release(170); await delay()
  assert.deepEqual(ids(), [])
})

test('scroll far beyond the pointer displacement is refused', async () => {
  await setup()
  await press(40); await widget(1500); await release(45); await delay()
  assert.deepEqual(ids(), [])
})

test('one-sample far drag marks only rows exposed before, never jumped-over rows', async () => {
  await setup()
  await press(40); await widget(1408); await release(200); await delay()
  assert.deepEqual(ids().sort((a, b) => b - a), [10000, 9999, 9998, 9997])
})

for (const cancel of ['pointercancel', 'buttonsless-move', 'resize', 'off', 'untrusted-up', 'touch-up', 'hide']) test('scrollbar gesture cancelled by ' + cancel + ' grants nothing', async () => {
  await setup()
  await press(40); await widget(176)
  if (cancel === 'pointercancel') await settle(() => event('pointercancel', { ...POINTER }, document))
  if (cancel === 'buttonsless-move') await pointerMove(50, { buttons: 0 })
  if (cancel === 'resize') { h = 440; await settle(() => observers.filter(o => !o.dead).forEach(o => o.cb())); await tick() }
  if (cancel === 'off') await settle(() => store.setAutoRead('off'))
  if (cancel === 'hide') setVisibility('hidden')
  if (cancel === 'untrusted-up') await release(57, { isTrusted: false })
  else if (cancel === 'touch-up') await release(57, { pointerType: 'touch', pointerId: 2 })
  else await release(57)
  await delay()
  assert.deepEqual(ids(), [])
})

test('foreign pointer release is ignored; the owning release still commits', async () => {
  await setup()
  await press(40); await widget(176)
  await release(90, { pointerId: 7 }); await delay()
  assert.deepEqual(ids(), [])
  await release(57); await delay()
  assert.deepEqual(ids(), [10000, 9999])
})

test('scroll after release is unknown motion again', async () => {
  await setup()
  await press(40); await widget(176); await release(57); await delay()
  assert.deepEqual(ids(), [10000, 9999])
  await widget(352); await tick(); await delay()
  assert.deepEqual(ids(), [10000, 9999])
})

test('gesture listeners are local and removed on release and unmount', async () => {
  await setup()
  const base = window._listeners.length
  const gesture = () => window._listeners.filter(l => l.type.startsWith('pointer')).length
  await press(40)
  assert.ok(window._listeners.length > base && gesture() === 3)
  await release(40)
  assert.equal(window._listeners.length, base)
  await press(40)
  assert.equal(gesture(), 3)
  await ui.unmount(); ui = null
  assert.equal(gesture(), 0, 'unmount leaked gesture listeners')
})

test('same-direction continuous mouse notches record actually visible intermediate rows before crossing', async () => {
  await setup({ height: 722 })
  const n = native()
  for (let i = 0; i < 8; i++) {
    await n.wheel(120, { wheelDeltaY: -120 })
    await ticks(6)
  }
  await ticks(); await delay()
  assert.equal(root.scrollTop, 960)
  assert.deepEqual(ids(), [10000, 9999, 9998, 9997, 9996, 9995, 9994, 9993, 9992, 9991],
    'continuously visible 9992/9991 missed solely because repeated smooth input never rested')
})

test('zero-movement touch lifecycle stays uncancelled for native tap activation', async () => {
  await setup()
  const start = event('touchstart', { touches: [{ clientY: 300 }] })
  const end = event('touchend', { touches: [] })
  await ticks(); await delay()
  assert.equal(start.defaultPrevented, false)
  assert.equal(end.defaultPrevented, false)
  assert.equal(root.scrollTop, 0)
  assert.deepEqual(ids(), [])
  await program(88); await delay()
  assert.deepEqual(ids(), [])
})

test('per-frame work during a native smooth 264px wheel scroll stays within scan and commit budgets', async () => {
  await setup()
  // Auto-read off isolates the scroll path from the store's own visibility probes.
  await settle(() => store.setAutoRead('off')); await ticks(4)
  let scrollerRects = 0
  const own = root.getBoundingClientRect.bind(root)
  root.getBoundingClientRect = () => { scrollerRects++; return own() }
  await native().wheel(264)
  Object.assign(counters, { rowRects: 0, style: 0, query: 0 }); commits = 0; scrollerRects = 0
  let n = 0
  while (root.scrollTop !== 264 && n < 30) { await tick(); n++ }
  await ticks(3)
  assert.ok(commits <= 4, 'React committed ' + commits + ' times for ' + n + ' frames')
  assert.ok(scrollerRects <= n + commits + 1, 'scroller rect reads ' + scrollerRects + ' for ' + n + ' frames')
  assert.equal(counters.rowRects, 0, 'Auto-read off still measured individual rows')
  assert.ok(counters.query <= n + commits + 1, 'row scans ' + counters.query)
})
