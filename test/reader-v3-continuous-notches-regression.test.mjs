/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
import assert from 'node:assert/strict'
import { test, afterEach } from 'node:test'
import { jsx } from 'react/jsx-runtime'
import { Profiler, useSyncExternalStore } from 'react'
import { FakeEvent, setVisibility } from './fixtures/dom.mjs'
import { mount, settle } from './fixtures/mount.mjs'
import { createReaderStore, internals } from './fixtures/reader.mjs'
import { createNativeScroll } from './fixtures/native-scroll.mjs'

// Stage A: native-scrollbar automatic read and directional wheel smoothing.
// FAKE DOM: geometry, scroll offsets and frames are controlled by this file. Nothing here
// measures native Chromium ergonomics, real frame times or real layout cost.
const entry = id => ({ id, title: 'Offline ' + id, status: 'unread', starred: false, feed_title: 'Offline', url: 'https://example.test/' + id, published_at: '2026-10-01T00:00:00Z' })
let ui, store, root, io, frames = new Map(), seq = 0, h = 722, commits = 0, phases = []
const observers = []
const counters = { rect: 0, style: 0, query: 0 }
window.getComputedStyle = element => { counters.style++; return { display: 'block', visibility: 'visible', opacity: '1', ...element.style } }
window.requestAnimationFrame = cb => { const n = ++seq; frames.set(n, cb); return n }
window.cancelAnimationFrame = n => frames.delete(n)
globalThis.ResizeObserver = class { constructor(cb) { this.cb = cb; observers.push(this) } observe() {} disconnect() { this.dead = true } }
const proto = Object.getPrototypeOf(document.createElement('div')), original = proto.getBoundingClientRect, originalQuery = proto.querySelectorAll
proto.getBoundingClientRect = function () {
  counters.rect++
  if (this.hasAttribute('data-list-scroller')) return { top: 0, bottom: h, height: h, left: 0, right: 320, width: 320 }
  if (this.hasAttribute('data-entry-row')) { const top = Number(this.getAttribute('data-row-index')) * 88 - (root?.scrollTop || 0); return { top, bottom: top + 88, height: 88, left: 0, right: 320, width: 320 } }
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
const delay = () => settle(() => new Promise(r => setTimeout(r, 180)))
const ids = () => io.records.filter(x => x.method === 'PUT' && x.path === '/entries/status').flatMap(x => x.body.entry_ids)
const wheel = (deltaY, props = {}) => settle(() => event('wheel', { deltaY, deltaMode: 0, ...props }))
const profile = async (n = 20) => { const out = []; for (let i = 0; i < n; i++) { await tick(); out.push(root.scrollTop) } return out }
const program = async top => { await settle(() => { root.scrollTop = top; event('scroll') }); await ticks(2) }
async function setup({ reduced = false } = {}) {
  h = 722; setVisibility('visible'); io = transport(200)
  if (reduced) window.matchMedia = query => ({ media: query, matches: query.includes('reduce') })
  else delete window.matchMedia
  store = createReaderStore({ rest: io.rest, scope: () => ({ profile: 'A' }), isVisible: () => document.visibilityState === 'visible' })
  await store.init()
  const actions = internals.createReaderActions({ store })
  function Live() { const state = useSyncExternalStore(store.subscribe, store.getState, store.getState); return jsx(internals.ReaderView, { state, actions }) }
  ui = await mount(jsx(Profiler, { id: 'reader', onRender: (id, phase) => { commits++; phases.push(phase + '@' + Math.round(root?.scrollTop || 0)) }, children: jsx(Live, {}) }))
  root = ui.$('[data-list-scroller]'); await ticks(2)
}
afterEach(async () => { if (ui) await ui.unmount(); store?.dispose(); ui = null; root = null; frames.clear(); delete window.matchMedia })


const native = () => createNativeScroll({ root: () => root, maxTop: () => Math.max(0, (store.getState().baseIndex + store.getState().entries.length) * 88 - h) })

// Parent portable regression with controlled geometry: a native smooth scroll per notch is
// retargeted by the next notch six frames later, so the list never rests between them.
test('same-direction continuous mouse notches record actually visible intermediate rows before crossing', async () => {
  await setup()
  const n = native()
  for (let i = 0; i < 8; i++) {
    await n.wheel(120, { wheelDeltaY: -120 })
    await ticks(6)
  }
  await ticks(); await delay()
  assert.equal(root.scrollTop, 960)
  console.log('CONTINUOUS_NOTCH_FINAL_IDS', JSON.stringify(ids()))
  assert.deepEqual(ids(), [10000,9999,9998,9997,9996,9995,9994,9993,9992,9991],
    'continuously visible 9992/9991 missed solely because repeated smooth input never rested')
})

test('one large native smooth leap still refuses rows seen only mid-animation', async () => {
  await setup()
  await native().wheel(2640, { wheelDeltaY: -120 }); await ticks(); await delay()
  assert.deepEqual(ids(), [10000,9999,9998,9997,9996,9995,9994,9993])
})
