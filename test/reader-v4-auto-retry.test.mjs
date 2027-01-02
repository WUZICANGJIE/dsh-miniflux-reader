/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
/**
 * An automatic read batch refused with the backend's "Nothing was changed." receipt (e.g. busy
 * upstream slots) used to drop its candidates: those rows stayed unread unless scrolled past
 * again. It is retried once, with its original proofs rechecked in full.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { internals } from './fixtures/reader.mjs'
import { createLibrary } from './fixtures/library.mjs'

const advance = async (t, ms) => {
  for (let elapsed = 0; elapsed < ms; elapsed += 100) {
    t.mock.timers.tick(Math.min(100, ms - elapsed))
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }
}
const busy = () => Object.assign(new Error('busy'), { status: 503, body: { detail: 'Nothing was changed. The Miniflux reader is busy; try again shortly.' } })

test('a busy-refused automatic batch is retried once and applied', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const library = createLibrary({ count: 5, newest: 100 })
  const puts = []
  let refuse = true
  const original = library.rest
  const rest = (path, opts = {}) => {
    if (path === '/entries/status' && opts.method === 'PUT') {
      puts.push(opts.body.entry_ids)
      if (refuse) { refuse = false; return Promise.reject(busy()) }
    }
    return original(path, opts)
  }
  const store = internals.createReaderStore({ rest, scope: { profile: 'default' }, isVisible: () => true })
  await store.init()
  store.resetScrollEvidence(true)
  for (const id of [100, 99]) store.noteExposed(id)
  store.noteScrollCrossings([100, 99], store.getState().queryGeneration)
  await advance(t, 300)
  assert.deepEqual(puts, [[100, 99]])
  assert.equal(store.getState().entries.find(e => e.id === 100).uncertain, undefined)
  await advance(t, 1700)
  assert.deepEqual(puts, [[100, 99], [100, 99]], 'the refused batch was retried')
  assert.equal(store.getState().entries.find(e => e.id === 100).status, 'read')
  assert.equal(store.getState().writeErrors[100], undefined)
  store.dispose()
})

test('a persistently refused batch is retried only once; a reset cancels the retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const reset of [false, true]) {
    const library = createLibrary({ count: 5, newest: 100 })
    const puts = []
    const original = library.rest
    const rest = (path, opts = {}) => {
      if (path === '/entries/status' && opts.method === 'PUT') { puts.push(opts.body.entry_ids); return Promise.reject(busy()) }
      return original(path, opts)
    }
    const store = internals.createReaderStore({ rest, scope: { profile: 'default' }, isVisible: () => true })
    await store.init()
    store.resetScrollEvidence(true)
    store.noteExposed(100)
    store.noteScrollCrossings([100], store.getState().queryGeneration)
    await advance(t, 300)
    if (reset) store.resetScrollEvidence(true)
    await advance(t, 3800)
    assert.equal(puts.length, reset ? 1 : 2, reset ? 'a reset kept the stale retry' : 'retried more than once')
    store.dispose()
  }
})
