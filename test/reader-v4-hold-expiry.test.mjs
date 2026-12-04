/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
/**
 * Uncertainty holds end after a fixed time (UNCERTAINTY_HOLD_MS, 10 minutes in production; a
 * short hold here) instead of only when the plugin reloads. Within the period nothing releases
 * them: not a GET, a refresh, a matching state or another write. The reader counts from when it
 * learned of the uncertainty, which is never before the backend fenced it.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { internals } from './fixtures/reader.mjs'
import { createLibrary } from './fixtures/library.mjs'

const HOLD = 300
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const unknown = () => new Error(`Error invoking remote method 'hermes:api': Error: 504: ${JSON.stringify({ detail: 'The write request ran out of time after a change may have been sent to Miniflux.' })}`)
const entry = (store, id) => store.getState().entries.find(e => e.id === id)

async function setup(options = {}) {
  const library = createLibrary({ count: 5, newest: 100 })
  const store = internals.createReaderStore({ rest: library.rest, scope: { profile: 'default' }, autoRead: 'off', isVisible: () => true, uncertaintyHoldMs: HOLD, ...options })
  await store.init()
  return { library, store }
}

test('a possibly-applied write is held for the period, then released and writable', async () => {
  const { library, store } = await setup()
  library.hooks.status = () => { throw unknown() }
  assert.equal((await store.setRead(100, true)).status, 'error')
  assert.equal(entry(store, 100).uncertain, true)
  library.hooks.status = null
  await store.refresh()
  assert.equal((await store.setRead(100, true)).status, 'uncertain', 'a refresh released the hold early')
  await wait(HOLD + 150)
  assert.equal(entry(store, 100).uncertain, undefined, 'the row still shows the hold')
  assert.equal(store.getState().writeErrors[100], undefined)
  assert.equal(store.getScrollBounds().uncertainty, 0)
  assert.equal((await store.setRead(100, true)).status, 'applied')
  store.dispose()
})

test('a flag observed in a GET is held for the period; a still-fenced backend re-flags it', async () => {
  const { library, store } = await setup()
  let flagged = true
  const original = library.rest
  const rest = async (path, opts) => {
    const body = await original(path, opts)
    if (Array.isArray(body?.entries)) body.entries = body.entries.map(e => ({ ...e, uncertain: flagged && e.id === 99 }))
    return body
  }
  const flaggedStore = internals.createReaderStore({ rest, scope: { profile: 'default' }, autoRead: 'off', isVisible: () => true, uncertaintyHoldMs: HOLD })
  await flaggedStore.init()
  store.dispose()
  assert.equal(entry(flaggedStore, 99).uncertain, true)
  await wait(HOLD + 150)
  assert.equal(entry(flaggedStore, 99).uncertain, undefined)
  await flaggedStore.refresh()
  assert.equal(entry(flaggedStore, 99).uncertain, true, 'the backend still fences it, so the reader holds it again')
  flagged = false
  await wait(HOLD + 150)
  await flaggedStore.refresh()
  assert.notEqual(entry(flaggedStore, 99).uncertain, true)
  assert.equal((await flaggedStore.setRead(99, true)).status, 'applied')
  flaggedStore.dispose()
})

test('an unknown Mark all read holds the account for the period, then releases it', async () => {
  const bulkFence = internals.createBulkFence({ holdMs: HOLD })
  const { library, store } = await setup({ bulkFence })
  library.fixture.on('/entries/mark-all-read', (query, call) => ({ scope: call.opts.body, unread_before: 3, sent: true, uncertain: true, remaining_unread: null, newer_unread: null, outcome: 'unknown' }))
  assert.equal((await store.markAllRead(store.captureMarkAll())).status, 'uncertain')
  assert.ok(store.getState().bulkHold)
  await store.refresh()
  assert.equal((await store.setRead(100, true)).status, 'uncertain', 'a refresh released the account early')
  await wait(HOLD + 150)
  assert.equal(store.getState().bulkHold, null, 'the hold banner stayed')
  assert.ok(store.captureMarkAll(), 'Mark all read stayed unavailable')
  assert.equal((await store.setRead(100, true)).status, 'applied')
  store.dispose()
  bulkFence.dispose()
})

test('production holds last ten minutes', () => {
  const fence = internals.createBulkFence()
  let at = 0
  const timed = internals.createBulkFence({ now: () => at })
  const token = { scopeKey: 'local/default' }
  assert.ok(timed.reserve(token, 'All feeds'))
  timed.hold(token, 'unknown')
  at = 10 * 60 * 1000 - 1
  assert.equal(timed.get('local/default').state, 'unknown')
  at = 10 * 60 * 1000
  assert.equal(timed.get('local/default'), null)
  fence.dispose(); timed.dispose()
})
