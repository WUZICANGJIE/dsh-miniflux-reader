/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
/** Slice F2 — the reader store's first load: GET-only, bounded, with real state transitions. */
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

import { composerCalls, resetFixture } from './fixtures/reader.mjs'

import { internals } from './fixtures/reader.mjs'
import * as data from './fixtures/data.mjs'
import { createRestFixture, deferred, until } from './fixtures/rest.mjs'

const configured = fixture =>
  fixture
    .on('/status', { configured: true, base_url: 'https://rss.example.test' })
    .on('/categories', { categories: data.categories })
    .on('/feeds', { feeds: data.feeds })

describe('F2 first load', () => {
  let fixture
  let store

  beforeEach(() => {
    resetFixture()
    fixture = createRestFixture()
    store = null
  })

  const makeStore = () => internals.createReaderStore({ rest: fixture.rest, scope: () => ({ connectionId: null, profile: 'default' }) })

  it('starts idle with no content and no request', () => {
    store = makeStore()
    const state = store.getState()
    assert.equal(state.status, 'idle')
    assert.deepEqual(state.entries, [])
    assert.equal(state.total, 0)
    assert.deepEqual(fixture.calls, [])
  })

  it('loads status, categories, feeds and the first page of entries', async () => {
    configured(fixture).on('/entries', () => data.page([101, 102], 2))
    store = makeStore()
    await store.init()
    const state = store.getState()
    assert.equal(state.status, 'ready')
    assert.deepEqual(state.categories.map(c => c.id), [22, 23])
    assert.deepEqual(state.feeds.map(f => f.id), [42, 43])
    assert.deepEqual(state.entries.map(e => e.id), [101, 102])
    assert.equal(state.total, 2)
  })

  it('asks the backend for the unread view with a bounded page size', async () => {
    configured(fixture).on('/entries', () => data.page([101]))
    store = makeStore()
    await store.init()
    const entriesCall = fixture.calls.find(call => call.bare === '/entries')
    const query = new URLSearchParams(entriesCall.query)
    assert.equal(query.get('view'), 'unread')
    // v2: the first page carries no cursor (and no offset: pages are id cursors).
    assert.equal(query.get('before_entry_id'), null)
    assert.equal(query.get('offset'), null)
    const limit = Number(query.get('limit'))
    assert.ok(limit > 0 && limit <= 100, `page size ${limit} is not bounded`)
  })

  it('never issues anything but a GET', async () => {
    configured(fixture).on('/entries', () => data.page([101]))
    store = makeStore()
    await store.init()
    assert.deepEqual(fixture.methods(), ['GET'])
    for (const call of fixture.calls) {
      assert.equal(call.opts.body, undefined)
    }
  })

  it('stays inside its own plugin namespace (relative paths only)', async () => {
    configured(fixture).on('/entries', () => data.page([101]))
    store = makeStore()
    await store.init()
    for (const path of fixture.paths()) {
      assert.ok(path.startsWith('/'), `${path} is not a namespace-relative path`)
      assert.ok(!path.includes('..'), `${path} contains traversal`)
      assert.ok(!/^https?:/i.test(path), `${path} is an absolute URL`)
    }
  })

  it('makes no AI or composer call while loading', async () => {
    configured(fixture).on('/entries', () => data.page([101]))
    store = makeStore()
    await store.init()
    assert.deepEqual(composerCalls, [])
  })

  it('reports a loading state while the first page is in flight', async () => {
    configured(fixture).on('/entries', () => deferred(data.page([101])))
    store = makeStore()
    const seen = []
    store.subscribe(state => seen.push(state.status))
    const done = store.init()
    assert.equal(store.getState().status, 'loading')
    await until(() => fixture.pending.length > 0, 'the entries request to be in flight')
    assert.equal(store.getState().status, 'loading')
    fixture.flush()
    await done
    assert.equal(store.getState().status, 'ready')
    assert.ok(seen.includes('loading'), 'subscribers never saw the loading state')
  })

  it('reports an empty view as ready-with-nothing, not as an error', async () => {
    configured(fixture).on('/entries', () => data.page([], 0))
    store = makeStore()
    await store.init()
    const state = store.getState()
    assert.equal(state.status, 'ready')
    assert.deepEqual(state.entries, [])
    assert.equal(state.total, 0)
    assert.equal(state.error, null)
  })

  it('reports an unconfigured profile without asking for any content', async () => {
    fixture.on('/status', { configured: false, reason: 'Miniflux base URL is not configured for this profile.' })
    store = makeStore()
    await store.init()
    const state = store.getState()
    assert.equal(state.status, 'unconfigured')
    assert.match(state.error, /not configured/i)
    assert.deepEqual(fixture.paths(), ['/status'])
  })

  it('surfaces a backend failure as an error state carrying no stack', async () => {
    configured(fixture).on('/entries', () => {
      throw Object.assign(new Error('Miniflux could not be reached from this backend.'), { stack: 'SECRET STACK' })
    })
    store = makeStore()
    await store.init()
    const state = store.getState()
    assert.equal(state.status, 'error')
    assert.match(state.error, /could not be reached/i)
    assert.ok(!state.error.includes('SECRET STACK'))
  })
})
