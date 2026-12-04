/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { internals } from './fixtures/reader.mjs'
const A = { connectionId: 'local', profile: 'default' }
const B = { connectionId: 'remote', profile: 'default' }
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
const ready = path => path === '/status' ? { configured: true } : path === '/categories' ? { categories: [] } : path === '/feeds' ? { feeds: [] } : { entries: [], total: 0 }
test('reset completion from earlier A cannot restart init after A-B-A', async () => {
  const first = deferred(); let resets = 0; let statuses = 0
  const store = internals.createReaderStore({ scope: A, rest: async path => {
    if (path === '/reset') return ++resets === 1 ? first.promise : {}
    if (path === '/status') statuses++
    return ready(path)
  } })
  const old = store.setScope(B)
  await store.setScope(A)
  await store.setScope(B)
  const before = statuses
  first.resolve({}); await old
  assert.equal(statuses, before, 'old reset triggered a new init under repeated scope key')
})
test('new same-scope init invalidates children of the older init', async () => {
  const categories = deferred(); let configured = true
  const store = internals.createReaderStore({ scope: A, rest: async path => {
    if (path === '/status') return { configured }
    if (path === '/categories') return categories.promise
    return ready(path)
  } })
  const old = store.init(); await Promise.resolve(); await Promise.resolve()
  configured = false; await store.init()
  categories.resolve({ categories: [{ id: 7, title: 'STALE' }] }); await old
  assert.equal(store.getState().status, 'unconfigured')
  assert.deepEqual(store.getState().categories, [], 'old init repopulated unconfigured page')
})
test('unconfigured re-init rejects an in-flight article from the same scope', async () => {
  const reply = deferred()
  const store = internals.createReaderStore({ scope: A, rest: async path => path.startsWith('/entries/') ? reply.promise : { configured: false } })
  const opening = store.openEntry(101)
  await store.init()
  reply.resolve({ id: 101, title: 'Stale', content: '<p>Stale</p>' }); await opening
  assert.equal(store.getState().article, null)
  assert.equal(store.getState().articleStatus, 'idle')
})
