/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
import assert from 'node:assert/strict'
import { test, afterEach, mock } from 'node:test'
import { jsx } from 'react/jsx-runtime'
import { useSyncExternalStore } from 'react'
import { FakeEvent, setVisibility } from './fixtures/dom.mjs'
import { mount, settle } from './fixtures/mount.mjs'
import { createReaderStore, internals } from './fixtures/reader.mjs'
import { createLibrary, writeCalls } from './fixtures/library.mjs'
import { createNativeScroll } from './fixtures/native-scroll.mjs'

let mounted, store, library, root
let frames = new Map(), frameId = 0
const proto = Object.getPrototypeOf(document.createElement('div'))
const originalRect = proto.getBoundingClientRect
let height = 352, hidden = false, narrowMode = false
proto.getBoundingClientRect = function () {
  if (this.hasAttribute('data-list-scroller')) return { top: 0, bottom: hidden ? 0 : height, height: hidden ? 0 : height, width: 320, left: 0, right: 320 }
  if (this.hasAttribute('data-entry-row')) {
    const index = Number(this.getAttribute('data-row-index')) || (10000 - Number(this.getAttribute('data-entry-row')))
    const top = index * 88 - (root?.scrollTop || 0)
    return { top, bottom: top + 88, height: 88, width: 320, left: 0, right: 320 }
  }
  return originalRect.call(this)
}
window.requestAnimationFrame = fn => { const id = ++frameId; frames.set(id, fn); return id }
window.cancelAnimationFrame = id => frames.delete(id)
const resizers = []
globalThis.ResizeObserver = class {
  constructor(fn) { this.fn = fn; resizers.push(this) }
  observe() {} disconnect() { this.dead = true }
}
// Frame timestamps advance like a 60Hz display (smooth wheel easing is time-based).
let clock = 0
const frame = () => settle(() => { const batch = [...frames.values()]; frames.clear(); clock += 1000 / 60; batch.forEach(fn => fn(clock)) })
const waitBatch = (ms = 180) => settle(async () => { mock.timers.tick(ms); for (let i = 0; i < 10; i++) await Promise.resolve() })
const statusWrites = () => writeCalls(library.fixture).filter(c => c.bare === '/entries/status')
const event = (type, props = {}) => { const e = new FakeEvent(type); Object.assign(e, props); root.dispatchEvent(e); return e }
// The browser scrolls the list natively; native-scroll.mjs plays its part after real input.
const native = createNativeScroll({ root: () => root, maxTop: () => Math.max(0, (store.getState().baseIndex + store.getState().entries.length) * 88 - height) })
const idle = async () => { for (let i = 0; frames.size && i < 30; i++) await frame() }
async function scroll(top, intent = true) {
  // A trusted wheel notch and the native smooth scroll it starts; explicit assignments model
  // only programmatic I/O.
  if (intent) await native.wheel(top - root.scrollTop)
  else await settle(() => { root.scrollTop = top; event('scroll') })
  await frame()
  if (intent) await idle()
}
async function setup(count = 60) {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  height = 352; hidden = false; narrowMode = false; setVisibility('visible')
  library = createLibrary({ count, newest: 10000 })
  store = createReaderStore({ rest: library.rest, scope: () => ({ profile: 'default' }), isVisible: () => document.visibilityState === 'visible' })
  await store.init()
  const actions = internals.createReaderActions({ store })
  function Live() { const state = useSyncExternalStore(store.subscribe, store.getState, store.getState); return jsx(internals.ReaderView, { state, actions, narrow: narrowMode }) }
  mounted = await mount(jsx(Live, {})); root = mounted.$('[data-list-scroller]')
  await frame()
}
afterEach(async () => { if (mounted) await mounted.unmount(); mounted = null; store?.dispose(); frames.clear(); root = null; mock.timers.reset() })

test('actual viewport exposure then genuine downward top crossing marks read, but programmatic scroll and unseen leaps do not', async () => {
  await setup()
  assert.equal(store.getState().autoRead, 'scroll')
  assert.ok(mounted.$('[data-load-more]'))
  assert.equal(mounted.$('[data-page-next]'), null)
  await scroll(88)
  await waitBatch()
  assert.deepEqual(statusWrites().map(c => c.opts.body), [{ entry_ids: [10000], status: 'read' }])
  assert.ok(mounted.$('[data-entry-row="10000"]'), 'read row must remain in stream')
  await scroll(176, false); await waitBatch()
  assert.equal(statusWrites().length, 1, 'trusted programmatic scroll is not a gesture')
  await scroll(1500); await waitBatch()
  assert.ok(statusWrites().flatMap(c => c.opts.body.entry_ids).every(id => id >= 9995), 'leap marked unseen rows')
})

test('resize then scroll resets baseline without retroactive reads, with a later genuine crossing control', async () => {
  await setup()
  await settle(() => { root.scrollTop = 88; height = 440; resizers.filter(r => !r.dead).forEach(r => r.fn()) })
  await scroll(176); await waitBatch()
  assert.equal(statusWrites().length, 0)
  await scroll(264); await waitBatch()
  assert.deepEqual(statusWrites()[0].opts.body.entry_ids, [9998])
})

test('hide/show then scroll cannot retroactively mark; background and list-hidden drop delayed candidates', async () => {
  await setup()
  await scroll(88)
  await settle(() => setVisibility('hidden'))
  await waitBatch(); assert.equal(statusWrites().length, 0)
  await settle(() => { root.scrollTop = 176; setVisibility('visible') })
  await scroll(264); await waitBatch()
  assert.equal(statusWrites().length, 0)
  await scroll(352); await waitBatch()
  assert.deepEqual(statusWrites()[0].opts.body.entry_ids, [9997])
  await scroll(440)
  await settle(() => { hidden = true; resizers.filter(r => !r.dead).forEach(r => r.fn()) })
  await frame(); await waitBatch()
  assert.equal(statusWrites().length, 1)
  await settle(() => { hidden = false; root.scrollTop = 528; resizers.filter(r => !r.dead).forEach(r => r.fn()) })
  await scroll(616); await waitBatch()
  assert.equal(statusWrites().length, 1)
})

test('no-op/upward/untrusted scroll, Off, filter, refresh and cleanup never flush candidates', async () => {
  await setup()
  await scroll(0); await scroll(40); await scroll(0)
  await settle(() => { event('wheel', { deltaY: 88, isTrusted: false }); root.scrollTop = 88; event('scroll') })
  await frame(); await waitBatch(); assert.equal(statusWrites().length, 0)
  for (const mode of ['off', 'filter', 'refresh', 'unmount']) {
    await settle(() => store.refresh()); root = mounted.$('[data-list-scroller]'); await frame()
    await scroll(88)
    if (mode === 'off') await settle(() => store.setAutoRead('off'))
    if (mode === 'filter') await settle(() => store.selectFeed(42))
    if (mode === 'refresh') await settle(() => store.refresh())
    if (mode === 'unmount') { await mounted.unmount(); mounted = null }
    await waitBatch(); assert.equal(statusWrites().length, 0, mode)
    if (mode === 'off') await settle(() => store.setAutoRead('scroll'))
  }
})

// Manual scrollTop is not a native scrollbar drag: preserve key/touch positive controls,
// but native/unknown scroll is deliberately not an autoRead authorization source.
test('keyboard/touch succeed; stationary scrollbar program jump cannot authorize', async () => {
  await setup()
  const key = await native.key('ArrowDown'); await idle(); await waitBatch()
  assert.equal(key.defaultPrevented, false, 'the reader took over native key scrolling')
  assert.equal(root.scrollTop, 40)
  await native.touchStart(200); await native.touchMove(24); await frame(); await native.touchEnd(); await idle(); await waitBatch()
  assert.equal(root.scrollTop, 216)
  await settle(() => { root.offsetWidth = 320; root.clientWidth = 300; event('pointerdown', { clientX: 319 }); root.scrollTop = 264; event('scroll') }); await frame(); await waitBatch()
  assert.equal(root.scrollTop, 264)
  assert.deepEqual(statusWrites().flatMap(c => c.opts.body.entry_ids), [10000, 9999])
})

test('many mounted pages keep retained rows, DOM, seen IDs bounded; pruning/unmount never mark and boundary reload is reachable', async () => {
  await setup(2000)
  await settle(() => store.setAutoRead('off'))
  for (let i = 0; i < 60; i++) {
    const end = store.getState().baseIndex + store.getState().entries.length
    await scroll(Math.max(0, (end - 5) * 88), false)
    await frame()
    assert.ok(store.getState().entries.length <= 500)
    assert.ok(mounted.$$('[data-entry-row]').length <= 12)
    assert.ok(store.getScrollBounds().seen <= 500)
  }
  assert.ok(store.getState().baseIndex > 0)
  assert.ok(mounted.$('[data-history-boundary]'))
  assert.ok(mounted.$('[data-reload-newest]'))
  assert.ok(Number.parseFloat(mounted.$('[data-top-spacer]').style.height) > 0)
  assert.equal(statusWrites().length, 0)

  // Start in the spacer, stop half a pixel short, then reach the first retained row's bottom.
  const { baseIndex, entries } = store.getState()
  const rowHeight = internals.ROW_HEIGHT
  await scroll((baseIndex - 1) * rowHeight, false)
  await settle(() => store.setAutoRead('scroll'))
  await idle()
  await native.wheel(2 * rowHeight - 0.5, {}, { smooth: false }); await idle()
  assert.equal(store.getScrollBounds().candidates, 0)
  await native.wheel(0.5, {}, { smooth: false }); await idle(); await waitBatch()
  assert.deepEqual(statusWrites().flatMap(call => call.opts.body.entry_ids), [entries[0].id])

  await settle(() => mounted.$('[data-reload-newest]').click()); root = mounted.$('[data-list-scroller]'); await frame()
  assert.equal(store.getState().baseIndex, 0)
  assert.equal(root.scrollTop, 0)
})

test('narrow detail hides/unmounts list and drops delayed reads; reappearance starts a fresh baseline', async () => {
  await setup()
  await scroll(88)
  await settle(() => { narrowMode = true; return store.openEntry(10000) })
  assert.equal(mounted.$('[data-list-scroller]'), null)
  await waitBatch(); assert.equal(statusWrites().length, 0)
  await settle(() => store.closeArticle()); root = mounted.$('[data-list-scroller]')
  await scroll(88); await waitBatch(); assert.equal(statusWrites().length, 0)
  await scroll(176); await waitBatch()
  assert.deepEqual(statusWrites()[0].opts.body.entry_ids, [9999])
})

test('narrow article round trip resumes the list where it was, without a read', async () => {
  await setup()
  await scroll(440, false); await waitBatch()
  await settle(() => { narrowMode = true; return store.openEntry(9990) })
  assert.equal(mounted.$('[data-list-scroller]'), null)
  await settle(() => store.closeArticle()); root = mounted.$('[data-list-scroller]')
  await frame(); await frame(); await waitBatch()
  assert.equal(root.scrollTop, 440, 'the list restarted from the top after reading')
  assert.equal(statusWrites().length, 0, 'restoring the position marked rows read')
  await scroll(528); await waitBatch()
  assert.deepEqual(statusWrites().flatMap(c => c.opts.body.entry_ids), [9995], 'the next genuine scroll still reads')
  await settle(() => store.setView('all')); root = mounted.$('[data-list-scroller]'); await frame()
  assert.equal(root.scrollTop, 0, 'another query starts at the top')
})

test('less than 60% actual row area is not seen even with a genuine crossing', async () => {
  await setup()
  root.getBoundingClientRect = () => ({ top: 0, bottom: 352, height: 352, left: 0, right: 160, width: 160 })
  await settle(() => resizers.filter(r => !r.dead).forEach(r => r.fn()))
  await frame()
  await scroll(88); await waitBatch()
  assert.equal(statusWrites().length, 0)
})

test('rAF coalesces multiple real wheel intents without refusing a valid combined scroll', async () => {
  await setup()
  await native.wheel(88); await native.wheel(88)
  await idle()
  await waitBatch()
  assert.deepEqual(statusWrites().flatMap(c => c.opts.body.entry_ids), [10000, 9999])
})

test('native PageDown: the first small frame does not cross, later frames read exposed rows', async () => {
  await setup()
  const keyEvent = await native.key('PageDown')
  assert.equal(keyEvent.defaultPrevented, false, 'the reader took over native key scrolling')
  await frame()
  assert.ok(root.scrollTop > 0 && root.scrollTop < 88, 'first smooth frame should not cross')
  assert.equal(statusWrites().length, 0)
  await idle(); await waitBatch()
  assert.equal(root.scrollTop, 308)
  assert.deepEqual(statusWrites().flatMap(c => c.opts.body.entry_ids), [10000, 9999, 9998])
})

// A key explains at most one viewport of native motion for a short time. A programmatic jump
// past that, or after it expired, is unknown motion: usable, never a read.
for (const phase of ['before-first-frame', 'during-animation', 'after-animation']) {
  test(`programmatic scroll beyond a genuine PageDown is not read: ${phase}`, async () => {
    await setup()
    await native.key('PageDown')
    if (phase === 'during-animation') await frame()
    if (phase === 'after-animation') await idle()
    await scroll(1000, false)
    await idle(); await waitBatch()
    assert.equal(root.scrollTop, 1000, 'the native animation must not fight the programmatic position')
    assert.deepEqual(statusWrites().flatMap(c => c.opts.body.entry_ids), phase === 'after-animation' ? [10000, 9999, 9998] : [])
  })
}

test('a scroll-key explanation expires: a later programmatic move is read-only', async () => {
  await setup()
  await settle(() => event('keydown', { key: 'PageDown' })) // trusted, but nothing scrolled natively
  await waitBatch(650)
  await scroll(176, false); await waitBatch()
  assert.deepEqual(statusWrites(), [])
})

test('programmatic follow-up beyond the remaining wheel distance remains read-only', async () => {
  await setup()
  await settle(() => { event('wheel', { deltaY: 352 }); root.scrollTop = 18; event('scroll') })
  await frame()
  await scroll(1000, false); await waitBatch()
  assert.deepEqual(statusWrites(), [])
})

for (const interruption of ['resize', 'hidden', 'off', 'filter', 'scope', 'unmount']) {
  test(`native keyboard scroll drops unsent reads on ${interruption}`, async () => {
    await setup()
    await native.key('PageDown')
    await frame() // First tiny native frame has exposure, no crossing.
    if (interruption === 'resize') await settle(() => { height = 440; resizers.filter(r => !r.dead).forEach(r => r.fn()) })
    if (interruption === 'hidden') await settle(() => setVisibility('hidden'))
    if (interruption === 'off') await settle(() => store.setAutoRead('off'))
    if (interruption === 'filter') await settle(() => store.setView('all'))
    if (interruption === 'scope') await settle(() => store.setScope({ profile: 'family' }))
    if (interruption === 'unmount') { await mounted.unmount(); mounted = null }
    for (let i = 0; i < 8; i++) await frame()
    await waitBatch(); assert.deepEqual(statusWrites(), [])
  })
}

test('dispatch checks actual list geometry even before resize/visibility observers deliver', async () => {
  await setup()
  await scroll(88)
  hidden = true
  await waitBatch()
  assert.equal(statusWrites().length, 0, 'hidden list dispatched a delayed batch')
})

test('resize to huge viewport still obeys hard DOM cap', async () => {
  await setup(2000)
  for (let i = 0; i < 10; i++) await settle(() => store.loadMore())
  height = 20000
  await settle(() => resizers.filter(r => !r.dead).forEach(r => r.fn()))
  await frame()
  assert.ok(mounted.$$('[data-entry-row]').length <= 64)
})

