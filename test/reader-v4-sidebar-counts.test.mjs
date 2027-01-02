/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
/**
 * Sidebar unread counts follow reading. Collections used to be read only on first load, so the
 * counts stayed at their opening values however much was read, even after Refresh.
 * The backend already drops its cached collections on every write; the reader re-reads them
 * once read writes go quiet, on Refresh and after Mark all read, and never blanks them on failure.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { internals } from './fixtures/reader.mjs'
import { createLibrary } from './fixtures/library.mjs'

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
const QUIET = 1700 // just past COUNTS_REFRESH_DELAY

async function setup() {
  const library = createLibrary({ count: 5, newest: 100 })
  let unread = 5
  let failCounts = false
  library.fixture.on('/categories', () => {
    if (failCounts) throw new Error('synthetic categories failure')
    return { categories: [{ id: 22, title: 'Tech', unread_count: unread, feed_count: 1 }] }
  })
  const store = internals.createReaderStore({ rest: library.rest, scope: { profile: 'default' }, autoRead: 'off', isVisible: () => true })
  await store.init()
  const countReads = () => library.fixture.calls.filter(c => c.bare === '/categories').length
  return { library, store, countReads, setUnread: n => { unread = n }, setFail: v => { failCounts = v } }
}

test('read writes re-read counts once, after they go quiet', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { store, countReads, setUnread } = await setup()
  assert.equal(countReads(), 1)
  setUnread(3)
  await store.setRead(100, true)
  await store.setRead(99, true)
  t.mock.timers.tick(200)
  await flush()
  assert.equal(countReads(), 1, 'counts re-read before the writes went quiet')
  t.mock.timers.tick(QUIET)
  await flush()
  assert.equal(countReads(), 2, 'two quick writes coalesce into one re-read')
  assert.equal(store.getState().categories[0].unread_count, 3)
  store.dispose()
})

test('star writes do not re-read counts; Refresh does', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { store, countReads, setUnread } = await setup()
  await store.setStarred(100, true)
  t.mock.timers.tick(QUIET)
  await flush()
  assert.equal(countReads(), 1)
  setUnread(4)
  await store.refresh()
  await flush()
  assert.equal(countReads(), 2)
  assert.equal(store.getState().categories[0].unread_count, 4)
  store.dispose()
})

test('a failed re-read keeps the shown counts; dispose cancels a pending re-read', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { store, countReads, setFail } = await setup()
  setFail(true)
  await store.refresh()
  await flush()
  assert.equal(countReads(), 2)
  assert.equal(store.getState().categories.length, 1, 'a failed re-read blanked the sidebar')
  assert.equal(store.getState().feeds.length, 2)
  setFail(false)
  await store.setRead(100, true)
  store.dispose()
  t.mock.timers.tick(QUIET)
  await flush()
  assert.equal(countReads(), 2, 'a disposed store re-read counts')
})

test('a feed-counter failure retains the last feed counts, including hidden-feed exclusions', async () => {
  const library = createLibrary({ count: 5, newest: 100 })
  library.fixture.on('/feeds', { feeds: [
    { id: 42, category_id: 22, title: 'Visible', unread_count: 3 },
    { id: 43, category_id: 22, title: 'Hidden', unread_count: 2, hide_globally: true },
  ] })
  const store = internals.createReaderStore({ rest: library.rest, autoRead: 'off' })
  try {
    await store.init()
    const before = store.getState().feeds
    assert.equal(internals.totalUnreadOf(store.getState().categories, before), 3)
    library.fixture.on('/feeds', () => { throw new Error('Synthetic counter failure') })
    await store.refresh()
    await flush()
    assert.deepEqual(store.getState().feeds, before)
    assert.equal(internals.totalUnreadOf(store.getState().categories, store.getState().feeds), 3)
  } finally { store.dispose() }
})
