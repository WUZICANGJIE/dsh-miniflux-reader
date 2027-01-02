/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
import assert from 'node:assert/strict'
import { test, afterEach, mock } from 'node:test'
import { jsx } from 'react/jsx-runtime'
import { useSyncExternalStore } from 'react'
import { FakeEvent, setVisibility } from './fixtures/dom.mjs'
import { mount, settle } from './fixtures/mount.mjs'
import { internals } from './fixtures/reader.mjs'
import { createNativeScroll } from './fixtures/native-scroll.mjs'

let ui, store, root, frames = new Map(), seq = 0, height = 352, profile = 'A', writes = [], release
window.getComputedStyle = e => ({ display: 'block', visibility: 'visible', opacity: '1', ...e.style })
window.requestAnimationFrame = f => { frames.set(++seq, f); return seq }
window.cancelAnimationFrame = id => frames.delete(id)
globalThis.ResizeObserver = class { observe() {} disconnect() {} }
const proto = Object.getPrototypeOf(document.createElement('div')), original = proto.getBoundingClientRect
proto.getBoundingClientRect = function () {
  if (this.hasAttribute('data-list-scroller')) return { top: 120, bottom: 120 + height, height, width: 320, left: 20, right: 340 }
  if (this.hasAttribute('data-entry-row')) {
    const top = 120 + Number(this.getAttribute('data-row-index')) * 88 - (root?.scrollTop || 0)
    return { top, bottom: top + 88, height: 88, width: 320, left: 20, right: 340 }
  }
  return original.call(this)
}
const entry = id => ({ id, title: 'Synthetic ' + id, status: 'unread', starred: false, url: 'https://example.test/' + id })
const event = (type, p = {}, target = root) => { const e = new FakeEvent(type); Object.assign(e, p); target.dispatchEvent(e); return e }
const tick = () => settle(() => { const all = [...frames.values()]; frames.clear(); all.forEach(f => f(0)) })
const ticks = async (n = 10) => { for (let i = 0; i < n; i++) await tick() }
const delay = (ms = 180) => settle(async () => { mock.timers.tick(ms); for (let i = 0; i < 10; i++) await Promise.resolve() })
const ids = () => writes.filter(w => w.path === '/entries/status').flatMap(w => w.body.entry_ids)

async function setup() {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  height = 352; profile = 'A'; writes = []; setVisibility('visible')
  const rest = async (path, o = {}) => {
    if (o.method === 'PUT') {
      writes.push({ path, body: o.body })
      if (path.endsWith('/starred')) await new Promise(r => { release = r })
      return path === '/entries/status'
        ? { outcome: 'applied', uncertain: false, entries: o.body.entry_ids.map(id => ({ ...entry(id), status: o.body.status })), missing: [] }
        : { outcome: 'applied', entry: { ...entry(9990), starred: true }, uncertain: false }
    }
    if (path === '/status') return { configured: true }
    if (path === '/feeds') return { feeds: [] }
    if (path === '/categories') return { categories: [] }
    return { total: 25, entries: Array.from({ length: 25 }, (_, i) => entry(10000 - i)) }
  }
  store = internals.createReaderStore({ rest, scope: () => ({ profile }), isVisible: () => true })
  await store.init()
  const actions = internals.createReaderActions({ store })
  function Live() { const state = useSyncExternalStore(store.subscribe, store.getState, store.getState); return jsx(internals.ReaderView, { state, actions }) }
  ui = await mount(jsx(Live, {}))
  root = ui.$('[data-list-scroller]')
  await ticks(2)
}
afterEach(async () => { await ui?.unmount(); store?.dispose(); ui = null; frames.clear(); mock.timers.reset() })
const native = () => createNativeScroll({ root: () => root, maxTop: () => 25 * 88 - height })

test('native touch pan plus fling stays uncancelled and reads previously exposed rows', async () => {
  await setup()
  const n = native()
  const start = await n.touchStart(300)
  const move = await n.touchMove(212)
  await ticks(2)
  assert.equal(start.defaultPrevented, false)
  assert.equal(move.defaultPrevented, false)
  await n.touchEnd({ fling: 88 })
  await ticks(20)
  assert.equal(root.scrollTop, 176)
  await delay()
  assert.deepEqual(ids(), [10000, 9999])
})

test('window resize interrupts an in-flight fling and drops unsent candidates', async () => {
  await setup()
  const n = native()
  await n.touchStart(300); await n.touchMove(212); await ticks(2)
  await n.touchEnd({ fling: 88 }); await tick()
  height = 440
  await settle(() => event('resize', {}, window))
  await ticks(20); await delay()
  assert.deepEqual(ids(), [])
})

for (const mode of ['ancestor', 'padding', 'off', 'resize', 'filter', 'scope', 'unmount']) {
  test('deferred automatic request held behind first flight rejects ' + mode, async () => {
    await setup()
    let first
    await settle(() => { first = store.setStarred(9990, true) })
    await native().wheel(88)
    await ticks(); await delay()
    assert.equal(store.getState().pending[10000]?.read, 1)
    assert.deepEqual(ids(), [])
    if (mode === 'ancestor') root.parentElement.style.opacity = '0'
    if (mode === 'padding') root.style.paddingTop = '24px'
    if (mode === 'off') await settle(() => store.setAutoRead('off'))
    if (mode === 'resize') { height = 440; await settle(() => event('resize', {}, window)) }
    if (mode === 'filter') await settle(() => store.setView('all'))
    if (mode === 'scope') { profile = 'B'; await settle(() => store.setScope({ profile })) }
    if (mode === 'unmount') { await ui.unmount(); ui = null }
    await settle(() => { release(); return first })
    await delay()
    assert.deepEqual(ids(), [])
  })
}
