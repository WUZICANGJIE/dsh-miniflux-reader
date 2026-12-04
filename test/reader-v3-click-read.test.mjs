import assert from 'node:assert/strict'
import { beforeEach, afterEach, test } from 'node:test'
import { click } from './fixtures/dom.mjs'
import { mount, settle, settleUntil } from './fixtures/mount.mjs'
import { resetFixture, ROUTES_AREA, composerCalls } from './fixtures/reader.mjs'
import plugin, { internals } from './fixtures/reader.mjs'
import { createLibrary, writeCalls } from './fixtures/library.mjs'
import { createContextFixture, deferred, until } from './fixtures/rest.mjs'
import * as data from './fixtures/data.mjs'

const A = { connectionId: null, profile: 'default' }
const B = { connectionId: 'remote-1', profile: 'default' }
let mounted, context
beforeEach(() => resetFixture())
afterEach(async () => {
  if (mounted) await mounted.unmount()
  mounted = null
  if (context) { context.cleanup(); context.disposers.filter(x => typeof x === 'function').forEach(x => x()) }
  context = null
})
async function setup(options = {}) {
  const library = createLibrary({ count: 5, newest: 100 })
  let live = A
  const store = internals.createReaderStore({ rest: library.rest, scope: () => live, autoRead: 'off', isVisible: () => true, ...options })
  await store.init()
  return { library, store, setLive: value => { live = value } }
}

test('deliberate click starts body GET and desired read independently, applying only readback', async () => {
  const { library, store } = await setup()
  library.hold.status = true
  library.fixture.on('/entries/100', deferred(data.article(100, '<p>Stored body.</p>')))
  assert.equal(typeof store.openClickedEntry, 'function', 'a distinct deliberate click action is required')
  const opening = store.openClickedEntry(100)
  await until(() => writeCalls(library.fixture).length === 1, 'read dispatched while body GET waits')
  assert.equal(library.fixture.pending.length, 2)
  assert.deepEqual(writeCalls(library.fixture)[0].opts.body, { entry_ids: [100], status: 'read' })
  assert.equal(store.getState().entries[0].status, 'unread', 'no optimistic canonical update')
  assert.equal(store.getState().articleStatus, 'loading')
  library.fixture.flush(1) // Readback before body GET.
  await until(() => store.getState().entries[0].status === 'read', 'canonical readback')
  assert.equal(store.getState().articleStatus, 'loading')
  library.fixture.flush()
  await opening
  assert.equal(store.getState().article.status, 'read', 'late body GET cannot undo canonical readback')
  assert.deepEqual(composerCalls, [], 'reading never starts an AI handoff')
})

test('body renders while readback waits; raw open, reload and body rendering never write', async () => {
  const { library, store } = await setup()
  await store.openEntry(99)
  await store.reload()
  assert.deepEqual(writeCalls(library.fixture), [])
  library.hold.status = true
  const opening = store.openClickedEntry(100)
  await until(() => store.getState().articleStatus === 'ready' && library.fixture.pending.length === 1)
  assert.equal(store.getState().article.status, 'unread')
  library.fixture.flush()
  await opening
  assert.equal(store.getState().article.status, 'read')
})

test('known-read, pending and uncertain clicks open without duplicate PUTs', async () => {
  const { library, store } = await setup()
  library.hold.status = true
  const first = store.openClickedEntry(100)
  await until(() => library.fixture.pending.length === 1)
  const repeated = store.openClickedEntry(100)
  library.fixture.flush()
  await Promise.all([first, repeated])
  await store.openClickedEntry(100)
  assert.equal(writeCalls(library.fixture).length, 1)
  library.hold.status = false
  library.fixture.on('/entries', { total: 1, entries: [data.summary(99, { uncertain: true })] })
  await store.reload()
  await store.openClickedEntry(99)
  assert.equal(store.getState().selectedId, 99)
  assert.equal(writeCalls(library.fixture).length, 1)
  assert.match(store.getState().writeErrors[99], /earlier change/i)
})

test('newer manual unread supersedes queued click-read behind a different write', async () => {
  const { library, store } = await setup()
  library.hold.starred = true
  const occupying = store.setStarred(99, true)
  await until(() => library.fixture.pending.length === 1)
  const clicked = store.openClickedEntry(100)
  await until(() => store.getState().articleStatus === 'ready')
  const manual = store.setRead(100, false)
  library.fixture.flush()
  await Promise.all([occupying, clicked, manual])
  assert.deepEqual(writeCalls(library.fixture).map(c => c.opts.body), [{ starred: true }, { entry_ids: [100], status: 'unread' }])
  assert.equal(store.getState().article.status, 'unread')
  await store.openClickedEntry(100)
  assert.equal(store.getState().article.status, 'read', 'a fresh deliberate click is a newer explicit read intent')
})

test('rapid A then B clicks behind an occupied queue authorize both reads despite selection changes', async () => {
  const { library, store } = await setup()
  library.hold.starred = true
  const occupying = store.setStarred(98, true)
  await until(() => library.fixture.pending.length === 1)
  const clickedA = store.openClickedEntry(100)
  const clickedB = store.openClickedEntry(99)
  await store.reload() // Same-query refresh/append is not a filter ownership change.
  library.fixture.flush()
  await Promise.all([occupying, clickedA, clickedB])
  assert.deepEqual(writeCalls(library.fixture).map(c => c.opts.body), [{ starred: true }, { entry_ids: [100], status: 'read' }, { entry_ids: [99], status: 'read' }])
  assert.equal(store.getState().article, null, 'stream reload deliberately closes selection, not click authorization')
})

test('queued A then B clicks survive infinite append without losing selection or authorizing duplicate writes', async () => {
  const library = createLibrary({ count: 60, newest: 100 })
  const store = internals.createReaderStore({ rest: library.rest, scope: A, autoRead: 'off', isVisible: () => true })
  await store.init()
  library.hold.starred = true
  const occupying = store.setStarred(98, true)
  await until(() => library.fixture.pending.length === 1)
  const clickedA = store.openClickedEntry(100)
  const clickedB = store.openClickedEntry(99)
  await until(() => store.getState().article?.id === 99)
  const generation = store.getState().queryGeneration
  await store.loadMore()
  assert.equal(store.getState().queryGeneration, generation)
  assert.equal(store.getState().entries.length, 50)
  assert.equal(store.getState().article.id, 99, 'append must preserve the selected stored body')
  library.fixture.flush()
  await Promise.all([occupying, clickedA, clickedB])
  assert.deepEqual(writeCalls(library.fixture).map(c => c.opts.body), [
    { starred: true }, { entry_ids: [100], status: 'read' }, { entry_ids: [99], status: 'read' }
  ])
  assert.equal(store.getState().article.id, 99)
  assert.equal(store.getState().article.status, 'read')
  await store.openClickedEntry(99)
  assert.equal(writeCalls(library.fixture).length, 3)
  store.dispose()
})

test('rapid A then B clicks with newer manual unread for A cancel only A read', async () => {
  const { library, store } = await setup()
  library.hold.starred = true
  const occupying = store.setStarred(98, true)
  await until(() => library.fixture.pending.length === 1)
  const clickedA = store.openClickedEntry(100)
  const clickedB = store.openClickedEntry(99)
  const manual = store.setRead(100, false)
  library.fixture.flush()
  await Promise.all([occupying, clickedA, clickedB, manual])
  assert.deepEqual(writeCalls(library.fixture).map(c => c.opts.body), [{ starred: true }, { entry_ids: [99], status: 'read' }, { entry_ids: [100], status: 'unread' }])
})

for (const transition of ['view-ABA', 'feed', 'category', 'scope-ABA', 'live-scope', 'dispose']) {
  test(`queued click-read refuses dispatch after ${transition}`, async () => {
    const { library, store, setLive } = await setup()
    library.hold.starred = true
    const occupying = store.setStarred(99, true)
    await until(() => library.fixture.pending.length === 1)
    const clicked = store.openClickedEntry(100)
    await until(() => store.getState().articleStatus === 'ready')
    if (transition === 'view-ABA') { await store.setView('all'); await store.setView('unread') }
    if (transition === 'feed') await store.selectFeed(1)
    if (transition === 'category') await store.selectCategory(1)

    if (transition === 'scope-ABA') { setLive(B); await store.setScope(B); setLive(A); await store.setScope(A) }
    if (transition === 'live-scope') setLive(B)
    if (transition === 'dispose') store.dispose()
    library.fixture.flush()
    await Promise.all([occupying, clicked])
    assert.deepEqual(writeCalls(library.fixture).map(c => c.bare), ['/entries/99/starred'])
  })
}

for (const response of [
  { entries: [{ id: 100, status: 'unread', starred: false }], missing: [], outcome: 'mismatch' },
  { entries: [{ id: 100, starred: false }], missing: [], outcome: 'applied' },
  { entries: [{ id: 100, status: 'read', starred: false, uncertain: true }], missing: [], outcome: 'applied', uncertain: true }
]) test(`click-read preserves strict readback and uncertainty: ${JSON.stringify(response)}`, async () => {
  const { library, store } = await setup()
  library.hooks.status = () => response
  await store.openClickedEntry(100)
  if (response.uncertain) {
    assert.equal(store.getState().article.uncertain, true)
    await store.openClickedEntry(100)
    await store.setRead(100, false)
    assert.equal(writeCalls(library.fixture).length, 1)
    assert.match(store.getState().writeErrors[100], /earlier change/i)
  } else {
    assert.equal(store.getState().article.status, 'unread')
    assert.match(store.getState().writeErrors[100], /different state/i)
  }
})

test('read failure holds uncertainty without blocking body; body failure does not block read', async () => {
  const { library, store } = await setup()
  library.hooks.status = () => { throw new Error('fixture write timeout') }
  await store.openClickedEntry(100)
  assert.equal(store.getState().articleStatus, 'ready')
  assert.equal(store.getState().article.uncertain, true)
  await store.openClickedEntry(100)
  assert.equal(writeCalls(library.fixture).length, 1)
  library.hooks.status = null
  library.fixture.on('/entries/99', () => Promise.reject(new Error('fixture body unavailable')))
  await store.openClickedEntry(99)
  assert.equal(store.getState().entries.find(e => e.id === 99).status, 'read')
  assert.equal(store.getState().articleStatus, 'error')
  assert.match(store.getState().articleError, /body unavailable/)
})

test('initial uncertain click cannot become a write after a same-query refresh clears its list flag', async () => {
  const { library, store } = await setup()
  library.hold.starred = true
  library.fixture.on('/entries', { total: 1, entries: [data.summary(100, { uncertain: true })] })
  await store.reload()
  const occupying = store.setStarred(99, true)
  await until(() => library.fixture.pending.length === 1)
  const clicked = store.openClickedEntry(100)
  library.fixture.on('/entries', { total: 1, entries: [data.summary(100)] })
  await store.reload()
  library.fixture.flush()
  await Promise.all([occupying, clicked])
  assert.deepEqual(writeCalls(library.fixture).map(c => c.bare), ['/entries/99/starred'])
})

test('fresh canonical unread observation after an earlier read can authorize a new click', async () => {
  const { library, store } = await setup()
  await store.openClickedEntry(100)
  library.server.get(100).status = 'unread' // A newer external canonical choice.
  await store.reload()
  await store.openClickedEntry(100)
  assert.deepEqual(writeCalls(library.fixture).map(c => c.opts.body), [
    { entry_ids: [100], status: 'read' }, { entry_ids: [100], status: 'read' }
  ])
})

test('click source ownership is captured before synchronous body-open subscribers can change query or scope', async () => {
  for (const transition of ['query', 'scope']) {
    const { library, store, setLive } = await setup()
    let switched = false
    store.subscribe(state => {
      if (switched || state.selectedId !== 100) return
      switched = true
      if (transition === 'query') void store.setView('all')
      else { setLive(B); void store.setScope(B) }
    })
    await store.openClickedEntry(100)
    assert.deepEqual(writeCalls(library.fixture), [], `old click was reauthorized by a synchronous ${transition} change`)
  }
})

test('a newer manual unread from a body-open subscriber cannot be overtaken by captured click intent', async () => {
  const { library, store } = await setup()
  let acted = false, manual
  store.subscribe(state => {
    if (acted || state.selectedId !== 100) return
    acted = true
    manual = store.setRead(100, false)
  })
  await store.openClickedEntry(100)
  await manual
  assert.deepEqual(writeCalls(library.fixture).map(c => c.opts.body), [{ entry_ids: [100], status: 'unread' }])
})

test('full intent capacity visibly refuses new click but preserves manual unread and existing-entry choices', async () => {
  const { library, store } = await setup()
  for (let id = 1000; id < 1512; id++) await store.setRead(id, false)
  assert.equal(store.getScrollBounds().intents, 512)
  assert.equal(store.getScrollBounds().suppressed, 512)
  const before = writeCalls(library.fixture).length
  const result = await store.openClickedEntry(100)
  assert.equal(result.status, 'busy', 'capacity refusal must not silently skip the click')
  assert.equal(store.getState().article.id, 100, 'refusal must not prevent body opening')
  assert.match(store.getState().writeErrors[100], /Too many/)
  assert.match(store.getState().autoReadPaused, /intent limit/)
  assert.equal(writeCalls(library.fixture).length, before)
  assert.equal(store.getScrollBounds().suppressed, 512, 'click must not erase older explicit-unread memory')
  await store.setRead(1000, true)
  assert.equal(store.getScrollBounds().intents, 512)
  assert.equal(store.getScrollBounds().suppressed, 511, 'an existing explicit choice remains usable at capacity')
  store.dispose()
})

async function mountPage(library) {
  context = createContextFixture(library.rest)
  context.ctx.storage.set('autoRead', 'off')
  plugin.register(context.ctx)
  mounted = await mount(context.registered.find(c => c.area === ROUTES_AREA).render())
  await settleUntil(() => mounted.$('[data-entry-id="100"]'))
}

test('mounted row click invokes deliberate read; mount alone never writes', async () => {
  const library = createLibrary({ count: 5, newest: 100 })
  library.hold.status = true
  await mountPage(library)
  assert.deepEqual(writeCalls(library.fixture), [])
  await settle(() => click(mounted.$('[data-entry-id="100"]')))
  assert.equal(writeCalls(library.fixture).length, 1, 'row must call openClickedEntry, not raw openEntry')
  assert.match(mounted.$('[data-article-body]').textContent, /Body of 100/)
  await settle(() => library.fixture.flush())
  assert.equal(mounted.$('[data-entry-id="100"]').getAttribute('data-entry-status'), 'read')
  assert.deepEqual(composerCalls, [])
})

test('mounted unmount cancels unsent click write while already-dispatched write completes', async () => {
  const library = createLibrary({ count: 5, newest: 100 })
  library.hold.starred = true
  await mountPage(library)
  await settle(() => click(mounted.$('[data-entry-id="99"]')))
  await settle(() => click(mounted.$('[data-action="toggle-star"]')))
  assert.equal(library.fixture.pending.length, 1)
  await settle(() => click(mounted.$('[data-entry-id="100"]')))
  assert.match(mounted.$('[data-article-body]').textContent, /Body of 100/)
  await mounted.unmount(); mounted = null
  await settle(() => library.fixture.flush())
  assert.deepEqual(writeCalls(library.fixture).map(c => c.bare), ['/entries/status', '/entries/99/starred'])
})
