/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createReaderStore, internals } from './fixtures/reader.mjs'
import { createLibrary } from './fixtures/library.mjs'
import { deferred } from './fixtures/rest.mjs'
import { summary } from './fixtures/data.mjs'

const setup = async (count = 60) => {
  const library = createLibrary({ count, newest: 10000 })
  let scope = { profile: 'default' }
  const store = createReaderStore({ rest: library.rest, scope: () => scope, isVisible: () => true })
  await store.init()
  return { library, store, setScope: next => { scope = next; return store.setScope(next) } }
}
const ids = store => store.getState().entries.map(e => e.id)
const queries = library => library.fixture.calls.filter(c => c.bare === '/entries')

test('append scans retained IDs at most once for deduplication, exposure and lookup', async t => {
  const { store, library } = await setup(100)
  t.after(() => store.dispose())
  const first = store.getState().entries[0]
  const id = first.id
  let scans = 0
  Object.defineProperty(first, 'id', { get() { scans++; return id } })
  assert.ok(store.noteExposed(id))
  scans = 0
  library.fixture.on('/entries', { total: 3, entries: [summary(9975), summary(9975), summary(9974)] })
  await store.loadMore()
  assert.ok(store.isExposed(id))
  assert.ok(store.noteExposed(9974))
  assert.deepEqual(store.getState().entries.slice(25).map(e => e.id), [9975, 9974])
  assert.ok(scans <= 1, `scanned a retained ID ${scans} times`)
})

test('read-back updates only its own row without rescanning unrelated retained IDs', async t => {
  const { store, library } = await setup(100)
  t.after(() => store.dispose())
  await store.loadMore()
  const before = store.getState().entries
  let scans = 0
  const id = before[0].id
  Object.defineProperty(before[0], 'id', { get() { scans++; return id } })
  assert.ok(store.noteExposed(9951)) // warm the index on the appended page
  scans = 0
  await store.openClickedEntry(9951)
  assert.ok(store.noteExposed(9952))
  assert.equal(before.at(-1).status, 'unread')
  assert.equal(store.getState().entries.at(-1).status, 'read')
  assert.equal(store.getState().article.status, 'read')
  assert.deepEqual(library.writes.map(w => w.body.entry_ids), [[9951]])
  assert.equal(scans, 0)
})

test('stream appends after canonical mutation shrink; cursor follows response, preserves article, coalesces requests', async () => {
  const { store, library } = await setup()
  await store.openEntry(10000)
  for (const id of ids(store)) await store.setRead(id, true)
  library.fixture.on('/entries', q => deferred({ total: 35, entries: Array.from({ length: 25 }, (_, i) => summary(9975 - i)) }))
  const a = store.loadMore()
  const b = store.loadMore()
  assert.equal(library.fixture.pending.length, 1)
  assert.equal(new URLSearchParams(queries(library).at(-1).query).get('before_entry_id'), '9976')
  library.fixture.flush()
  await Promise.all([a, b])
  assert.equal(ids(store).length, 50)
  assert.equal(new Set(ids(store)).size, 50)
  assert.equal(store.getState().selectedId, 10000)
  assert.equal(store.getState().lastScannedCursor, 9951)
  assert.equal(store.getState().exhausted, false, 'remaining total cannot be compared to cumulative rows')
  store.dispose()
})

test('stream metadata stays <=500 and only evicts far above viewport; forward cursor survives eviction', async () => {
  const { store } = await setup(2000)
  for (let i = 0; i < 65; i++) {
    store.setListViewport(Math.max(0, store.getState().baseIndex + store.getState().entries.length - 8))
    await store.loadMore()
    assert.ok(store.getState().entries.length <= 500)
    assert.equal(new Set(ids(store)).size, ids(store).length)
  }
  assert.ok(store.getState().baseIndex > 0)
  assert.equal(store.getState().lastScannedCursor, 8351)
  store.dispose()
})

test('append failure preserves rows, stops automatic retries, explicit retry progresses; partial/empty pages terminate correctly', async () => {
  const { store, library } = await setup()
  const before = ids(store)
  library.fixture.on('/entries', () => deferred({ total: 35, entries: [] }))
  const failed = store.loadMore(); library.fixture.fail(); await failed
  assert.deepEqual(ids(store), before)
  const n = queries(library).length
  await store.loadMore(); assert.equal(queries(library).length, n)
  library.fixture.on('/entries', { total: 35, entries: [summary(9975), summary(9975), summary(9974)] })
  await store.retryLoadMore()
  assert.equal(ids(store).length, 27)
  assert.equal(store.getState().lastScannedCursor, 9974)
  assert.equal(store.getState().exhausted, false)
  library.fixture.on('/entries', { total: 0, entries: [] })
  await store.loadMore()
  assert.equal(store.getState().exhausted, true)
  store.dispose()
})

test('initial response deduplicates summaries and stops malformed empty nonterminal results with visible retry guidance', async () => {
  const { library, store } = await setup()
  library.fixture.on('/entries', { total: 5, entries: [summary(10000), summary(10000), summary(9998)] })
  await store.refresh()
  assert.equal(ids(store).length, 2)
  assert.equal(store.getState().lastScannedCursor, 9998)
  library.fixture.on('/entries', { total: 5, entries: [] })
  await store.refresh()
  // A failed refresh keeps the rows it would have replaced and reports why (0.3.3).
  assert.equal(store.getState().status, 'ready')
  assert.equal(ids(store).length, 2)
  assert.match(store.getState().refreshError, /cursor|progress/i)
  // A load that replaces the list (another view) still fails visibly in place of the rows.
  await store.setView('all')
  assert.equal(store.getState().status, 'error')
  assert.match(store.getState().error, /cursor|progress/i)
  store.dispose()
})

test('cache cap refuses eviction near viewport; write error and readback caches stay bounded', async () => {
  const { store, library } = await setup(1000)
  for (let i = 0; i < 19; i++) await store.loadMore()
  assert.equal(ids(store).length, 500)
  const count = queries(library).length
  await store.loadMore()
  assert.equal(queries(library).length, count)
  assert.equal(store.getState().baseIndex, 0)
  assert.match(store.getState().loadMoreError, /History limit/)
  store.setListViewport(492); await store.retryLoadMore()
  assert.ok(store.getState().baseIndex > 0)
  assert.equal(store.getState().entries[0].id, 9975)
  library.hooks.starred = id => ({ entry: { id, status: 'unread', starred: false }, outcome: 'mismatch' })
  for (let id = 1; id <= 700; id++) await store.setStarred(id, true)
  assert.ok(Object.keys(store.getState().writeErrors).length <= 500)
  assert.ok(store.getScrollBounds().overrides <= 256)
  store.dispose()
})

test('malformed/no-progress responses stop safely without losing cursor or rows', async () => {
  for (const entries of [[summary(9976)], [summary('not-id')], [summary(9975), summary(9973), summary(9974)], []]) {
    const { store, library } = await setup()
    library.fixture.on('/entries', { total: 20, entries })
    await store.loadMore()
    assert.equal(store.getState().lastScannedCursor, 9976)
    assert.equal(ids(store).length, 25)
    assert.ok(store.getState().loadMoreError)
    const count = queries(library).length
    await store.loadMore(); assert.equal(queries(library).length, count)
    store.dispose()
  }
})

test('stale append cannot apply or release a newer append lock across query A/B/A, refresh, scope A/B/A or dispose', async () => {
  for (const kind of ['query', 'refresh', 'scope', 'dispose']) {
    const { store, library, setScope } = await setup()
    const original = library.rest
    library.fixture.on('/entries', q => q.has('before_entry_id') ? deferred({ total: 35, entries: [summary(9975)] }) : { total: 60, entries: Array.from({ length: 25 }, (_, i) => summary(10000 - i)) })
    const old = store.loadMore()
    if (kind === 'query') { await store.setView('all'); await store.setView('unread') }
    if (kind === 'refresh') await store.refresh()
    if (kind === 'scope') { await setScope({ profile: 'b' }); await setScope({ profile: 'default' }) }
    if (kind === 'dispose') { store.dispose(); library.fixture.flush(); await old; assert.equal(ids(store).length, 25); continue }
    const newer = store.loadMore()
    library.fixture.flush(); await old
    assert.equal(store.getState().loadingMore, true)
    assert.equal(ids(store).length, 25)
    library.fixture.flush(); await newer
    assert.equal(ids(store).length, 26)
    assert.equal(store.getState().loadingMore, false)
    store.dispose()
  }
})
