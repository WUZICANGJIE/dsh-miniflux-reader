/** Adapted from Hermes Miniflux Reader 082e2533 (MIT); same reader-state regression. */
/** Slice F4 — opening an article reads the stored copy and changes nothing. */
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

import { composerCalls, resetFixture } from './fixtures/reader.mjs'

import { internals } from './fixtures/reader.mjs'
import * as data from './fixtures/data.mjs'
import { createRestFixture, deferred, until } from './fixtures/rest.mjs'

describe('F4 opening an article', () => {
  let fixture
  let store

  beforeEach(async () => {
    resetFixture()
    fixture = createRestFixture()
      .on('/status', { configured: true, base_url: 'https://rss.example.test' })
      .on('/categories', { categories: data.categories })
      .on('/feeds', { feeds: data.feeds })
      .on('/entries', () => data.page([101, 102], 2))
      .on('/entries/101', () => data.article(101, '<p>First body.</p>'))
      .on('/entries/102', () => data.article(102, '<p>Second body.</p>'))
    store = internals.createReaderStore({
      rest: fixture.rest,
      scope: () => ({ connectionId: null, profile: 'default' })
    })
    await store.init()
    fixture.calls.length = 0
    composerCalls.length = 0
  })

  it('reads the stored body for the selected entry id', async () => {
    await store.openEntry(101)
    const state = store.getState()
    assert.equal(state.selectedId, 101)
    assert.equal(state.articleStatus, 'ready')
    assert.equal(state.article.id, 101)
    assert.equal(state.article.content, '<p>First body.</p>')
    assert.deepEqual(fixture.paths(), ['/entries/101'])
  })

  it('issues one GET and nothing else', async () => {
    await store.openEntry(101)
    assert.deepEqual(fixture.methods(), ['GET'])
    assert.equal(fixture.calls.length, 1)
    assert.equal(fixture.calls[0].opts.body, undefined)
  })

  it('does not mark the entry read, locally or upstream', async () => {
    const before = store.getState().entries.find(e => e.id === 101).status
    await store.openEntry(101)
    const after = store.getState().entries.find(e => e.id === 101).status
    assert.equal(before, 'unread')
    assert.equal(after, 'unread', 'the reader changed read state on open')
    for (const path of fixture.paths()) {
      for (const write of ['mark', 'bookmark', 'status', 'save', 'fetch-content']) {
        assert.ok(!path.includes(write), `${path} looks like a write`)
      }
    }
  })

  it('makes no AI call when an article is opened', async () => {
    await store.openEntry(101)
    assert.deepEqual(composerCalls, [])
  })

  it('shows a per-article loading state without clearing the list', async () => {
    fixture.on('/entries/101', () => deferred(data.article(101)))
    const opening = store.openEntry(101)
    await until(() => fixture.pending.length > 0, 'the article request')
    const mid = store.getState()
    assert.equal(mid.articleStatus, 'loading')
    assert.equal(mid.entries.length, 2, 'the list was cleared while the article loaded')
    fixture.flush()
    await opening
    assert.equal(store.getState().articleStatus, 'ready')
  })

  it('refuses an id that is not a Miniflux entry id, without a request', async () => {
    for (const bad of ['0', '-1', 'abc', '1 OR 1', '101/fetch-content', 1.5, null]) {
      await store.openEntry(bad)
      assert.equal(store.getState().selectedId, null, `accepted ${JSON.stringify(bad)}`)
    }
    assert.deepEqual(fixture.calls, [])
  })

  it('reports an article failure without disturbing the list', async () => {
    fixture.on('/entries/101', () => {
      throw Object.assign(new Error('That article could not be read from Miniflux.'), { stack: 'SECRET' })
    })
    await store.openEntry(101)
    const state = store.getState()
    assert.equal(state.articleStatus, 'error')
    assert.match(state.articleError, /could not be read/i)
    assert.ok(!state.articleError.includes('SECRET'))
    assert.equal(state.entries.length, 2)
    assert.equal(state.status, 'ready')
  })

  it('closes the article without touching the backend', async () => {
    await store.openEntry(101)
    fixture.calls.length = 0
    store.closeArticle()
    const state = store.getState()
    assert.equal(state.selectedId, null)
    assert.equal(state.article, null)
    assert.deepEqual(fixture.calls, [])
  })

  it('drops the open article when the view changes', async () => {
    await store.openEntry(101)
    await store.setView('all')
    assert.equal(store.getState().selectedId, null)
    assert.equal(store.getState().article, null)
  })

  it('does not refetch an article that is already open', async () => {
    await store.openEntry(101)
    fixture.calls.length = 0
    await store.openEntry(101)
    assert.deepEqual(fixture.calls, [])
  })

  describe('out-of-order responses', () => {
    it('keeps the article the user asked for last', async () => {
      fixture.on('/entries/101', () => deferred(data.article(101, '<p>First body.</p>')))
      fixture.on('/entries/102', () => deferred(data.article(102, '<p>Second body.</p>')))
      const first = store.openEntry(101)
      await until(() => fixture.pending.length === 1, 'the first article request')
      const second = store.openEntry(102)
      await until(() => fixture.pending.length === 2, 'the second article request')
      // The SECOND request answers first, then the stale first one lands.
      fixture.flush(1)
      await second
      fixture.flush(0)
      await first
      const state = store.getState()
      assert.equal(state.selectedId, 102)
      assert.equal(state.article.id, 102, 'a stale response overwrote the open article')
      assert.equal(state.article.content, '<p>Second body.</p>')
    })

    it('a stale list page never replaces a newer one', async () => {
      let answer = 'first'
      fixture.on('/entries', () =>
        deferred(answer === 'first' ? data.page([1, 2], 2) : data.page([9, 8, 7], 3)))
      const firstLoad = store.refresh()
      await until(() => fixture.pending.length === 1, 'the first page request')
      answer = 'second'
      const secondLoad = store.refresh()
      await until(() => fixture.pending.length === 2, 'the second page request')
      fixture.flush(1)
      await secondLoad
      fixture.flush(0)
      await firstLoad
      assert.deepEqual(store.getState().entries.map(e => e.id), [9, 8, 7])
      assert.equal(store.getState().total, 3)
    })
  })
})
