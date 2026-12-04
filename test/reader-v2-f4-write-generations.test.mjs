/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
/**
 * V2 slice F4 - writes are bound to the connection/profile generation they were issued under.
 *
 * ctx.rest always addresses the profile that is active NOW, so a write queued under A must
 * never be sent after a switch to B (or after A -> B -> A), and a reply that arrives after a
 * switch must not paint the new generation.
 */
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

import { resetFixture } from './fixtures/reader.mjs'

import { internals } from './fixtures/reader.mjs'
import { createLibrary, writeCalls } from './fixtures/library.mjs'

const A = { connectionId: null, profile: 'default' }
const B = { connectionId: 'remote-1', profile: 'default' }

async function flushAll(library) {
  while (library.fixture.pending.length) {
    library.fixture.flush()
    await new Promise(resolve => setTimeout(resolve, 0))
  }
}

describe('V2 F4 write generations', () => {
  let library
  let live
  let store

  beforeEach(async () => {
    resetFixture()
    library = createLibrary({ count: 5, newest: 100 })
    live = A
    store = internals.createReaderStore({ rest: library.rest, scope: () => live, isVisible: () => true })
    await store.init()
  })

  it('a reply arriving after a connection switch is not applied to the new scope', async () => {
    library.hold.status = true
    const write = store.setRead(100, true)
    live = B
    await store.setScope(B)
    await flushAll(library)
    await write
    const state = store.getState()
    assert.deepEqual(state.pending, {})
    assert.deepEqual(state.writeErrors, {})
    assert.ok(!state.entries.some(entry => entry.id === 100 && entry.status === 'read'))
  })

  it('a queued write is dropped, not sent, after a switch', async () => {
    library.hold.status = true
    const first = store.setRead(100, true)
    const second = store.setRead(99, true)
    await new Promise(resolve => setTimeout(resolve, 0)) // the first write is now on the wire
    assert.equal(library.fixture.pending.length, 1)
    live = B
    await store.setScope(B)
    await flushAll(library)
    await Promise.all([first, second])
    assert.deepEqual(writeCalls(library.fixture).map(call => call.opts.body.entry_ids), [[100]],
      'a write queued under A was sent after switching to B')
  })

  it('A -> B -> A: a write queued in the first A generation is not sent in the second', async () => {
    library.hold.status = true
    const first = store.setRead(100, true)
    const queued = store.setStarred(99, true)
    await new Promise(resolve => setTimeout(resolve, 0)) // the first write is now on the wire
    live = B
    await store.setScope(B)
    live = A
    await store.setScope(A)
    await flushAll(library)
    await Promise.all([first, queued])
    assert.deepEqual(writeCalls(library.fixture).map(call => call.bare), ['/entries/status'])
  })

  it('A -> B -> A: an error from the first generation is not shown in the second', async () => {
    library.hold.status = true
    library.hooks.status = () => {
      throw Object.assign(new Error('x'), { body: { detail: 'stale failure' } })
    }
    const write = store.setRead(100, true)
    await store.setScope(B)
    await store.setScope(A)
    library.hooks.status = null
    await flushAll(library)
    await write
    assert.deepEqual(store.getState().writeErrors, {})
  })

  it('a write is not sent while the live app scope differs from the store scope', async () => {
    live = B // the app switched; the watcher has not told the store yet
    const result = await store.setRead(100, true)
    assert.equal(result.status, 'stale')
    assert.deepEqual(writeCalls(library.fixture), [])
  })

  it('a list read that started before a write cannot resurrect the pre-write state', async () => {
    library.fixture.on('/entries', () => ({ __defer: true, value: { total: 1, entries: [{ id: 100, status: 'unread', starred: false, title: 'x' }] } }))
    const refresh = store.refresh()
    await store.setRead(100, true)
    library.fixture.flush()
    await refresh
    assert.equal(store.getState().entries.find(entry => entry.id === 100).status, 'read')
  })

  it('write requests are bounded; excess clicks are refused visibly, not queued', async () => {
    library.hold.status = true
    const writes = []
    for (let i = 0; i < internals.MAX_QUEUED_WRITES + 2; i += 1) writes.push(store.setRead(100 - (i % 5), i % 2 === 0))
    const refused = (await Promise.race([Promise.all(writes.slice(-2)), new Promise(r => setTimeout(() => r(null), 20))]))
    assert.ok(refused && refused.every(r => r.status === 'busy'))
    await flushAll(library)
    await Promise.all(writes)
  })

  it('malformed ids and values never produce a request', async () => {
    for (const [id, value] of [['100; drop', true], [0, true], [-1, true], [1.5, true], [100, 'true'], [100, 1]]) {
      assert.equal((await store.setRead(id, value)).status, 'refused')
      assert.equal((await store.setStarred(id, value)).status, 'refused')
    }
    assert.deepEqual(writeCalls(library.fixture), [])
  })
})
