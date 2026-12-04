/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
/** Mounted, offline loading UX regressions; real React, synthetic SDK/transport only. */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { createElement as h, StrictMode, useSyncExternalStore } from 'react'
import { mount, settle } from './fixtures/mount.mjs'
import { composerCalls, resetFixture } from './fixtures/reader.mjs'
import { internals } from './fixtures/reader.mjs'
import * as data from './fixtures/data.mjs'
import { createLibrary, writeCalls } from './fixtures/library.mjs'
import { deferred } from './fixtures/rest.mjs'

let mounted, clock, store
// Deterministic browser timers, with an inspectable live queue (including StrictMode cleanup).
// Only time is faked; React mounts/effects and the reader store remain real.
beforeEach(t => {
  resetFixture()
  let now = 0, next = 0
  const pending = new Map()
  t.mock.method(globalThis, 'setTimeout', (fn, ms = 0) => {
    const id = ++next
    pending.set(id, { fn, at: now + ms })
    return id
  })
  t.mock.method(globalThis, 'clearTimeout', id => pending.delete(id))
  clock = {
    pending,
    async advance(ms) {
      const end = now + ms
      await settle(() => {
        for (;;) {
          const item = [...pending].sort((a, b) => a[1].at - b[1].at)[0]
          if (!item || item[1].at > end) break
          const [id, timer] = item
          now = timer.at
          pending.delete(id)
          timer.fn()
        }
        now = end
      })
    }
  }
})
afterEach(async () => {
  if (mounted) await mounted.unmount()
  mounted = null
  store?.dispose()
  store = null
})
const actions = { refresh() {}, closeArticle() {}, setView() {}, selectFeed() {}, selectCategory() {}, clearScope() {} }
const loading = () => ({
  status: 'loading', entries: [], categories: [], feeds: [], configured: true,
  view: 'unread', selectedId: 101, article: null, articleStatus: 'loading',
  scopeGeneration: 0, queryGeneration: 1, articleGeneration: 1
})
const view = (state, extra = {}) => h(StrictMode, null, h(internals.ReaderView, { state, actions, ...extra }))

test('mounted initial list and article loading never flash SDK Skeleton blocks', async () => {
  mounted = await mount(view(loading()))
  assert.equal(mounted.$$('[data-sdk="Skeleton"]').length, 0, 'immediate blue Skeleton flash')
  for (const name of ['list', 'article']) {
    const region = mounted.$(`[data-region="${name}"]`)
    assert.doesNotMatch(region.textContent, /Loading…/)
    assert.ok(region.querySelector('[aria-busy="true"]'), 'pending content exposes busy semantics')
    assert.equal(region.querySelector('[data-entry-id]'), null)
    assert.equal(region.querySelector('[data-article-toolbar]'), null)
  }
  assert.ok(mounted.$('[aria-label="Refresh"]') && !mounted.$('[aria-label="Refresh"]').disabled)
})

test('slow list and article requests show only a muted live status after 200ms', async () => {
  mounted = await mount(view(loading()))
  await clock.advance(199)
  assert.doesNotMatch(mounted.container.textContent, /Loading…/)
  await clock.advance(1)
  for (const name of ['list', 'article']) {
    const region = mounted.$(`[data-region="${name}"]`)
    const status = region.querySelector('[role="status"]')
    assert.equal(status?.textContent, 'Loading…')
    assert.equal(status.getAttribute('aria-live'), 'polite')
    assert.equal(status.getAttribute('aria-atomic'), 'true')
    assert.equal(status.parentNode.getAttribute('aria-busy'), null, 'busy must not suppress the status announcement')
    assert.equal(status.parentNode.style.color, 'var(--dsw-alias-label-tertiary)')
    assert.equal(region.querySelector('[aria-busy="true"]').style.minHeight, '12rem')
    for (const node of region.querySelectorAll('div')) {
      assert.ok(!node.style.animation && !node.style.background, 'no animated or colored blocks')
    }
  }
  assert.equal(mounted.$$('[data-sdk="Skeleton"]').length, 0)
})

for (const [label, change, regions] of [
  ['new list query', { queryGeneration: 2 }, ['list']],
  ['new article selection', { selectedId: 102, articleGeneration: 2 }, ['article']],
  ['new article generation', { articleGeneration: 2 }, ['article']],
  ['new scope', { scopeGeneration: 1 }, ['list', 'article']]
]) {
  test(`${label} resets an in-flight and an already visible loading delay`, async () => {
    const first = loading()
    const second = { ...first, ...change }
    mounted = await mount(view(first))
    await clock.advance(100)
    await settle(() => mounted.root.render(view(second)))
    await clock.advance(100) // the old identity's deadline must not show a status
    for (const name of regions) assert.doesNotMatch(mounted.$(`[data-region="${name}"]`).textContent, /Loading…/)
    await clock.advance(99)
    for (const name of regions) assert.doesNotMatch(mounted.$(`[data-region="${name}"]`).textContent, /Loading…/)
    await clock.advance(1)
    for (const name of regions) assert.match(mounted.$(`[data-region="${name}"]`).textContent, /Loading…/)
    // A→B→A while still loading must clear the already visible message synchronously.
    await settle(() => mounted.root.render(view(first)))
    for (const name of regions) assert.doesNotMatch(mounted.$(`[data-region="${name}"]`).textContent, /Loading…/)
    await clock.advance(199)
    for (const name of regions) assert.doesNotMatch(mounted.$(`[data-region="${name}"]`).textContent, /Loading…/)
    await clock.advance(1)
    for (const name of regions) assert.match(mounted.$(`[data-region="${name}"]`).textContent, /Loading…/)
  })
}

function StoreView({ narrow = false }) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  return h(internals.ReaderView, { state, actions: store, narrow })
}
async function readyStore() {
  const library = createLibrary({ count: 3, newest: 102 })
  store = internals.createReaderStore({ rest: library.rest, scope: { profile: 'default' }, autoRead: 'off', isVisible: () => true })
  await store.init()
  return library
}
function holdReads(library) {
  library.fixture.on('/entries', () => deferred({ entries: [data.summary(102)], total: 1, limit: 25, offset: 0 }))
  library.fixture.on('/entries/102', () => deferred(data.article(102, '<p>Fresh body.</p>')))
}

for (const duration of [50, 201]) {
  test(`real store: ${duration}ms responses replace loading immediately without writes or AI`, async () => {
    const library = await readyStore()
    await store.openEntry(100)
    mounted = await mount(h(StrictMode, null, h(StoreView)))
    assert.ok(mounted.$('[data-entry-id="100"]'))
    assert.ok(mounted.$('[data-article-toolbar]'))
    holdReads(library)
    let listing, opening
    await settle(() => { listing = store.refresh(); opening = store.openEntry(102) })
    assert.equal(library.fixture.pending.length, 2, 'loading must not delay the requests')
    // 0.3.3: a same-query refresh keeps its rows on screen (busy, no passive reads) instead of
    // blanking the list; the article being replaced still drops its actions at once.
    assert.ok(mounted.$('[data-entry-id="100"]'), 'refresh keeps the rows it is replacing')
    assert.equal(mounted.$('[data-list-scroller]').getAttribute('aria-busy'), 'true')
    assert.equal(mounted.$('[data-article-toolbar]'), null, 'do not retain stale article actions')
    assert.equal(mounted.$('[data-article-body]'), null)
    const callCount = library.fixture.calls.length
    await clock.advance(duration)
    assert.equal(library.fixture.calls.length, callCount, 'presentation timers perform no I/O')
    assert.equal(mounted.$('[data-region="article"]').textContent.includes('Loading…'), duration >= 200)
    assert.doesNotMatch(mounted.$('[data-region="list"]').textContent, /Loading…/, 'kept rows need no placeholder')
    await settle(async () => { library.fixture.flush(); library.fixture.flush(); await Promise.all([listing, opening]) })
    // No clock advance: ready content is synchronous with the settled transport, even at 201ms.
    assert.ok(mounted.$('[data-entry-id="102"]'))
    assert.match(mounted.$('[data-article-body]').textContent, /Fresh body/)
    assert.equal(mounted.$('[aria-busy="true"]'), null)
    assert.doesNotMatch(mounted.container.textContent, /Loading…/)
    await clock.advance(1000)
    assert.doesNotMatch(mounted.container.textContent, /Loading…/)
    assert.deepEqual(writeCalls(library.fixture), [])
    assert.deepEqual(library.writes, [])
    assert.deepEqual(composerCalls, [])
  })
}

for (const duration of [50, 201]) {
  test(`real store: errors at ${duration}ms settle both loading areas immediately`, async () => {
    const library = await readyStore()
    mounted = await mount(h(StrictMode, null, h(StoreView)))
    holdReads(library)
    let listing, opening
    await settle(() => { listing = store.refresh(); opening = store.openEntry(102) })
    await clock.advance(duration)
    await settle(async () => {
      library.fixture.fail(0, new Error('Synthetic list unavailable'))
      library.fixture.fail(0, new Error('Synthetic article unavailable'))
      await Promise.all([listing, opening])
    })
    assert.match(mounted.$('[data-region="list"]').textContent, /Synthetic list unavailable/)
    assert.match(mounted.$('[data-region="article"]').textContent, /Synthetic article unavailable/)
    assert.equal(mounted.$('[aria-busy="true"]'), null)
    // The failed refresh keeps the rows it would have replaced, with its reason beside them.
    assert.ok(mounted.$('[data-entry-id="100"]'))
    assert.ok(mounted.$('[data-refresh-error]'))
    assert.equal(mounted.$('[data-article-toolbar]'), null)
    assert.equal(clock.pending.size, 0)
    await clock.advance(1000)
    assert.doesNotMatch(mounted.container.textContent, /Loading…/)
    assert.deepEqual(writeCalls(library.fixture), [])
    assert.deepEqual(composerCalls, [])
  })
}

for (const duration of [50, 201]) {
  test(`narrow Back cancels a ${duration}ms article load without waiting or resurrecting it`, async () => {
    const library = await readyStore()
    mounted = await mount(h(StrictMode, null, h(StoreView, { narrow: true })))
    holdReads(library)
    let opening
    await settle(() => { opening = store.openEntry(102) })
    await clock.advance(duration)
    const back = mounted.$('[data-control="back-to-list"]')
    assert.ok(back && !back.disabled)
    assert.equal(mounted.$('[data-article-toolbar]'), null)
    await settle(() => back.click())
    assert.ok(mounted.$('[data-region="list"]'))
    assert.equal(mounted.$('[data-region="article"]'), null)
    await clock.advance(0) // settle the remounted list's fixture requestAnimationFrame
    assert.equal(clock.pending.size, 0)
    await settle(async () => { library.fixture.flush(); await opening })
    await clock.advance(1000)
    assert.equal(store.getState().selectedId, null)
    assert.equal(mounted.$('[data-region="article"]'), null)
    assert.deepEqual(writeCalls(library.fixture), [])
    assert.deepEqual(composerCalls, [])
  })
}

for (const status of ['ready', 'unconfigured']) {
  test(`${status === 'ready' ? 'empty' : status} content replaces loading without a delay`, async () => {
    const state = loading()
    mounted = await mount(view(state))
    await clock.advance(50)
    await settle(() => mounted.root.render(view({ ...state, status, selectedId: null, articleStatus: 'idle' })))
    assert.match(mounted.$('[data-region="list"]').textContent, status === 'ready' ? /Nothing to read here/ : /not configured/)
    assert.match(mounted.$('[data-region="article"]').textContent, /Select an article/)
    assert.equal(mounted.$('[aria-busy="true"]'), null)
    assert.equal(clock.pending.size, 0)
    await clock.advance(1000)
    assert.doesNotMatch(mounted.container.textContent, /Loading…/)
  })
}

test('unrelated state updates do not restart the current loading delay', async () => {
  const state = loading()
  mounted = await mount(view(state))
  await clock.advance(100)
  await settle(() => mounted.root.render(view({ ...state, remaining: 10 })))
  await clock.advance(100)
  for (const name of ['list', 'article']) assert.match(mounted.$(`[data-region="${name}"]`).textContent, /Loading…/)
  assert.equal(clock.pending.size, 0)
})

for (const region of ['list', 'article']) {
  test(`real store: superseded ${region} response cannot show content or inherit the old delay`, async () => {
    const library = await readyStore()
    holdReads(library)
    library.fixture.on('/entries/101', () => deferred(data.article(101, '<p>Stale body.</p>')))
    mounted = await mount(h(StrictMode, null, h(StoreView)))
    let first, second
    // A list load that replaces the rows (another view); a same-query refresh keeps them.
    await settle(() => { first = region === 'list' ? store.setView('starred') : store.openEntry(101) })
    await clock.advance(201)
    assert.match(mounted.$(`[data-region="${region}"]`).textContent, /Loading…/)
    await settle(() => { second = region === 'list' ? store.setView('all') : store.openEntry(102) })
    assert.doesNotMatch(mounted.$(`[data-region="${region}"]`).textContent, /Loading…/)
    await settle(async () => { library.fixture.flush(); await first })
    assert.equal(mounted.$(`[data-region="${region}"]`).querySelector(region === 'list' ? '[data-entry-id]' : '[data-article-toolbar]'), null)
    await clock.advance(199)
    assert.doesNotMatch(mounted.$(`[data-region="${region}"]`).textContent, /Loading…/)
    await clock.advance(1)
    assert.match(mounted.$(`[data-region="${region}"]`).textContent, /Loading…/)
    await settle(async () => { library.fixture.flush(); await second })
    assert.doesNotMatch(mounted.$(`[data-region="${region}"]`).textContent, /Loading…|Stale body/)
    assert.ok(mounted.$(region === 'list' ? '[data-entry-id="102"]' : '[data-article-toolbar]'))
    assert.deepEqual(writeCalls(library.fixture), [])
    assert.deepEqual(composerCalls, [])
  })
}

test('StrictMode has only one timer per loading region and unmount cancels both', async () => {
  mounted = await mount(view(loading()))
  assert.equal(clock.pending.size, 2, 'effect replay must clear the first pair of timers')
  await clock.advance(100)
  await mounted.unmount()
  mounted = null
  assert.equal(clock.pending.size, 0, 'no orphan state updates after unmount')
  await clock.advance(1000)
  assert.equal(clock.pending.size, 0)
})
