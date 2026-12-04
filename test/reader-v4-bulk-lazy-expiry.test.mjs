/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { internals } from './fixtures/reader.mjs'
import { createLibrary } from './fixtures/library.mjs'

// Advancing the clock does not run timers: model a throttled background release callback.
function clock(t) {
  let at = 0, sequence = 0
  const timers = new Map()
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => {
    const id = ++sequence
    timers.set(id, { fn, at: at + ms })
    return id
  })
  t.mock.method(globalThis, 'clearTimeout', id => timers.delete(id))
  return {
    now: () => at,
    set: value => { at = value },
    run: () => {
      for (const [id, timer] of [...timers]) if (timer.at <= at) {
        timers.delete(id)
        timer.fn()
      }
    }
  }
}

for (const trigger of ['capture', 'timer']) test(`${trigger}-first expiry clears the store hold exactly once, including Refresh`, async t => {
  const time = clock(t)
  const fence = internals.createBulkFence({ holdMs: 100, now: time.now })
  const library = createLibrary({ count: 5, newest: 100 })
  const store = internals.createReaderStore({ rest: library.rest, scope: { profile: 'default' }, bulkFence: fence, now: time.now, isVisible: () => true })
  t.after(() => { store.dispose(); fence.dispose() })
  await store.init()
  library.fixture.on('/entries/mark-all-read', (query, call) => ({ scope: call.opts.body, unread_before: 3, sent: true, uncertain: true, remaining_unread: null, newer_unread: null, outcome: 'unknown' }))
  assert.equal((await store.markAllRead(store.captureMarkAll())).status, 'uncertain')
  assert.ok(store.getState().bulkHold)
  let notifications = 0
  fence.subscribe(() => { notifications++; assert.equal(fence.get(store.getState().scopeKey), null) })
  time.set(99)
  assert.equal(store.captureMarkAll(), null)
  await store.refresh()
  assert.ok(store.getState().bulkHold, 'Refresh released the hold early')
  assert.equal(notifications, 0)
  time.set(100)
  if (trigger === 'capture') assert.ok(store.captureMarkAll())
  else time.run()
  assert.equal(store.getState().bulkHold, null, 'expiry failed to publish to the mounted store')
  assert.equal(notifications, 1)
  time.run()
  await store.refresh()
  assert.equal(store.getState().bulkHold, null)
  assert.equal(notifications, 1, 'late timer repeated the release notification')
  assert.equal((await store.setRead(100, true)).status, 'applied')
})

test('lazy expiry publishes after deletion and rechecks a reentrant same-account reservation', t => {
  const time = clock(t)
  const fence = internals.createBulkFence({ capacity: 1, holdMs: 100, now: time.now })
  t.after(() => fence.dispose())
  const old = { scopeKey: 'A' }, replacement = { scopeKey: 'A' }, outer = { scopeKey: 'A' }
  assert.ok(fence.reserve(old, 'old'))
  fence.hold(old, 'unknown')
  const states = []
  fence.subscribe(() => {
    const current = fence.get('A') // reentrant read must not recurse or return the removed entry
    states.push(current?.state || 'released')
    if (!current) assert.ok(fence.reserve(replacement, 'replacement'))
  })
  time.set(100)
  assert.equal(fence.reserve(outer, 'outer'), false, 'outer reserve overwrote a listener reservation')
  assert.equal(fence.get('A').token, replacement)
  assert.deepEqual(states, ['released', 'pending'])
  time.run()
  assert.equal(fence.get('A').token, replacement, 'old release timer removed the replacement')
  assert.deepEqual(states, ['released', 'pending'])
})

test('a reentrant listener consuming capacity prevents an outer reservation', t => {
  const time = clock(t)
  const fence = internals.createBulkFence({ capacity: 1, holdMs: 100, now: time.now })
  t.after(() => fence.dispose())
  const old = { scopeKey: 'A' }, replacement = { scopeKey: 'B' }
  assert.ok(fence.reserve(old, 'old'))
  fence.hold(old, 'unknown')
  fence.subscribe(() => {
    if (fence.size() === 0) assert.ok(fence.reserve(replacement, 'replacement'))
  })
  time.set(100)
  assert.equal(fence.reserve({ scopeKey: 'A' }, 'outer'), false)
  assert.equal(fence.get('B').token, replacement)
  assert.equal(fence.size(), 1)
  time.run()
  assert.equal(fence.size(), 1)
})

test('pending and unexpired unknown entries retain bounded capacity without early release', t => {
  const time = clock(t)
  const fence = internals.createBulkFence({ capacity: 2, holdMs: 100, now: time.now })
  t.after(() => fence.dispose())
  const pending = { scopeKey: 'A' }, unknown = { scopeKey: 'B' }
  assert.ok(fence.reserve(pending, 'pending'))
  assert.ok(fence.reserve(unknown, 'unknown'))
  fence.hold(unknown, 'unknown')
  time.set(99)
  assert.equal(fence.get('A').state, 'pending')
  assert.equal(fence.get('B').state, 'unknown')
  assert.equal(fence.reserve({ scopeKey: 'C' }, 'full'), false)
  assert.equal(fence.size(), 2)
  time.set(100)
  assert.equal(fence.get('B'), null)
  assert.equal(fence.get('A').state, 'pending')
  assert.ok(fence.reserve({ scopeKey: 'C' }, 'available'))
  assert.equal(fence.size(), 2)
})
