/**
 * Stage B2 - scoped Mark all read (frontend). Bounded synthetic REST only: the bulk route answers
 * exactly the shape `apply_mark_all_read` returns. One click marks the current collection
 * (feed > category > all feeds) with ONE PUT and no confirmation, canonical state only from
 * read-back GETs, no notice unless it was refused, and any unknown outcome holds every further
 * write in the account.
 */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'

import { click } from './fixtures/dom.mjs'
import { mount, settle, settleUntil } from './fixtures/mount.mjs'
import { ROUTES_AREA, resetFixture } from './fixtures/reader.mjs'

import plugin, { internals } from './fixtures/reader.mjs'
import { createLibrary, writeCalls } from './fixtures/library.mjs'
import { createContextFixture, deferred, until } from './fixtures/rest.mjs'

const BULK = '/entries/mark-all-read'
const NOT_SENT = 'Nothing was marked read.'
const A = { connectionId: null, profile: 'default' }
const B = { connectionId: 'remote-1', profile: 'default' }

/** The backend's answer for a settled bulk: everything unread in the synthetic server is read. */
const applyAll = (library, extra = {}) => body => {
  const unread = [...library.server.values()].filter(e => e.status === 'unread')
  unread.forEach(e => { e.status = 'read' })
  return { scope: body, unread_before: unread.length, sent: true, uncertain: false, remaining_unread: 0, newer_unread: 0, outcome: 'applied', ...extra }
}
const bulkCalls = library => writeCalls(library.fixture).filter(c => c.bare === BULK)
const notSent = detail => Object.assign(new Error('HTTP 503'), { body: { detail: `${NOT_SENT} ${detail}` } })

let mounted, harness, library
beforeEach(() => resetFixture())
afterEach(async () => {
  if (mounted) await mounted.unmount()
  mounted = null
  harness && harness.cleanup()
  harness = null
})

async function mountReader(answer) {
  library = createLibrary({ count: 3, newest: 103 })
  library.fixture.on(BULK, (query, call) => (answer || applyAll(library))(call.opts.body, call))
  harness = createContextFixture(library.rest)
  plugin.register(harness.ctx)
  mounted = await mount(harness.registered.find(c => c.area === ROUTES_AREA).render())
  await settleUntil(() => mounted.$('[data-entry-id="103"]'), 'rows')
}
const button = () => mounted.$('[data-action="mark-all-read"]')
const markAll = () => settle(() => click(button()))
const idle = () => button().getAttribute('aria-busy') === null
const notice = () => mounted.$('[data-bulk-outcome]')
const holdBanner = () => mounted.$('[data-bulk-hold]')

async function setup(answer, options = {}) {
  const lib = createLibrary({ count: 5, newest: 100 })
  if (answer !== null) lib.fixture.on(BULK, (query, call) => (answer || applyAll(lib))(call.opts.body, call))
  let live = A
  const store = internals.createReaderStore({ rest: lib.rest, scope: () => live, autoRead: 'off', isVisible: () => true, ...options })
  await store.init()
  return { library: lib, store, setLive: value => { live = value } }
}

describe('Stage B2 mounted Mark all read', () => {
  it('one click sends ONE scoped PUT without confirmation; rows change only through the read-back GET', async () => {
    await mountReader()
    assert.equal(button().textContent, 'Mark all read')
    await markAll()
    assert.equal(mounted.$('[data-sdk="ConfirmDialog"]'), null, 'no confirmation dialog')
    await settleUntil(() => bulkCalls(library).length === 1 && idle(), 'bulk settled')
    const calls = bulkCalls(library)
    assert.equal(calls[0].method, 'PUT')
    assert.deepEqual(calls[0].opts.body, { scope: 'all' })
    assert.deepEqual(writeCalls(library.fixture).map(c => c.bare), [BULK], 'no per-entry or bookmark write')
    await settleUntil(() => !mounted.$('[data-entry-id="103"]'), 'unread list re-read from Miniflux')
    assert.equal(notice(), null, 'a bulk that went through shows no notice above the list')
    assert.ok(!holdBanner())
  })

  it('an applied receipt alone never paints loaded rows read', async () => {
    await mountReader(body => ({ scope: body, unread_before: 3, sent: true, uncertain: false, remaining_unread: 0, newer_unread: 0, outcome: 'applied' }))
    await markAll()
    await settleUntil(() => bulkCalls(library).length === 1 && idle(), 'bulk settled')
    await settleUntil(() => mounted.$('[data-entry-id="103"]'), 're-read rows')
    assert.equal(mounted.$('[data-entry-id="103"]').getAttribute('data-entry-status'), 'unread', 'Miniflux still reports it unread')
    assert.equal(notice(), null)
  })

  it('feed wins over category; category alone is the collection; the view tab never narrows it', async () => {
    await mountReader()
    await settle(() => click(mounted.$('[data-region="sidebar"]').querySelector('[data-category-id="22"]').querySelector('[data-sidebar-item="category"]')))
    await settleUntil(() => library.fixture.calls.some(c => c.query.includes('category_id=22')), 'category list')
    await settle(() => click(mounted.$('[data-value="starred"]')))
    await markAll()
    await settleUntil(() => bulkCalls(library).length === 1 && idle())
    assert.deepEqual(bulkCalls(library)[0].opts.body, { scope: 'category', category_id: 22 })
    await settle(() => click(mounted.$('[data-feed-id="42"]')))
    await markAll()
    await settleUntil(() => bulkCalls(library).length === 2)
    assert.deepEqual(bulkCalls(library)[1].opts.body, { scope: 'feed', feed_id: 42 })
  })

  it('a second click while the PUT is open sends once', async () => {
    let answer
    await mountReader(body => { answer = applyAll(library)(body); return deferred(undefined) })
    await markAll()
    assert.equal(button().disabled, true, 'busy while pending')
    await markAll()
    assert.equal(bulkCalls(library).length, 1)
    library.fixture.pending[0].value = answer
    await settle(() => library.fixture.flush())
    await settleUntil(() => idle())
    assert.equal(bulkCalls(library).length, 1)
    assert.equal(notice(), null)
  })

  it('a definitely-not-sent refusal shows its reason above the list and sets no hold', async () => {
    await mountReader(() => { throw notSent('Another change is still in progress for this account; try again shortly.') })
    await markAll()
    await settleUntil(() => notice()?.getAttribute('data-bulk-outcome') === 'refused', 'refusal notice')
    assert.match(notice().textContent, /^Nothing was marked read\./)
    assert.equal(holdBanner(), null)
    await settle(() => click(mounted.$('[data-entry-id="103"]')))
    await settleUntil(() => writeCalls(library.fixture).some(c => c.bare === '/entries/status'), 'per-entry writes still allowed')
  })

  it('uncertain bulk holds every later write in the account; reading stays available', async () => {
    await mountReader(body => ({ ...applyAll(library)(body), uncertain: true }))
    await markAll()
    await settleUntil(() => holdBanner(), 'hold banner')
    assert.equal(button().disabled, true)
    library.fixture.calls.length = 0
    await settle(() => click(mounted.$('[data-feed-id="43"]')))
    await settle(() => click(mounted.$('[data-value="all"]')))
    await settleUntil(() => mounted.$('[data-entry-id="102"]'), 'reading still works')
    await settle(() => click(mounted.$('[data-entry-id="102"]')))
    await settleUntil(() => mounted.$('[data-region="article"]').textContent.includes('Body of 102'), 'article opens')
    const toggle = mounted.$('[data-region="article"]').querySelector('[data-action="toggle-read"]')
    assert.equal(toggle.disabled, true)
    assert.ok(holdBanner(), 'a refresh/GET never clears the hold')
    assert.deepEqual(writeCalls(library.fixture), [], 'no write after the uncertain bulk')
  })

  it('mismatch and newer arrivals stay quiet: the re-read list shows what is still unread', async () => {
    await mountReader(body => ({ scope: body, unread_before: 5, sent: true, uncertain: false, remaining_unread: 2, newer_unread: 1, outcome: 'mismatch' }))
    await markAll()
    await settleUntil(() => bulkCalls(library).length === 1 && idle())
    await settleUntil(() => mounted.$('[data-entry-id="103"]'), 're-read rows')
    assert.equal(notice(), null)
    assert.equal(holdBanner(), null)
  })
})

describe('Stage B2 store boundaries', () => {
  it('scope capture: A -> B -> A collection change and profile change invalidate before send', async () => {
    const { library: lib, store, setLive } = await setup()
    await store.selectFeed(42)
    const capture = store.captureMarkAll()
    await store.selectFeed(43)
    await store.selectFeed(42)
    assert.equal((await store.markAllRead(capture)).status, 'stale')
    const again = store.captureMarkAll()
    setLive(B)
    assert.equal((await store.markAllRead(again)).status, 'stale')
    assert.deepEqual(bulkCalls(lib), [])
  })

  it('queued behind a manual write, a filter change before its turn drops the bulk unsent', async () => {
    const { library: lib, store } = await setup()
    lib.hold.status = true
    const manual = store.setRead(100, false)
    const bulk = store.markAllRead(store.captureMarkAll())
    await store.selectFeed(42)
    lib.fixture.flush()
    await manual
    assert.equal((await bulk).status, 'stale')
    assert.deepEqual(bulkCalls(lib), [])
  })

  it('serializes with the mutation queue: earlier manual unread settles first, later unread runs after', async () => {
    const { library: lib, store } = await setup()
    lib.hold.status = true
    const earlier = store.setRead(100, false)
    const bulk = store.markAllRead(store.captureMarkAll())
    const later = store.setRead(99, false)
    await until(() => lib.fixture.pending.length === 1)
    assert.deepEqual(writeCalls(lib.fixture).map(c => c.bare), ['/entries/status'], 'bulk waits for the earlier write')
    lib.fixture.flush()
    await earlier
    assert.equal((await bulk).status, 'applied')
    await until(() => lib.fixture.pending.length === 1)
    lib.fixture.flush()
    await later
    assert.deepEqual(writeCalls(lib.fixture).map(c => [c.bare, c.opts.body]), [
      ['/entries/status', { entry_ids: [100], status: 'unread' }],
      [BULK, { scope: 'all' }],
      ['/entries/status', { entry_ids: [99], status: 'unread' }]
    ])
    assert.equal(lib.server.get(99).status, 'unread', 'the newer manual unread was not raced')
  })

  it('duplicate confirms coalesce into one PUT', async () => {
    const { library: lib, store } = await setup(body => deferred(applyAll(lib)(body)))
    const capture = store.captureMarkAll()
    const first = store.markAllRead(capture)
    const second = store.markAllRead(capture)
    await until(() => lib.fixture.pending.length === 1)
    lib.fixture.flush()
    assert.equal((await first).status, 'applied')
    assert.equal((await second).status, 'applied')
    assert.equal(bulkCalls(lib).length, 1)
  })

  it('cancels scroll candidates before initiating, and passive reads stay off while pending', async () => {
    const { library: lib, store } = await setup(body => deferred(applyAll(lib)(body)), { autoRead: 'scroll' })
    store.registerListVisibility(() => true)
    store.resetScrollEvidence(true)
    store.noteExposed(100)
    store.noteScrollCrossings([100], store.getState().queryGeneration)
    assert.equal(store.getScrollBounds().candidates, 1)
    const bulk = store.markAllRead(store.captureMarkAll())
    assert.equal(store.getScrollBounds().candidates, 0)
    store.noteExposed(99)
    store.noteScrollCrossings([99], store.getState().queryGeneration)
    assert.equal(store.getScrollBounds().candidates, 0)
    await until(() => lib.fixture.pending.length === 1)
    lib.fixture.flush()
    await bulk
    await new Promise(resolve => setTimeout(resolve, 200))
    assert.deepEqual(writeCalls(lib.fixture).map(c => c.bare), [BULK])
  })

  it('an earlier uncertain entry write refuses the bulk locally, unsent', async () => {
    const { library: lib, store } = await setup()
    lib.hooks.status = () => { throw new Error('socket closed') }
    await store.setRead(100, true)
    const result = await store.markAllRead(store.captureMarkAll())
    assert.equal(result.status, 'refused')
    assert.match(result.message, /^Nothing was marked read\./)
    assert.deepEqual(bulkCalls(lib), [])
  })

  for (const [name, answer] of [
    ['rejection without the not-sent prefix', () => { throw new Error('HTTP 504') }],
    ['scope echo for another collection', body => ({ ...body, scope: { scope: 'feed', feed_id: 42 }, unread_before: 1, sent: true, uncertain: false, remaining_unread: 0, newer_unread: 0, outcome: 'applied' })],
    ['extra echo field', body => ({ scope: { ...body, user_id: 1 }, unread_before: 1, sent: true, uncertain: false, remaining_unread: 0, newer_unread: 0, outcome: 'applied' })],
    ['applied with remaining unread', body => ({ scope: body, unread_before: 1, sent: true, uncertain: false, remaining_unread: 1, newer_unread: 0, outcome: 'applied' })],
    ['string counts', body => ({ scope: body, unread_before: '1', sent: true, uncertain: false, remaining_unread: 0, newer_unread: 0, outcome: 'applied' })],
    ['uncertain unknown outcome', body => ({ scope: body, unread_before: 1, sent: true, uncertain: true, remaining_unread: null, newer_unread: null, outcome: 'unknown', detail: 'Miniflux may or may not have applied this change, and its current state could not be read back.' })],
    ['unknown outcome without the sent flag', body => ({ scope: body, unread_before: 1, sent: false, uncertain: false, remaining_unread: null, newer_unread: null, outcome: 'unknown' })],
    ['applied but uncertain', body => ({ scope: body, unread_before: 1, sent: true, uncertain: true, remaining_unread: 0, newer_unread: 0, outcome: 'applied' })],
    ['empty body', () => undefined]
  ]) {
    it(`${name} establishes an account hold that blocks every later write`, async () => {
      const { library: lib, store } = await setup(answer)
      const result = await store.markAllRead(store.captureMarkAll())
      assert.equal(result.status, 'uncertain')
      assert.ok(store.getState().bulkHold)
      await store.refresh()
      await store.selectFeed(43)
      await store.clearScope()
      assert.ok(store.getState().bulkHold, 'GETs and A -> B -> A filters never clear the hold')
      assert.equal((await store.setRead(100, false)).status, 'uncertain')
      assert.equal((await store.setStarred(100, true)).status, 'uncertain')
      assert.equal((await store.openClickedEntry(99)).status, 'uncertain')
      assert.equal(store.captureMarkAll(), null)
      assert.equal(writeCalls(lib.fixture).filter(c => c.bare !== BULK).length, 0)
      assert.equal(bulkCalls(lib).length, 1, 'never retried')
    })
  }

  it('accepted but unverified (uncertain: false) settles without a hold and re-reads the list', async () => {
    const detail = 'Miniflux accepted mark-all-read, but the result could not be read back. Refresh to see it.'
    const { library: lib, store } = await setup(body => ({ ...applyAll(lib)(body), remaining_unread: null, newer_unread: null, outcome: 'unknown', detail }))
    const listReads = () => lib.fixture.calls.filter(c => c.bare === '/entries').length
    const before = listReads()
    const result = await store.markAllRead(store.captureMarkAll())
    assert.deepEqual(result, { status: 'unverified', message: detail })
    assert.equal(store.getState().bulkHold, null)
    assert.equal(store.getState().bulk.status, 'unverified')
    await until(() => listReads() > before, 'canonical re-read')
    assert.equal((await store.setRead(100, false)).status, 'applied', 'the account stays writable')
    assert.equal(bulkCalls(lib).length, 1)
  })

  it('nothing to mark is a settled no-send answer without a hold', async () => {
    const { store } = await setup(body => ({ scope: body, unread_before: 0, sent: false, uncertain: false, remaining_unread: 0, newer_unread: 0, outcome: 'nothing' }))
    assert.equal((await store.markAllRead(store.captureMarkAll())).status, 'nothing')
    assert.equal(store.getState().bulkHold, null)
    assert.equal(store.getState().bulk.status, 'nothing')
  })

  it('an open article stays open and is re-read from Miniflux after success', async () => {
    const { library: lib, store } = await setup()
    await store.openEntry(98)
    assert.equal(store.getState().article.status, 'unread')
    const generation = store.getState().articleGeneration
    assert.equal((await store.markAllRead(store.captureMarkAll())).status, 'applied')
    await until(() => store.getState().article?.status === 'read', 'article read back')
    assert.equal(store.getState().selectedId, 98)
    assert.equal(store.getState().articleGeneration, generation, 'a re-read does not supersede an article handoff')
    assert.equal(lib.server.get(98).starred, false)
  })
})
