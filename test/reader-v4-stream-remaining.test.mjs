/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
/** The list toolbar's "N loaded · M more": M is what Miniflux reported beyond the last page. */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { internals } from './fixtures/reader.mjs'
import { createLibrary } from './fixtures/library.mjs'

test('remaining follows each page: first load, append, exhaustion', async () => {
  const library = createLibrary({ count: 60, newest: 1000 })
  const store = internals.createReaderStore({ rest: library.rest, scope: { profile: 'default' }, autoRead: 'off', isVisible: () => true })
  await store.init()
  assert.equal(store.getState().entries.length, 25)
  assert.equal(store.getState().remaining, 35)
  await store.loadMore()
  assert.equal(store.getState().entries.length, 50)
  assert.equal(store.getState().remaining, 10)
  await store.loadMore()
  assert.equal(store.getState().entries.length, 60)
  assert.equal(store.getState().remaining, 0)
  assert.equal(store.getState().exhausted, true)
  store.dispose()
})
