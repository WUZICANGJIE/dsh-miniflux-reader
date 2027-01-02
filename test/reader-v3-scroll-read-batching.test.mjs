/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
import assert from 'node:assert/strict'
import { test, beforeEach, afterEach, mock } from 'node:test'
import { createReaderStore } from './fixtures/reader.mjs'
import { createLibrary } from './fixtures/library.mjs'
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }
const delay = async (ms = 180) => { await flush(); mock.timers.tick(ms); await flush() }
beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }))
afterEach(() => mock.timers.reset())
async function setup(count = 200) {
  const l = createLibrary({ count, newest: 10000 })
  let visible = true
  const s = createReaderStore({ rest: l.rest, scope: { profile: 'default' }, isVisible: () => visible })
  await s.init()
  for (let i = 0; i < 5; i++) await s.loadMore()
  s.resetScrollEvidence(true)
  return { s, l, hide: () => { visible = false } }
}
const offer = (s, ids) => { ids.forEach(id => s.noteExposed(id)); s.noteScrollCrossings(ids, s.getState().queryGeneration) }

test('crossing extra unexposed rows adds no visibility probes', async t => {
  const { s } = await setup()
  t.after(() => s.dispose())
  const ids = s.getState().entries.map(entry => entry.id)
  function probeCount(crossed) {
    s.resetScrollEvidence(true)
    s.noteExposed(ids[0])
    let probes = 0
    const release = s.registerListVisibility(() => { probes++; return true })
    s.noteScrollCrossings(crossed, s.getState().queryGeneration)
    release()
    assert.equal(s.getScrollBounds().candidates, 1)
    return probes
  }
  assert.equal(probeCount(ids), probeCount([ids[0]]))
})

test('automatic batching coalesces <=25 IDs with one queued/inflight batch and <=100 backlog; overload refuses', async () => {
  const { s, l } = await setup()
  l.hold.status = true
  const ids = s.getState().entries.map(e => e.id)
  offer(s, ids)
  assert.equal(s.getScrollBounds().candidates, 100)
  assert.ok(s.getState().autoReadPaused)
  await delay()
  assert.equal(l.fixture.pending.length, 1)
  assert.equal(l.writes[0].body.entry_ids.length, 25)
  assert.equal(s.getScrollBounds().automaticBatches, 1)
  await delay(); assert.equal(l.writes.length, 1)
  l.hold.status = false; l.fixture.flush()
  await delay(); await delay(); await delay()
  assert.equal(l.writes.length, 4)
  assert.ok(l.writes.every(w => w.body.entry_ids.length <= 25))
  assert.equal(new Set(l.writes.flatMap(w => w.body.entry_ids)).size, 100)
  s.dispose()
})

test('dispatch rechecks manual unread, pending/uncertain, visibility and query; unknown write is never retried', async () => {
  const { s, l } = await setup()
  l.hold.starred = true
  const barrier = s.setStarred(9995, true)
  await flush()
  offer(s, [10000, 9999])
  await delay()
  const manual = s.setRead(10000, false)
  l.hold.starred = false; l.fixture.flush(); await barrier; await manual
  assert.deepEqual(l.writes.filter(w => w.kind === 'status').map(w => w.body), [
    { entry_ids: [9999], status: 'read' }, { entry_ids: [10000], status: 'unread' }
  ])
  offer(s, [10000]); await delay()
  assert.equal(l.server.get(10000).status, 'unread')
  l.fixture.on('/entries/status', () => Promise.reject(new Error('unknown')))
  offer(s, [9998]); await delay()
  assert.equal(s.getState().entries.find(e => e.id === 9998).uncertain, true)
  const sent = l.fixture.calls.filter(c => c.method === 'PUT').length
  offer(s, [9998]); await delay()
  assert.equal(l.fixture.calls.filter(c => c.method === 'PUT').length, sent)
  s.dispose()
})

test('manual intent safety capacity does not forget explicit unread, pauses auto; existing intents still usable, excess new intents refused', async () => {
  const { s, l } = await setup(1000)
  for (let i = 0; i < 512; i++) await s.setRead(10000 - i, false)
  assert.equal(s.getScrollBounds().intents, 512)
  assert.equal(s.getScrollBounds().suppressed, 512)
  assert.match(s.getState().autoReadPaused, /limit reached/)
  assert.equal((await s.setRead(9000, false)).status, 'busy')
  assert.equal((await s.setRead(10000, true)).status, 'applied')
  assert.equal(s.getScrollBounds().intents, 512)
  const n = l.writes.length
  offer(s, [9999]); await delay(); assert.equal(l.writes.length, n)
  await s.refresh()
  assert.equal(s.getScrollBounds().intents, 512)
  s.dispose()
})

test('hidden/resize/filter/dispose/Off cancels a batch already queued but not dispatched behind a manual barrier', async () => {
  for (const action of ['hidden', 'resize', 'filter', 'dispose', 'off']) {
    const { s, l, hide } = await setup()
    l.hold.starred = true
    const barrier = s.setStarred(9995, true)
    await flush()
    offer(s, [10000]); await delay()
    if (action === 'hidden') hide()
    if (action === 'resize') s.resetScrollEvidence(true)
    if (action === 'filter') await s.selectFeed(42)
    if (action === 'dispose') s.dispose()
    if (action === 'off') s.setAutoRead('off')
    l.hold.starred = false; l.fixture.flush(); await barrier
    await delay()
    assert.deepEqual(l.writes.map(w => w.kind), ['starred'], action)
    s.dispose()
  }
})
