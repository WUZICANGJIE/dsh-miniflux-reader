/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { internals } from './fixtures/reader.mjs'
import { createLibrary } from './fixtures/library.mjs'

const defer = () => { let resolve, reject; const promise = new Promise((r, j) => { resolve = r; reject = j }); return { promise, resolve, reject } }
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
async function setup({ count = 60, newest = 1000, autoRead = 'off' } = {}) {
  const l = createLibrary({ count, newest }), flags = new Set(), gates = new Map(), puts = []
  let scope = { profile: 'default', connectionId: 'A' }, listFlag = false, putGate = null
  const rest = async (path, opts) => {
    if (opts?.method === 'PUT') {
      puts.push({ path, body: opts.body })
      if (putGate) await putGate.promise
    } else if (gates.has(path)) await gates.get(path).promise
    const body = await l.rest(path, opts)
    if (!opts?.method || opts.method === 'GET') {
      if (body.id) return { ...body, uncertain: flags.has(body.id) }
      if (Array.isArray(body.entries)) return { ...body, entries: body.entries.map(e => ({ ...e, uncertain: listFlag && flags.has(e.id) })) }
    }
    return body
  }
  const s = internals.createReaderStore({ rest, scope: () => scope, autoRead, isVisible: () => true })
  await s.init()
  return { l, s, flags, gates, puts, listFlags: value => { listFlag = value }, holdPut: value => { putGate = value }, changeScope: async connectionId => { scope = { ...scope, connectionId }; await s.setScope(scope) } }
}

for (const source of ['detail', 'list']) test(`${source} observed hold survives close, false-flag refresh, false-flag detail and rejects future mutation paths`, async () => {
  const d = await setup(), { s } = d
  d.flags.add(1000)
  if (source === 'detail') await s.openEntry(1000)
  else { d.listFlags(true); await s.refresh() }
  s.closeArticle(); d.flags.clear(); d.listFlags(false); await s.refresh(); await s.openEntry(1000)
  assert.equal(s.getState().entries.find(e => e.id === 1000).uncertain, true)
  assert.equal(s.getState().article.uncertain, true)
  assert.equal((await s.openClickedEntry(1000)).status, 'uncertain')
  assert.equal((await s.setRead(1000, true)).status, 'uncertain')
  assert.equal((await s.setRead(1000, false)).status, 'uncertain')
  assert.equal((await s.setStarred(1000, true)).status, 'uncertain')
  s.closeArticle(); await s.openClickedEntry(999)
  assert.deepEqual(d.puts.map(p => p.body), [{ entry_ids: [999], status: 'read' }])
  assert.equal(d.l.server.get(1000).status, 'unread'); assert.equal(d.l.server.get(999).status, 'read')
  s.dispose()
})

for (const action of ['select-B', 'close', 'refresh']) test(`same-scope late detail flag after ${action} fences queued A but permits B`, async () => {
  const d = await setup(), { s } = d, detail = defer(), write = defer()
  d.flags.add(1000); d.gates.set('/entries/1000', detail); d.holdPut(write)
  const occupying = s.setStarred(998, true); await flush()
  const a = s.openClickedEntry(1000); await flush()
  if (action === 'select-B') await s.openEntry(999)
  if (action === 'close') s.closeArticle()
  if (action === 'refresh') await s.refresh()
  detail.resolve(); await flush()
  const b = s.openClickedEntry(999); await flush()
  d.holdPut(null); write.resolve(); await Promise.all([occupying, a, b])
  assert.deepEqual(d.puts.map(p => p.body), [{ starred: true }, { entry_ids: [999], status: 'read' }])
  assert.equal(s.getState().entries.find(e => e.id === 1000).uncertain, true)
  assert.equal(d.l.server.get(999).status, 'read'); s.dispose()
})

test('late flagged list in the same scope survives a newer false-flag list', async () => {
  const d = await setup(), { s } = d, gate = defer()
  // Snapshot the first response before delaying its delivery, not its DTO construction.
  const source = createLibrary({ count: 3, newest: 1000 }); let delayed = false, saved
  const rest = async (path, opts) => {
    const body = await source.rest(path, opts)
    if (path.startsWith('/entries?') && delayed) { delayed = false; saved = body; await gate.promise; return { ...saved, entries: saved.entries.map(e => ({ ...e, uncertain: e.id === 1000 })) } }
    return body
  }
  const store = internals.createReaderStore({ rest, scope: { profile: 'default' }, autoRead: 'off' }); await store.init()
  delayed = true; const old = store.refresh(); await flush(); await store.refresh(); gate.resolve(); await old
  assert.equal((await store.setStarred(1000, true)).status, 'uncertain')
  assert.equal((await store.setStarred(999, true)).status, 'applied'); store.dispose(); s.dispose()
})

test('old-scope ABA detail flag is ignored while new-scope A and B remain writable', async () => {
  const d = await setup(), { s } = d, gate = defer()
  d.flags.add(1000); d.gates.set('/entries/1000', gate); const old = s.openEntry(1000); await flush()
  await d.changeScope('B'); await d.changeScope('A'); gate.resolve(); await old
  assert.equal(s.getScrollBounds().uncertainty, 0)
  d.flags.clear(); d.gates.clear(); await s.openClickedEntry(1000); await s.openClickedEntry(999)
  assert.deepEqual(d.puts.map(p => p.body.entry_ids), [[1000], [999]]); s.dispose()
})

test('observed detail hold survives list false flags and excludes scroll auto-read without blocking B', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const d = await setup({ autoRead: 'scroll' }), { s } = d
  d.flags.add(1000); await s.openEntry(1000); s.closeArticle(); d.flags.clear(); await s.refresh()
  s.resetScrollEvidence(true); s.noteExposed(1000); s.noteExposed(999)
  s.noteScrollCrossings([1000, 999], s.getState().queryGeneration)
  t.mock.timers.tick(200); await flush()
  assert.deepEqual(d.puts.map(p => p.body.entry_ids), [[999]])
  assert.equal(d.l.server.get(1000).status, 'unread'); assert.equal(d.l.server.get(999).status, 'read'); s.dispose()
})

test('flag observation does not promote detail GET status/starred into canonical mutation readback', async () => {
  const d = await setup(), { s } = d
  d.flags.add(1000); d.l.server.get(1000).status = 'read'; d.l.server.get(1000).starred = true
  await s.openEntry(1000)
  assert.equal(s.getState().article.status, 'read'); assert.equal(s.getState().article.starred, true)
  assert.equal(s.getState().entries.find(e => e.id === 1000).status, 'unread')
  assert.equal(s.getState().entries.find(e => e.id === 1000).starred, false)
  assert.equal(s.getState().entries.find(e => e.id === 1000).uncertain, true)
  assert.equal(s.getScrollBounds().overrides, 0); assert.equal(d.puts.length, 0); s.dispose()
})

test('257 GET flags keep the actual non-evicting hold set bounded and visibly pause all further writes', async () => {
  const d = await setup({ count: 400 }), { s } = d
  for (let id = 1000; id >= 744; id--) { d.flags.add(id); await s.openEntry(id); assert.ok(s.getScrollBounds().uncertainty <= 256) }
  assert.equal(s.getScrollBounds().uncertainty, 256)
  assert.match(s.getState().autoReadPaused, /uncertainty.*capacity|capacity.*uncertainty/i)
  s.closeArticle(); d.flags.clear(); await s.refresh()
  assert.equal((await s.setStarred(1000, true)).status, 'uncertain')
  assert.equal((await s.setStarred(700, true)).status, 'busy')
  assert.equal((await s.openClickedEntry(999)).status, 'uncertain')
  assert.equal(d.puts.length, 0)
  await d.changeScope('B'); assert.equal(s.getScrollBounds().uncertainty, 0)
  assert.equal(s.getState().autoReadPaused, null)
  assert.equal((await s.setStarred(700, true)).status, 'applied'); s.dispose()
})

for (const rejected of [false, true]) test(`GET flag capacity race reserves an already-dispatched write; rejected=${rejected}`, async () => {
  const d = await setup({ count: 400 }), { s } = d, gate = defer()
  for (let id = 1000; id >= 746; id--) { d.flags.add(id); await s.openEntry(id) }
  assert.equal(s.getScrollBounds().uncertainty, 255)
  d.holdPut(gate); const write = s.setStarred(700, true); await flush()
  d.flags.add(745); await s.openEntry(745)
  assert.match(s.getState().autoReadPaused, /uncertainty.*capacity|capacity.*uncertainty/i)
  assert.equal(s.getScrollBounds().uncertainty, 255, 'the dispatched target already owns the remaining slot')
  d.holdPut(null); if (rejected) gate.reject(new Error('Failed to fetch')); else gate.resolve()
  assert.equal((await write).status, rejected ? 'error' : 'applied')
  assert.equal(s.getScrollBounds().uncertainty, rejected ? 256 : 255)
  d.flags.clear(); s.closeArticle(); await s.refresh()
  assert.equal((await s.setStarred(1000, true)).status, 'uncertain')
  assert.equal((await s.setRead(745, true)).status, 'busy', 'overflow evidence cannot be silently forgotten after canonical success or failure')
  assert.equal((await s.openClickedEntry(999)).status, 'uncertain')
  assert.equal((await s.setStarred(699, true)).status, 'busy'); assert.equal(d.puts.length, 1); s.dispose()
})

test('in-flight status batch and new GET flags share the 256-slot budget before transport rejection', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const d = await setup({ count: 500, autoRead: 'scroll' }), { s } = d, gate = defer()
  for (let id = 950; id >= 701; id--) { d.flags.add(id); await s.openEntry(id) }
  assert.equal(s.getScrollBounds().uncertainty, 250)
  s.resetScrollEvidence(true)
  d.holdPut(gate); for (let id = 1000; id >= 996; id--) s.noteExposed(id)
  s.noteScrollCrossings([1000, 999, 998, 997, 996], s.getState().queryGeneration)
  t.mock.timers.tick(200); await flush(); assert.deepEqual(d.puts[0].body.entry_ids, [1000, 999, 998, 997, 996])
  for (const id of [700, 699]) { d.flags.add(id); await s.openEntry(id) }
  assert.equal(s.getScrollBounds().uncertainty, 251)
  assert.match(s.getState().autoReadPaused, /uncertainty.*capacity|capacity.*uncertainty/i)
  d.holdPut(null); gate.reject(new Error('Failed to fetch')); await flush()
  assert.equal(s.getScrollBounds().uncertainty, 256)
  assert.equal((await s.setStarred(1000, true)).status, 'uncertain')
  assert.equal((await s.setStarred(950, true)).status, 'uncertain')
  assert.equal((await s.setStarred(698, true)).status, 'busy'); assert.equal(d.puts.length, 1); s.dispose()
})

for (const rejected of [false, true]) test(`uncertainty notification cannot reentrantly carry old mutation evidence into a new scope; rejected=${rejected}`, async () => {
  const d = await setup(), { s } = d
  d.l.hooks.starred = id => {
    if (rejected) throw new Error('Failed to fetch')
    return { entry: { id, status: 'unread', starred: true }, outcome: 'applied', uncertain: true }
  }
  let changed, acted = false
  s.subscribe(state => {
    if (acted || state.entries.find(e => e.id === 1000)?.uncertain !== true) return
    acted = true; changed = d.changeScope('B')
  })
  await s.setStarred(1000, true); await changed; await flush()
  assert.ok(acted); assert.equal(s.getScrollBounds().uncertainty, 0); assert.equal(s.getScrollBounds().overrides, 0)
  assert.notEqual(s.getState().entries.find(e => e.id === 1000).uncertain, true)
  assert.equal(s.getState().writeErrors[1000], undefined); s.dispose()
})

test('GET hold on an already-dispatched target survives later unflagged canonical success, while B still succeeds', async () => {
  const d = await setup(), { s } = d, gate = defer()
  d.holdPut(gate); const write = s.setStarred(1000, true); await flush()
  d.flags.add(1000); await s.openEntry(1000); d.flags.clear(); d.holdPut(null); gate.resolve(); await write
  assert.equal(s.getState().entries.find(e => e.id === 1000).uncertain, true)
  s.closeArticle(); await s.refresh(); await s.openEntry(1000)
  assert.equal(s.getState().article.uncertain, true); assert.equal((await s.setRead(1000, true)).status, 'uncertain')
  assert.equal((await s.setStarred(999, true)).status, 'applied'); assert.equal(d.puts.length, 2); s.dispose()
})

test('a queued automatic status batch drops newly flagged A but still sends unrelated B', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const d = await setup({ autoRead: 'scroll' }), { s } = d, gate = defer()
  d.holdPut(gate); const occupying = s.setStarred(998, true); await flush()
  s.resetScrollEvidence(true); s.noteExposed(1000); s.noteExposed(999)
  s.noteScrollCrossings([1000, 999], s.getState().queryGeneration)
  t.mock.timers.tick(200); await flush()
  d.flags.add(1000); await s.openEntry(1000)
  d.holdPut(null); gate.resolve(); await occupying; await flush()
  assert.deepEqual(d.puts.map(p => p.body), [{ starred: true }, { entry_ids: [999], status: 'read' }])
  assert.equal(d.l.server.get(1000).status, 'unread'); assert.equal(d.l.server.get(999).status, 'read'); s.dispose()
})
